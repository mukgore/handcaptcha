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
//   - No per-IP rate limiting / DDoS protection.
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
const { computeVitalsAdvisory } = require('./vitals.cjs');

const PORT = Number(process.argv[2] || process.env.PORT || 8773);
const clips = loadClips();
const clipIds = [...clips.keys()];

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

// ===== ORACLE_SAFE mode (default ON) =====
// Closes the match-oracle attack (docs/agentic_attack_test_2026-12-31.md §3.4):
// in the original serial-reveal flow /api/match returns a per-probe matched/
// not-matched bit, which an attacker that cannot see the hidden keyframe uses
// as a 1-bit oracle to *search* each keyframe's hand pose (~2 POSTs/keyframe,
// 100% pass, blind). The attempt cap and rate limit cannot fix this -- the
// attack is already cheap. The structural fix: stop leaking correctness per
// probe. In ORACLE_SAFE mode /api/match advances a stage purely on a minimum
// dwell (serial reveal and pacing preserved) and NEVER tells the client
// whether the pose was right; correctness is judged once, post-hoc, at
// /api/submit via scoring.keyframesHit() over the full trajectory the client
// already sends. With no per-guess feedback the attacker is thrown back on
// estimating the occluded pose from the masked video alone (the passive-blind
// case, ~10% -- §3.3), which is the whole point of the occlusion.
//   Tradeoff: because advance no longer depends on a correct pose, a client
// can walk through all stages by waiting, so future keyframe *descriptors*
// (videoFile/time/mirror -- never poses or landmarks) are no longer gated on
// performance. That is acceptable: the clips are already public (§5.2) and the
// hidden thing was always the pose, not the filename. Set ORACLE_SAFE=0 to run
// the original revealing flow (kept for the paper's before/after comparison).
const ORACLE_SAFE = process.env.ORACLE_SAFE !== '0';
// Minimum server-side dwell before a stage advances in ORACLE_SAFE mode. Keeps
// serial reveal paced roughly like the original hold and stops instant
// enumeration of every stage; well under a real human's per-stage time.
const MIN_STAGE_DWELL_MS = 500;

// ===== static file whitelist =====
// Deliberately NOT whitelisted: pool_manifest.json, *_landmarks.json, or any
// directory listing -- those are read straight off disk by clips.cjs and
// never touch an HTTP route. This is the actual fix for the vulnerability
// this whole server exists to close; do not add them back.
// Unified on smooth (Motion Graphs-style pose-matched splice) as the one
// production build, 2026-12-19: across all 8-clip pairings it never scores
// worse than the arbitrary-cut "crossfade" build at the single cross-clip
// junction and sometimes meaningfully better (server/transitions.cjs), at
// zero cost to any of this server's security properties (splice-point choice
// never touches scoring/verification/serial-reveal/replay-detection). The
// old root-only "secure_server" build (a stale duplicate of crossfade, kept
// only extra debug logging) is retired; '' and '/smooth' now alias the same
// directory. '/crossfade' stays mounted, unadvertised, purely so
// attack-harness/experiments can still run an ablation comparison against
// the old splice behavior -- it is not meant to be a second public link.
const CLIENT_DIRS = {
    '': path.join(REPO_ROOT, 'experiments', 'secure_server_smooth'),
    '/smooth': path.join(REPO_ROOT, 'experiments', 'secure_server_smooth'),
    '/crossfade': path.join(REPO_ROOT, 'experiments', 'secure_server_crossfade'),
    // UI-only usability variants over the smooth build (same API, same scoring).
    '/lab': path.join(REPO_ROOT, 'experiments', 'usability_lab'),
};
const STATIC_TYPES = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mp4':'video/mp4', '.png':'image/png' };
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
    // comfortably inline x3 into every client build -- same "public by
    // design" status as the pool's .mp4 files, just not per-session data.
    allow.set('/assets/intro-illustration.png', path.join(REPO_ROOT, 'experiments', 'first-use', 'intro-illustration.png'));
    for (const clip of clips.values()) {
        allow.set('/video/' + clip.videoFile, path.join(REPO_ROOT, clip.videoFile));
    }
    return allow;
}
const staticAllow = buildStaticAllowList();

function serveStatic(req, res, urlPath) {
    const file = staticAllow.get(urlPath);
    if (!file) { res.writeHead(404); res.end(); return; }
    fs.stat(file, (err, info) => {
        if (err || !info.isFile()) { res.writeHead(404); res.end(); return; }
        // .mp4/.png are the same public, unchanging-per-clip assets regardless
        // of who's asking (ground truth itself is never served this way --
        // see clips.cjs/ANSWERS_DIR) -- caching them avoids a fresh disk read
        // + full round trip on every single seek, which was plausibly
        // starving beginNextTransition()'s playback deadline under repeated
        // re-seeking. Client/API routes stay no-store so iterative testing
        // never sees a stale page.
        const cacheable = path.extname(file) === '.mp4' || path.extname(file) === '.png';
        const headers = { 'Content-Type': STATIC_TYPES[path.extname(file)] || 'application/octet-stream',
            'Cache-Control': cacheable ? 'public, max-age=3600' : 'no-store' };
        const range = req.headers.range;
        if (range && path.extname(file) === '.mp4') {
            const m = /^bytes=(\d+)-(\d*)$/.exec(range);
            if (m) {
                const start = Number(m[1]), end = m[2] ? Math.min(info.size-1, Number(m[2])) : info.size-1;
                headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
                headers['Accept-Ranges'] = 'bytes';
                headers['Content-Length'] = end-start+1;
                res.writeHead(206, headers);
                fs.createReadStream(file, { start, end }).pipe(res);
                return;
            }
        }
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

function publicDescriptor(kf, idx) {
    if (!kf) return null;
    return { idx, videoFile: kf.videoFile, mirror: kf.mirror, time: kf.time, fps: kf.fps, width: kf.width, height: kf.height };
}

// ===== /api/challenge =====
function pickTwoClipIds() {
    const pool = [...clipIds];
    const a = pool.splice(Math.floor(Math.random()*pool.length), 1)[0];
    const b = pool.splice(Math.floor(Math.random()*pool.length), 1)[0];
    return [a, b];
}
// transitionMode: 'crossfade' (today's/original behavior: the cross-clip
// splice lands wherever findKeyframes() already put each clip's own first/
// last keyframe, an arbitrary cut) or 'smooth' (Motion Graphs-style: search
// a window near each clip's natural end/start for the closest-pose pair and
// splice there instead -- see transitions.cjs). Only the ONE cross-clip
// boundary is affected; every other keyframe is unchanged either way.
function buildKeyframes(clipIdsForSession, handLabel, transitionMode) {
    const perClip = clipIdsForSession.map(clipId => {
        const clip = clips.get(clipId);
        const mirror = clip.handedness !== handLabel;
        const data = clip.byMirror[mirror];
        return { clipId, clip, mirror, data, idxs: clip.keyframeIdxs.filter(fi => fi < data.frames.length) };
    }).filter(c => c.idxs.length > 0);

    if (transitionMode === 'smooth' && perClip.length === 2 && perClip[0].idxs.length >= 2 && perClip[1].idxs.length >= 2) {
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
    for (const { clipId, clip, mirror, data, idxs } of perClip) {
        const { frames, origIdx, fps, width, height } = data;
        for (const fi of idxs) {
            keyframes.push({
                clipId, videoFile: clip.videoFile, mirror, frameIdx: fi,
                time: (origIdx[fi] ?? fi) / fps, fps, width, height,
                allBaseLm: frames, // private: never serialized to a client
            });
        }
    }
    return keyframes;
}

async function handleChallenge(req, res) {
    const body = await readJson(req);
    const handLabel = body.hand === 'left' ? 'Left' : 'Right';
    const transitionMode = body.transitionMode === 'smooth' ? 'smooth' : 'crossfade';
    if (clipIds.length < 2) return sendJson(res, 500, { error: 'pool_too_small' });
    const keyframes = buildKeyframes(pickTwoClipIds(), handLabel, transitionMode);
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
    session.transitionMode = transitionMode;
    session.stageStartedAt = [Date.now()];
    session.stageConfirmedAt = [];
    sendJson(res, 200, {
        sessionId,
        totalKeyframes: keyframes.length,
        current: publicDescriptor(keyframes[0], 0),
    });
}

// ===== /api/match (serial reveal + rate limit happens here) =====
const REQUIRED_CONSECUTIVE_MATCHES = 2; // ~= original 200ms hold at ~120-250ms poll cadence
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
        return sendJson(res, 200, { matched: true, advanced: true, done, next: done ? null : publicDescriptor(session.keyframes[idx], idx) });
    }
    const attempt = sessionsStore.noteMatchAttempt(session, idx);
    if (!attempt.ok) return sendJson(res, 429, { limited: true, reason: attempt.reason });

    // ORACLE_SAFE: advance on dwell only, leaking NO correctness bit. The
    // client's pose for this stage is still carried in the trajectory it posts
    // to /api/submit, where scoring.keyframesHit() checks it after the fact.
    if (ORACLE_SAFE) {
        const started = session.stageStartedAt[idx] || session.stageStartedAt[0] || Date.now();
        if (Date.now() - started < MIN_STAGE_DWELL_MS) {
            return sendJson(res, 200, { advanced: false, waiting: true });
        }
        session.stageConfirmedAt[idx] = Date.now();
        session.currentIdx++;
        session.stageStartedAt[session.currentIdx] = Date.now();
        const done = session.currentIdx >= session.keyframes.length;
        return sendJson(res, 200, {
            advanced: true, done,
            next: done ? null : publicDescriptor(session.keyframes[session.currentIdx], session.currentIdx),
        });
    }

    const target = session.keyframes[idx];
    const lm = Array.isArray(body.lm) ? body.lm : null;
    const matched = !!(lm && lm.length === scoring.LN.length && scoring.isMatch(lm, target.allBaseLm[target.frameIdx]));

    if (!matched) { session.consecutiveMatches = 0; return sendJson(res, 200, { matched: false }); }
    session.consecutiveMatches++;
    if (session.consecutiveMatches < REQUIRED_CONSECUTIVE_MATCHES) return sendJson(res, 200, { matched: true, holding: true });

    session.consecutiveMatches = 0;
    session.stageConfirmedAt[idx] = Date.now();
    session.currentIdx++;
    session.stageStartedAt[session.currentIdx] = Date.now();
    const done = session.currentIdx >= session.keyframes.length;
    sendJson(res, 200, {
        matched: true, advanced: true, done,
        next: done ? null : publicDescriptor(session.keyframes[session.currentIdx], session.currentIdx),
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

    const segments = Array.isArray(body.segments) ? body.segments : [];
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
            // COLLECT_ONLY: don't abort -- a repeat is itself a labeled data
            // point we want (and know is a repeat). Outside COLLECT_ONLY,
            // this is still the real security gate: reject immediately.
            if (!COLLECT_ONLY) return sendJson(res, 200, { passed: false, reason: 'replay_detected' });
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

    if (COLLECT_ONLY) {
        const now = Date.now();
        const stageDurationsMs = session.keyframes.map((_, i) =>
            (session.stageConfirmedAt[i] != null && session.stageStartedAt[i] != null)
                ? session.stageConfirmedAt[i] - session.stageStartedAt[i] : null);
        const record = {
            sessionId: body.sessionId, source: session.source, transitionMode: session.transitionMode, loggedAt: now,
            totalElapsedMs: now - session.stageStartedAt[0],
            stageDurationsMs,
            clips: [...new Set(session.keyframes.map(k => k.clipId))],
            scores: { dtw_angle: s.sDA, accel: s.sAc, angle: s.sA, captcha: s.captcha,
                meetsSubmetricFloor: s.meetsSubmetricFloor, meetsMotionFloor: s.meetsMotionFloor,
                userMotion: s.userMotion, baseMotion: s.baseMotion },
            detection: { totalFrames: s.tF, detectedFrames: s.dC, detectionRate: s.dR },
            advisory: { segmentRamps: advisory, vitals, motionFollow: follow },
            anyReplay,
            segments, // full raw trajectories -- this IS the dataset
        };
        fs.writeFileSync(path.join(COLLECT_DIR, `${body.sessionId}.json`), JSON.stringify(record, null, 2));
        return sendJson(res, 200, {
            logged: true,
            scores: record.scores, detection: record.detection, anyReplay,
        });
    }

    // Post-hoc keyframe verification replaces the live matched-bit gate in
    // ORACLE_SAFE mode (see top-of-file note + scoring.keyframesHit).
    const kf = ORACLE_SAFE ? scoring.keyframesHit(segments, session.keyframes) : { allHit: true };
    // Motion-follow correlation floor: the submitted hand must have moved
    // together with the clip (see scoring.MIN_MOTION_FOLLOW_CORR). Only gated
    // when computable; a null follow (too little same-clip data) does not reject.
    const meetsFollowFloor = !(follow && Number.isFinite(follow.corr)) || follow.corr >= scoring.MIN_MOTION_FOLLOW_CORR;
    const passed = s.captcha >= scoring.THRESHOLD && s.meetsSubmetricFloor && s.meetsMotionFloor && kf.allHit && meetsFollowFloor;
    const result = {
        passed, threshold: scoring.THRESHOLD,
        scores: { dtw_angle: s.sDA, accel: s.sAc, angle: s.sA, captcha: s.captcha,
            meetsSubmetricFloor: s.meetsSubmetricFloor, meetsMotionFloor: s.meetsMotionFloor,
            keyframesHit: kf.allHit, meetsFollowFloor },
        detection: { totalFrames: s.tF, detectedFrames: s.dC, detectionRate: s.dR },
        // Advisory only -- see scoring.segmentRampSignature/motionFollow and vitals.cjs's
        // doc comments. Not used to gate pass/fail; surfaced so the attack
        // harness can measure whether any of it usefully separates humans
        // from a given attacker before ever being promoted to a real check.
        advisory: { segmentRamps: advisory, vitals, motionFollow: follow },
    };
    if (passed) result.token = sessionsStore.issueToken(body.sessionId);
    sendJson(res, 200, result);
}

// ===== /api/pool-videos (prefetch hint, not part of the challenge state
// machine) =====
// Lists every clip's .mp4 filename so the client can warm the browser's HTTP
// cache for the whole pool right after page load, instead of only starting
// the network fetch for a clip the instant a transition needs it (the cause
// of the visible mid-session delay/black-flash -- see
// docs/security_remediation_2026-12-17.md §2.2's "후속 발견"). Safe to expose in full:
// every file here is already independently servable at /video/<file> with no
// session or challenge state at all (see buildStaticAllowList above), so an
// attacker already has unauthenticated access to the entire set; this only
// saves them (and real users) the trivial enumeration step. It does NOT
// reveal which two clips a given session drew, their order, mirroring, or
// any landmark/answer data -- that still only arrives through the existing
// serial-reveal /api/match flow.
let poolVideoFilesCache = null;
function handlePoolVideos(req, res) {
    if (!poolVideoFilesCache) poolVideoFilesCache = [...new Set([...clips.values()].map(c => c.videoFile))];
    sendJson(res, 200, { videoFiles: poolVideoFilesCache });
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
        if (req.method === 'GET' && u.pathname === '/api/pool-videos') return handlePoolVideos(req, res);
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
server.listen(PORT, HOST, () => console.log(`listening on ${HOST}:${PORT}`));
module.exports = server;
