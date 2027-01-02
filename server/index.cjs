// Minimal server-side verification backend for the hand-motion CAPTCHA.
// Run: node server/index.cjs [port]
//
// What this closes (see docs/security_remediation_2026-12-17.md for the full
// writeup and citations):
//   SEC-01/SCORE-01/INPUT-01 (prior codex audit, docs/captcha_architecture_and_
//     repo_audit_2026-10-26.md) + the ground-truth-landmark-fetch bypass found
//     in this pass: the client never receives per-frame ground-truth
//     coordinates, the scoring formula's *inputs* (not just its code) are
//     private, and pass/fail is decided and the one-time token issued here,
//     not in the browser.
//   Multi-step challenge hardening (US Patent 8,522,327 "multi-step captcha
//     with serial time-consuming decryption of puzzles" -- each stage is only
//     revealed after the previous one is confirmed server-side).
//   A realistic *online, frame-by-frame* attacker (not the paper's offline
//     10-hour batch HaMeR run): /api/match is rate-limited and attempt-capped
//     per keyframe regardless of how fast the attacker's own model runs.
//   Non-ML "simple hint" attacks named in 작품설명서 p.25-26 and the prior
//     audit's PIPE-01/POOL-01: a circle-centroid/optical-flow tracker that
//     never reconstructs finger articulation is caught by the per-submetric
//     floor (scoring.MIN_SUBMETRIC_A); replaying one previously-successful
//     human recording forever (viable precisely because the pool is only 8
//     clips) is caught by fingerprint-based replay detection.
//
// Explicitly OUT OF SCOPE for this research/exhibition-grade server (do not
// deploy as-is for a real protected action without addressing these):
//   - No TLS termination (put it behind a reverse proxy).
//   - No DDoS protection beyond the per-address session limit.
//   - In-memory, single-process session+token+fingerprint store (restart
//     loses everything; does not horizontally scale -- swap in Redis/a DB
//     before running more than one instance).
//   - No defense against a replay performed by pointing a real camera at a
//     screen playing a recording (classic liveness-detection "presentation
//     attack"; see Pan et al. and the PMC anti-spoofing survey cited in
//     docs/security_remediation_2026-12-17.md -- this is a materially harder,
//     separately-studied problem that a lightweight demo server cannot close).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const scoring = require('./scoring.cjs');
const { loadClips, REPO_ROOT } = require('./clips.cjs');
const sessionsStore = require('./sessions.cjs');
const { findBestSplice } = require('./transitions.cjs');
const media = require('./media.cjs');
const { computeVitalsAdvisory } = require('./vitals.cjs');
const motionGate = require('./motion_gate.cjs');
const handCheck = require('./hand_check.cjs');
const cameraCheck = require('./camera_check.cjs');

const PORT = Number(process.argv[2] || process.env.PORT || 8773);
const clips = loadClips();
const clipIds = [...clips.keys()];
// Local tests and the attack harness only: return sub-scores and clip names to the
// caller. Off in production, where they would let an attacker hill-climb the score.
const EXPOSE_SCORES = process.env.EXPOSE_SCORES === '1';

// ===== COLLECT_ONLY mode (2차 확장 계획 §C) =====
// When set, /api/submit never computes a pass/fail verdict or issues a
// token -- it only stores the raw submitted trajectory + already-computed
// metrics (for later, separate ML-based metric selection across a human +
// multi-attack-type corpus). Replay detection still runs and is logged, but
// does not block storage here -- collecting repeats (and knowing they ARE
// repeats) is itself useful labeled data in this mode.
const COLLECT_ONLY = process.env.COLLECT_ONLY === '1';
const COLLECT_DIR = path.join(__dirname, 'data', 'collected');
if (COLLECT_ONLY) fs.mkdirSync(COLLECT_DIR, { recursive: true });

// ===== static file whitelist =====
// Deliberately NOT whitelisted: pool_manifest.json, *_landmarks.json, or any
// directory listing -- those are read straight off disk by clips.cjs and
// never touch an HTTP route. This is the actual fix for the vulnerability
// this whole server exists to close; do not add them back.
// The pool's .mp4 files are not whitelisted either (they were until 2026-12-31):
// video reaches a browser only through /api/media, one encrypted segment at a time.
// The /lab usability variants and the /crossfade ablation build were written for the
// old whole-clip API and are no longer served; use commit 7b9ed74 to run them.
const CLIENT_DIRS = {
    '': path.join(REPO_ROOT, 'experiments', 'secure_server_smooth'),
    '/smooth': path.join(REPO_ROOT, 'experiments', 'secure_server_smooth'),
};
const STATIC_TYPES = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.png':'image/png' };
function buildStaticAllowList() {
    const allow = new Map(); // url path -> absolute file path
    for (const [prefix, dir] of Object.entries(CLIENT_DIRS)) {
        if (!fs.existsSync(dir)) continue;
        for (const name of fs.readdirSync(dir)) {
            if (/\.(html|js|css)$/.test(name)) allow.set(prefix + '/' + name, path.join(dir, name));
        }
        allow.set(prefix + '/', path.join(dir, 'index.html'));
        if (prefix) allow.set(prefix, path.join(dir, 'index.html')); // no-trailing-slash convenience
    }
    allow.set('/', path.join(CLIENT_DIRS[''], 'index.html'));
    // Shared non-secret UI asset (onboarding illustration), too large to
    // comfortably inline into the client build.
    allow.set('/assets/intro-illustration.png', path.join(REPO_ROOT, 'experiments', 'first-use', 'intro-illustration.png'));
    return allow;
}
const staticAllow = buildStaticAllowList();

function serveStatic(req, res, urlPath) {
    const file = staticAllow.get(urlPath);
    if (!file) { res.writeHead(404); res.end(); return; }
    fs.stat(file, (err, info) => {
        if (err || !info.isFile()) { res.writeHead(404); res.end(); return; }
        const headers = { 'Content-Type': STATIC_TYPES[path.extname(file)] || 'application/octet-stream',
            'Cache-Control': path.extname(file) === '.png' ? 'public, max-age=3600' : 'no-store' };
        headers['Content-Length'] = info.size;
        res.writeHead(200, headers);
        fs.createReadStream(file).pipe(res);
    });
}

// ===== JSON body helper =====
function readJson(req) {
    return new Promise((resolve, reject) => {
        let data = '';
        req.on('data', c => { data += c; if (data.length > 2_000_000) req.destroy(); });
        req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
        req.on('error', reject);
    });
}
function sendJson(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
}

// What the browser gets about a stage: no clip name, no position in the clip.
// `key` opens this stage's video segment (/api/media/<session>/<idx>).
function publicDescriptor(session, idx) {
    const kf = session.keyframes[idx], seg = segmentFor(session.keyframes, idx);
    return { idx, mirror: kf.mirror, kind: seg.from === seg.to ? 'still' : 'motion',
        seconds: (seg.to - seg.from)/30, key: session.mediaKeys[idx].toString('base64'),
        ...(EXPOSE_SCORES ? { debug: { clipId: kf.clipId, from: seg.from, to: seg.to } } : {}) };
}

// The video of stage idx: the movement from the previous pose to this one, or a
// still of this pose when there is none (first pose of each clip).
function segmentFor(keyframes, idx) {
    const kf = keyframes[idx], prev = keyframes[idx - 1];
    return { clipId: kf.clipId, videoPath: path.join(REPO_ROOT, clips.get(kf.clipId).videoFile),
        from: prev && prev.clipId === kf.clipId ? prev.videoFrame : kf.videoFrame, to: kf.videoFrame };
}
// Every segment any session can ask for.
function allSegments() {
    const all = new Map();
    for (const a of clipIds) for (const b of clipIds) if (a !== b) for (const hand of ['Left', 'Right']) {
        const k = buildKeyframes([a, b], hand);
        k.forEach((_, i) => { const s = segmentFor(k, i); all.set(`${s.clipId}:${s.from}:${s.to}`, s); });
    }
    return [...all.values()];
}

// ===== /api/challenge =====
function pickTwoClipIds() {
    const pool = [...clipIds];
    const a = pool.splice(Math.floor(Math.random()*pool.length), 1)[0];
    const b = pool.splice(Math.floor(Math.random()*pool.length), 1)[0];
    return [a, b];
}
// The cross-clip splice uses the closest-pose pair in a window near each clip's
// natural end/start (Motion Graphs-style, see transitions.cjs). Only the ONE cross-clip
// boundary is affected; every other keyframe is unchanged either way.
function buildKeyframes(clipIdsForSession, handLabel) {
    const perClip = clipIdsForSession.map(clipId => {
        const clip = clips.get(clipId);
        const mirror = clip.handedness !== handLabel;
        const data = clip.byMirror[mirror];
        return { clipId, clip, mirror, data, idxs: clip.keyframeIdxs.filter(fi => fi < data.frames.length) };
    }).filter(c => c.idxs.length > 0);

    if (perClip.length === 2 && perClip[0].idxs.length >= 2 && perClip[1].idxs.length >= 2) {
        const [a, b] = perClip;
        const best = findBestSplice(a.data.frames, b.data.frames);
        const aPrev = a.idxs[a.idxs.length - 2], bNext = b.idxs[1];
        if (best && best.idxA > aPrev && best.idxB < bNext) {
            a.idxs = [...a.idxs.slice(0, -1), best.idxA];
            b.idxs = [best.idxB, ...b.idxs.slice(1)];
        }
        // else: search window didn't find a usable (monotonic) pair -- fall
        // back to the original arbitrary-cut indices rather than produce a
        // degenerate (zero/negative-length) segment.
    }

    const keyframes = [];
    for (const { clipId, mirror, data, idxs } of perClip) {
        const { frames, origIdx } = data;
        for (const fi of idxs) {
            keyframes.push({
                clipId, mirror, frameIdx: fi, videoFrame: origIdx[fi] ?? fi,
                allBaseLm: frames, // private: never serialized to a client
            });
        }
    }
    return keyframes;
}

async function handleChallenge(req, res) {
    if (!sessionsStore.allowChallenge(clientAddress(req))) return sendJson(res, 429, { error: 'too_many_attempts' });
    const body = await readJson(req);
    if (cameraCheck.isVirtualName(body.camera)) return sendJson(res, 403, { error: 'virtual_camera' });
    const handLabel = body.hand === 'left' ? 'Left' : 'Right';
    if (clipIds.length < 2) return sendJson(res, 500, { error: 'pool_too_small' });
    const keyframes = buildKeyframes(pickTwoClipIds(), handLabel);
    if (keyframes.length < 2) return sendJson(res, 500, { error: 'keyframe_build_failed' });
    const sessionId = sessionsStore.createSession(keyframes);
    const session = sessionsStore.getSession(sessionId);
    session.currentIdx = 0;
    session.consecutiveMatches = 0;
    // `source`: free-text label the caller supplies (e.g. "human",
    // "attack_mediapipe", "attack_circle_lookup") -- not trusted/validated,
    // purely for labeling collected data; never used for any security
    // decision. `stageStartedAt[0]` anchors the per-stage timing features
    // (see §C's "temporal feature logging, no penalty formula yet" scope).
    session.source = typeof body.source === 'string' ? body.source.slice(0, 64) : 'unknown';
    session.mediaKeys = keyframes.map(() => crypto.randomBytes(32));
    session.mediaReads = keyframes.map(() => 0);
    session.segments = [];
    session.light = cameraCheck.lightSequence();
    session.stageStartedAt = [Date.now()];
    session.stageConfirmedAt = [];
    sendJson(res, 200, {
        sessionId,
        totalKeyframes: keyframes.length,
        light: session.light,
        current: publicDescriptor(session, 0),
    });
}

// ===== /api/match (serial reveal + rate limit happens here) =====
const REQUIRED_CONSECUTIVE_MATCHES = 2; // ~= original 200ms hold at ~120-250ms poll cadence
// A movement recording is handed in with the reply that clears its stage, before the
// next video segment is unlocked. Without this an attacker could clear the poses,
// keep all the video and work out the movement at leisure before /api/submit.
const MAX_SEGMENT_FRAMES = 2400;
const isHand = lm => Array.isArray(lm) && lm.length === scoring.LN.length &&
    lm.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) < 4 && Math.abs(p[1]) < 4);
const sameHand = (a, b) => a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1]);
function checkedSegment(session, idx, frames, lm) {
    if (!Array.isArray(frames) || frames.length < 3 || frames.length > MAX_SEGMENT_FRAMES) return null;
    let last = -1;
    for (const f of frames) {
        if (!f || !Number.isFinite(f.t) || f.t < last || (f.lm != null && !isHand(f.lm))) return null;
        last = f.t;
    }
    const seconds = publicDescriptor(session, idx).seconds, elapsed = Date.now() - session.stageStartedAt[idx];
    if (last > elapsed + 500 || last < seconds*900) return null;       // recorded in real time, for the whole video
    if (!frames.slice(-5).some(f => f.lm && sameHand(f.lm, lm))) return null; // ends in the pose being checked
    return { fromKf: idx - 1, toKf: idx, frames: frames.map(f => ({ t: f.t, lm: f.lm ?? null })) };
}

async function handleMatch(req, res) {
    const body = await readJson(req);
    const session = sessionsStore.getSession(body.sessionId);
    if (!session) return sendJson(res, 404, { error: 'no_such_session' });
    if (session.submitted) return sendJson(res, 409, { error: 'already_submitted' });
    // The client's own kfIdx is advisory/for-logging only -- the server is
    // the sole authority on which stage is "current" (serial reveal).
    const idx = session.currentIdx;
    // The client gave up waiting for the reply that advanced it and is asking about
    // the stage it already cleared: repeat that reply. Reveals nothing new, answers
    // no pose question, changes no state.
    if (idx > 0 && body.kfIdx === idx - 1) {
        const done = idx >= session.keyframes.length;
        return sendJson(res, 200, { matched: true, advanced: true, done, next: done ? null : publicDescriptor(session, idx) });
    }
    const now = Date.now(), stage = segmentFor(session.keyframes, idx);
    if (now - session.stageStartedAt[idx] > sessionsStore.MAX_STAGE_MS) return sendJson(res, 429, { matched: false, limited: true, reason: 'attempt_cap' });
    // The segment's video cannot have finished playing yet.
    if (now - session.stageStartedAt[idx] < (stage.to - stage.from)/30*900) return sendJson(res, 200, { matched: false });
    const attempt = sessionsStore.noteMatchAttempt(session, idx);
    if (!attempt.ok) return sendJson(res, 429, { matched: false, limited: true, reason: attempt.reason });

    const target = session.keyframes[idx];
    const lm = isHand(body.lm) ? body.lm : null;
    const matched = !!(lm && scoring.isMatch(lm, target.allBaseLm[target.frameIdx]));

    if (!matched) { session.consecutiveMatches = 0; return sendJson(res, 200, { matched: false }); }
    session.consecutiveMatches++;
    if (session.consecutiveMatches < REQUIRED_CONSECUTIVE_MATCHES) return sendJson(res, 200, { matched: true, holding: true });
    if (idx > 0) {
        const segment = checkedSegment(session, idx, body.frames, lm);
        if (!segment) return sendJson(res, 200, { matched: true, holding: true }); // recording missing or not usable
        session.segments[idx - 1] = segment;
    }

    session.consecutiveMatches = 0;
    session.stageConfirmedAt[idx] = Date.now();
    session.currentIdx++;
    session.stageStartedAt[session.currentIdx] = Date.now();
    const done = session.currentIdx >= session.keyframes.length;
    sendJson(res, 200, {
        matched: true, advanced: true, done,
        next: done ? null : publicDescriptor(session, session.currentIdx),
    });
}

// ===== /api/submit =====
async function handleSubmit(req, res) {
    const body = await readJson(req);
    const session = sessionsStore.getSession(body.sessionId);
    if (!session) return sendJson(res, 404, { error: 'no_such_session' });
    if (session.submitted) return sendJson(res, 409, { error: 'already_submitted' });
    if (session.currentIdx < session.keyframes.length) {
        // The server itself never confirmed every stage via /api/match --
        // reject outright rather than let a fabricated `segments` payload be
        // scored at all. This is the gate that makes "skip /match, just POST
        // a perfect trajectory to /submit" not a shortcut.
        return sendJson(res, 403, { error: 'stages_not_cleared' });
    }
    session.submitted = true;

    const segments = session.segments; // handed in stage by stage, see checkedSegment()
    const advisory = [];
    let anyReplay = false;
    for (const seg of segments) {
        const fromKf = session.keyframes[seg.fromKf], toKf = session.keyframes[seg.toKf];
        if (!fromKf || !toKf) return sendJson(res, 400, { error: 'bad_segment_reference' });

        // Keyed on the clip's own intrinsic frame range (fromKf.clipId +
        // frameIdx pair), NOT the session-local stage index (seg.fromKf/
        // toKf) -- two different sessions can deal the same clip at
        // different stage positions (e.g. stage 0-3 here, stage 4-7 there),
        // and a replay of "the same underlying motion" must still collide
        // regardless of where in the sequence it landed this time.
        const replayKeyClip = fromKf.clipId, replayKeyFrom = fromKf.frameIdx,
              replayKeyTo = fromKf.clipId === toKf.clipId ? toKf.frameIdx : `x${toKf.clipId}:${toKf.frameIdx}`;
        const fp = scoring.fingerprintSegment(seg.frames);
        const isReplay = !!(fp && sessionsStore.isReplay(replayKeyClip, replayKeyFrom, replayKeyTo, fp));
        if (isReplay) {
            anyReplay = true;
        }

        let baseSeg;
        if (fromKf.clipId === toKf.clipId) baseSeg = fromKf.allBaseLm.slice(fromKf.frameIdx, toKf.frameIdx+1);
        else baseSeg = [...fromKf.allBaseLm.slice(fromKf.frameIdx), ...toKf.allBaseLm.slice(0, toKf.frameIdx+1)];
        const ramp = scoring.segmentRampSignature(seg.frames, baseSeg);
        if (ramp) advisory.push(ramp);

        if (fp) sessionsStore.rememberFingerprint(replayKeyClip, replayKeyFrom, replayKeyTo, fp);
    }

    const s = scoring.computeScores(segments, session.keyframes);
    const vitals = computeVitalsAdvisory(body.vitalSamples);
    const follow = scoring.motionFollow(segments, session.keyframes);
    const motion = motionGate.evaluate(segments, session.keyframes, clips);
    const hand = handCheck.evaluate(segments);
    const camera = cameraCheck.evaluate(body.camera, session.light);

    if (COLLECT_ONLY) {
        const now = Date.now();
        const stageDurationsMs = session.keyframes.map((_, i) =>
            (session.stageConfirmedAt[i] != null && session.stageStartedAt[i] != null)
                ? session.stageConfirmedAt[i] - session.stageStartedAt[i] : null);
        const record = {
            sessionId: body.sessionId, source: session.source, loggedAt: now,
            totalElapsedMs: now - session.stageStartedAt[0],
            stageDurationsMs,
            clips: [...new Set(session.keyframes.map(k => k.clipId))],
            scores: { dtw_angle: s.sDA, accel: s.sAc, angle: s.sA, captcha: s.captcha, meetsSubmetricFloor: s.meetsSubmetricFloor },
            detection: { totalFrames: s.tF, detectedFrames: s.dC, detectionRate: s.dR },
            advisory: { segmentRamps: advisory, vitals, motionFollow: follow }, motion, hand, camera,
            anyReplay,
            segments, // full raw trajectories -- this IS the dataset
        };
        fs.writeFileSync(path.join(COLLECT_DIR, `${body.sessionId}.json`), JSON.stringify(record, null, 2));
        return sendJson(res, 200, {
            logged: true,
            scores: record.scores, detection: record.detection, anyReplay,
        });
    }

    const scoreOk = s.captcha >= scoring.THRESHOLD && s.meetsSubmetricFloor;
    const passed = scoreOk && motion.ok && hand.ok && camera.ok && !anyReplay;
    const reason = !camera.ok ? 'camera_not_live' : anyReplay ? 'replay_detected' : !motion.ok ? 'motion_not_followed' : !hand.ok ? 'hand_not_natural' : !scoreOk ? 'low_score' : null;
    const round = v => v == null ? null : +v.toFixed(3);
    const scores = { dtw_angle: s.sDA, accel: s.sAc, angle: s.sA, captcha: s.captcha, meetsSubmetricFloor: s.meetsSubmetricFloor };
    // One line per finished attempt for the operator (Render logs). No coordinates, no address.
    console.log('[verdict] ' + JSON.stringify({ passed, reason, source: session.source, clips: [...new Set(session.keyframes.map(k => k.clipId))],
        score: round(s.captcha), r: round(motion.r), gain: round(motion.gain), margin: round(motion.margin), best: round(motion.best), palm: round(hand.palm), joint: round(hand.joint), spread: round(hand.spread), detection: round(s.dR),
        camera: { pairs: camera.pairs, same: round(camera.sameShare), lightR: round(camera.light?.r), lightStrength: round(camera.light?.strength) },
        seconds: Math.round((Date.now() - session.stageStartedAt[0])/1000) }));
    const result = { passed, ...(passed ? {} : { reason: 'not_verified' }) };
    if (EXPOSE_SCORES) Object.assign(result, { reason, scoreOk, scores, threshold: scoring.THRESHOLD, motion, hand, camera,
        detection: { totalFrames: s.tF, detectedFrames: s.dC, detectionRate: s.dR },
        // Advisory only -- see scoring.segmentRampSignature/motionFollow and vitals.cjs.
        advisory: { segmentRamps: advisory, vitals, motionFollow: follow } });
    if (passed) result.token = sessionsStore.issueToken(body.sessionId);
    sendJson(res, 200, result);
}

// ===== /api/media/<session>/<idx> =====
// The current stage's segment, or the next one ahead of time so that the browser
// has it ready; without its key (publicDescriptor) the latter is unreadable.
const MAX_MEDIA_READS = 6;
function handleMedia(req, res, urlPath) {
    const m = /^\/api\/media\/([0-9a-f]{32})\/(\d{1,2})$/.exec(urlPath);
    const session = m && sessionsStore.getSession(m[1]), idx = m && Number(m[2]);
    if (!session || session.submitted || idx >= session.keyframes.length || idx > session.currentIdx + 1) return sendJson(res, 404, { error: 'not_available' });
    if (++session.mediaReads[idx] > MAX_MEDIA_READS) return sendJson(res, 429, { error: 'too_many_reads' });
    const body = media.seal(segmentFor(session.keyframes, idx), session.mediaKeys[idx]);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': body.length });
    res.end(body);
}

// Render sits behind Cloudflare, which overwrites CF-Connecting-IP; a client can
// only forge the left part of X-Forwarded-For, never its last entry.
function clientAddress(req) {
    const h = req.headers;
    return h['cf-connecting-ip'] || String(h['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress;
}

async function handleConsume(req, res) {
    const body = await readJson(req);
    const r = sessionsStore.consumeToken(body.token);
    if (!r.ok) return sendJson(res, 403, r);
    // Stand-in for whatever a real deployment actually gates behind the
    // CAPTCHA (submit a form, create an account, ...). Intentionally a no-op.
    sendJson(res, 200, { ok: true, demoProtectedAction: 'granted (placeholder)' });
}

const server = http.createServer(async (req, res) => {
    try {
        const u = new URL(req.url, 'http://localhost');
        if (req.method === 'POST' && u.pathname === '/api/challenge') return await handleChallenge(req, res);
        if (req.method === 'POST' && u.pathname === '/api/match') return await handleMatch(req, res);
        if (req.method === 'POST' && u.pathname === '/api/submit') return await handleSubmit(req, res);
        if (req.method === 'POST' && u.pathname === '/api/consume') return await handleConsume(req, res);
        if (req.method === 'GET' && u.pathname.startsWith('/api/media/')) return handleMedia(req, res, u.pathname);
        if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, u.pathname);
        res.writeHead(405); res.end();
    } catch (e) {
        console.error(e);
        sendJson(res, 500, { error: 'internal_error' });
    }
});

// 0.0.0.0, not 127.0.0.1: hosted platforms (Render etc.) proxy in from
// outside the container's loopback interface and specifically look for a
// listener bound to all interfaces -- 127.0.0.1-only is invisible to them
// ("No open ports detected on 0.0.0.0"). Fine for this research/demo server
// either way locally; the difference only matters for hosted deployment.
const HOST = process.env.HOST || '0.0.0.0';
// `--build` (from fetch_answers.cjs): only cut the video segments. A normal start cuts
// whatever is missing, so local runs need no separate step.
media.build(allSegments()).then(() => {
    if (process.argv.includes('--build')) process.exit(0);
    server.listen(PORT, HOST, () => console.log(`listening on ${HOST}:${PORT}`));
}).catch(e => { console.error('[media] build failed', e); process.exit(1); });
module.exports = server;
