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

const PORT = Number(process.argv[2] || process.env.PORT || 8773);
const clips = loadClips();
const clipIds = [...clips.keys()];

// ===== static file whitelist =====
// Deliberately NOT whitelisted: pool_manifest.json, *_landmarks.json, or any
// directory listing -- those are read straight off disk by clips.cjs and
// never touch an HTTP route. This is the actual fix for the vulnerability
// this whole server exists to close; do not add them back.
const CLIENT_DIR = path.join(REPO_ROOT, 'experiments', 'secure_server');
const STATIC_TYPES = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mp4':'video/mp4' };
function buildStaticAllowList() {
    const allow = new Map(); // url path -> absolute file path
    for (const name of fs.readdirSync(CLIENT_DIR)) {
        if (/\.(html|js|css)$/.test(name)) allow.set('/' + name, path.join(CLIENT_DIR, name));
    }
    allow.set('/', path.join(CLIENT_DIR, 'index.html'));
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
        const headers = { 'Content-Type': STATIC_TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' };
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
function buildKeyframes(clipIdsForSession, handLabel) {
    const keyframes = [];
    for (const clipId of clipIdsForSession) {
        const clip = clips.get(clipId);
        const mirror = clip.handedness !== handLabel;
        const { frames, origIdx, fps, width, height } = clip.byMirror[mirror];
        if (!frames.length) continue;
        for (const fi of clip.keyframeIdxs) {
            if (fi >= frames.length) continue;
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
    if (clipIds.length < 2) return sendJson(res, 500, { error: 'pool_too_small' });
    const keyframes = buildKeyframes(pickTwoClipIds(), handLabel);
    if (keyframes.length < 2) return sendJson(res, 500, { error: 'keyframe_build_failed' });
    const sessionId = sessionsStore.createSession(keyframes);
    const session = sessionsStore.getSession(sessionId);
    session.currentIdx = 0;
    session.consecutiveMatches = 0;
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
    const attempt = sessionsStore.noteMatchAttempt(session, idx);
    if (!attempt.ok) return sendJson(res, 429, { matched: false, limited: true, reason: attempt.reason });

    const target = session.keyframes[idx];
    const lm = Array.isArray(body.lm) ? body.lm : null;
    const matched = !!(lm && lm.length === scoring.LN.length && scoring.isMatch(lm, target.allBaseLm[target.frameIdx]));

    if (!matched) { session.consecutiveMatches = 0; return sendJson(res, 200, { matched: false }); }
    session.consecutiveMatches++;
    if (session.consecutiveMatches < REQUIRED_CONSECUTIVE_MATCHES) return sendJson(res, 200, { matched: true, holding: true });

    session.consecutiveMatches = 0;
    session.currentIdx++;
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
        if (fp && sessionsStore.isReplay(replayKeyClip, replayKeyFrom, replayKeyTo, fp)) {
            return sendJson(res, 200, { passed: false, reason: 'replay_detected' });
        }

        let baseSeg;
        if (fromKf.clipId === toKf.clipId) baseSeg = fromKf.allBaseLm.slice(fromKf.frameIdx, toKf.frameIdx+1);
        else baseSeg = [...fromKf.allBaseLm.slice(fromKf.frameIdx), ...toKf.allBaseLm.slice(0, toKf.frameIdx+1)];
        const ramp = scoring.segmentRampSignature(seg.frames, baseSeg);
        if (ramp) advisory.push(ramp);

        if (fp) sessionsStore.rememberFingerprint(replayKeyClip, replayKeyFrom, replayKeyTo, fp);
    }

    const s = scoring.computeScores(segments, session.keyframes);
    const passed = s.captcha >= scoring.THRESHOLD && s.meetsSubmetricFloor;
    const result = {
        passed, threshold: scoring.THRESHOLD,
        scores: { dtw_angle: s.sDA, accel: s.sAc, angle: s.sA, captcha: s.captcha, meetsSubmetricFloor: s.meetsSubmetricFloor },
        detection: { totalFrames: s.tF, detectedFrames: s.dC, detectionRate: s.dR },
        // Advisory only -- see scoring.segmentRampSignature doc comment. Not
        // used to gate pass/fail; surfaced so the attack harness can measure
        // whether it would usefully separate humans from a given attacker.
        advisory: { segmentRamps: advisory },
    };
    if (passed) result.token = sessionsStore.issueToken(body.sessionId);
    sendJson(res, 200, result);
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
        if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, u.pathname);
        res.writeHead(405); res.end();
    } catch (e) {
        console.error(e);
        sendJson(res, 500, { error: 'internal_error' });
    }
});

server.listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}/`));
module.exports = server;
