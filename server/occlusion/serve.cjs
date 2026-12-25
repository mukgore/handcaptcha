// 가림 강화판 서버. 원본 서버(server/index.cjs)와 원본 화면은 고치지 않은 별도 복사본이다.
// 실행: node server/occlusion/serve.cjs [port]      점검: node server/occlusion/smoke_test.cjs
//
// 원본과 다른 점
//   - 고정된 영상 8개 대신 동작을 매번 새로 만든다. 정답 저장소와 토큰이 필요 없다.
//   - 가림을 서버가 그려 넣고, 화면은 만들어지는 속도에 맞춰 한 장씩만 내보낸다(미래 화면이 미리 나가지 않음).
//   - 따라 한 좌표도 실시간으로 받는다. 화면보다 MAX_DELAY_MS 넘게 늦은 좌표는 버린다.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { makeRound, MODES, N, FPS, PREVIEW_N } = require('./motion.cjs');
const { scoreRound, reviewRound } = require('./scoring.cjs');
const { isMatch } = require('../scoring.cjs');
const { issueToken, consumeToken } = require('../sessions.cjs');
const { computeVitalsAdvisory } = require('../vitals.cjs');

const PORT = Number(process.argv[2] || process.env.PORT || 8783);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_MODE = 'dots';
const ROUNDS = 2;
const MAX_DELAY_MS = 1200;            // 화면을 내보낸 시각부터 좌표가 도착할 때까지
const MATCH_INTERVAL_MS = 120, MATCH_HITS = 2, MATCH_GIVE_UP_MS = 12000;
const SESSION_TTL_MS = 5 * 60 * 1000, MAX_SESSIONS = 300, MAX_SAMPLES = 400;

const sessions = new Map();
setInterval(() => { const now = Date.now(); for (const [id, s] of sessions) if (s.expiresAt < now) sessions.delete(id); }, 30000).unref();

const STATIC = new Map();
const page = path.join(ROOT, 'experiments', 'secure_server_occlusion', 'index.html');
for (const p of ['/', '/gray', '/gray/']) STATIC.set(p, [page, 'text/html; charset=utf-8', 'no-store']);
STATIC.set('/assets/intro-illustration.png', [path.join(ROOT, 'experiments', 'first-use', 'intro-illustration.png'), 'image/png', 'public, max-age=3600']);

function send(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
    res.end(body);
}
function readJson(req) {
    return new Promise((resolve, reject) => {
        let data = '';
        req.on('data', c => { data += c; if (data.length > 500000) { reject(new Error('too_large')); req.destroy(); } });
        req.on('end', () => { try { const v = data ? JSON.parse(data) : {}; resolve(v && typeof v === 'object' ? v : {}); } catch (e) { reject(e); } });
        req.on('error', reject);
    });
}
const validHand = lm => Array.isArray(lm) && lm.length === 21 && lm.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) < 10 && Math.abs(p[1]) < 10);

function openRound(session) {
    session.round = makeRound(session.mode, session.thumbRight);
    Object.assign(session, { state: 'matching', hits: 0, lastMatchAt: 0, openedAt: Date.now(), startedAt: 0, samples: [], late: 0 });
}
// 화면에 보내도 되는 정보만. 좌표와 가림 구간은 넣지 않는다.
const publicRound = s => ({ index: s.results.length, preview: s.round.preview.toString('base64'), previewSize: PREVIEW_N });

function challenge(body, res) {
    if (sessions.size >= MAX_SESSIONS) return send(res, 503, { error: 'busy' });
    const id = crypto.randomBytes(16).toString('hex');
    const session = { id, mode: Object.hasOwn(MODES, body.mode) ? body.mode : DEFAULT_MODE, thumbRight: body.thumbRight === true, results: [], reviews: [], expiresAt: Date.now() + SESSION_TTL_MS };
    openRound(session); sessions.set(id, session);
    send(res, 200, { sessionId: id, mode: session.mode, kind: session.round.kind, totalRounds: ROUNDS, frames: session.round.video.length, size: N, fps: FPS, round: publicRound(session) });
}

// 시작 자세 확인. 점수에는 들어가지 않으므로 오래 맞지 않으면 그냥 시작한다.
function match(session, body, res) {
    if (session.state !== 'matching') return send(res, 200, { matched: true, advanced: session.state === 'ready' });
    const now = Date.now();
    if (now - session.lastMatchAt < MATCH_INTERVAL_MS) return send(res, 429, { matched: false });
    session.lastMatchAt = now;
    const matched = validHand(body.lm) && isMatch(body.lm, session.round.startPose);
    session.hits = matched ? session.hits + 1 : 0;
    const advanced = session.hits >= MATCH_HITS || now - session.openedAt > MATCH_GIVE_UP_MS;
    if (advanced) session.state = 'ready';
    send(res, 200, { matched, advanced });
}

// 화면을 1/15초마다 한 장씩 보낸다. 문제마다 한 번만 열 수 있다.
function stream(session, req, res) {
    if (session.state !== 'ready') return send(res, 409, { error: 'not_ready' });
    session.state = 'playing'; session.startedAt = Date.now();
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    const { video } = session.round, T = video.length; let f = 0, timer = null;
    const tick = () => {
        while (f < T && Date.now() - session.startedAt >= f * 1000 / FPS) { res.write(`data: ${JSON.stringify({ f, d: video[f].toString('base64') })}\n\n`); f++; }
        if (f >= T) { res.write('event: end\ndata: {}\n\n'); return res.end(); }
        timer = setTimeout(tick, Math.max(1, session.startedAt + f * 1000 / FPS - Date.now()));
    };
    req.on('close', () => clearTimeout(timer));
    tick();
}

function track(session, body, res) {
    if (session.state !== 'playing') return send(res, 409, { error: 'not_playing' });
    const elapsed = Date.now() - session.startedAt;
    for (const s of Array.isArray(body.samples) ? body.samples.slice(0, 60) : []) {
        const at = s && s.t, last = session.samples[session.samples.length - 1];
        if (!Number.isFinite(at) || at < 0 || !validHand(s.lm) || session.samples.length >= MAX_SAMPLES) continue;
        if (at > elapsed || elapsed - at > MAX_DELAY_MS) { session.late++; continue; }
        if (last && at / 1000 <= last.t) continue;
        session.samples.push({ t: at / 1000, lm: s.lm.map(p => [p[0], p[1]]) });
    }
    send(res, 200, { ok: true });
}

function finish(session, body, res) {
    if (session.state !== 'playing' || Date.now() - session.startedAt < session.round.video.length * 1000 / FPS) return send(res, 409, { error: 'not_finished' });
    const r = scoreRound(session.round, session.samples);
    session.reviews.push(reviewRound(session.round, session.samples));
    session.results.push({ score: r.score, strict: r.strict, samples: r.samples, late: session.late, passed: r.score !== null && r.score >= session.round.threshold });
    if (session.results.length < ROUNDS) { openRound(session); return send(res, 200, { done: false, round: publicRound(session) }); }
    sessions.delete(session.id);
    const passed = session.results.every(x => x.passed);
    const out = { done: true, passed, mode: session.mode, threshold: MODES[session.mode].threshold, rounds: session.results, review: session.reviews, advisory: { vitals: computeVitalsAdvisory(body.vitalSamples) } };
    if (passed) out.token = issueToken(session.id);
    send(res, 200, out);
}

const server = http.createServer(async (req, res) => {
    try {
        const u = new URL(req.url, 'http://localhost');
        if (req.method === 'GET' && u.pathname === '/api/stream') {
            const s = sessions.get(u.searchParams.get('session'));
            return s ? stream(s, req, res) : send(res, 404, { error: 'no_such_session' });
        }
        if (req.method === 'GET' || req.method === 'HEAD') {
            const hit = STATIC.get(u.pathname);
            if (!hit) return send(res, 404, { error: 'not_found' });
            const data = await fs.promises.readFile(hit[0]);
            res.writeHead(200, { 'Content-Type': hit[1], 'Content-Length': data.length, 'Cache-Control': hit[2] });
            return res.end(req.method === 'HEAD' ? undefined : data);
        }
        if (req.method !== 'POST') return send(res, 405, { error: 'method' });
        let body; try { body = await readJson(req); } catch { return res.destroyed ? undefined : send(res, 400, { error: 'bad_json' }); }
        if (u.pathname === '/api/challenge') return challenge(body, res);
        if (u.pathname === '/api/consume') { const r = consumeToken(body.token); return send(res, r.ok ? 200 : 403, r.ok ? { ok: true, demoProtectedAction: 'granted (placeholder)' } : r); }
        const handler = { '/api/match': match, '/api/track': track, '/api/finish': finish }[u.pathname];
        if (!handler) return send(res, 404, { error: 'not_found' });
        const session = sessions.get(body.sessionId);
        return session ? handler(session, body, res) : send(res, 404, { error: 'no_such_session' });
    } catch (e) {
        console.error(e);
        if (!res.headersSent) send(res, 500, { error: 'internal_error' }); else res.end();
    }
});
if (require.main === module) server.listen(PORT, HOST, () => console.log(`listening on ${HOST}:${PORT}`));
module.exports = { server, sessions };
