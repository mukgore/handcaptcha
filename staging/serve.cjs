// Staging "defense demo" server: integrates the NEW capture-authenticity checks
// (light-reflection + sensor-noise + PRNU + attestation) in ENFORCE mode, on a
// service separate from the live captcha. No private answer pool needed.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const cap = require('./capture_check.cjs');
const prnu = require('./prnu_enroll.cjs');
const attest = require('./attest.cjs');
const vcam = require('./vcam_detect.cjs');
const { runMatrix } = require('./selftest.cjs');

const PORT = Number(process.env.PORT || 10000);
const COLORS = [[255,120,120],[120,255,120],[120,120,255],[255,255,255],[255,255,120],[120,255,255]];
const STEPS = 10, STEP_MS = 550;                       // improved challenge entropy (was 6 x 4)
const MOCK_KEY = 'staging-attest-demo-key';            // stands in for the platform hardware key
const sessions = new Map();                             // sessionId -> { light }
const enrolled = new Map();                             // deviceId  -> PRNU reference K

function lightSequence() {
    const out = [];
    while (out.length < STEPS) { const c = crypto.randomInt(COLORS.length); if (c !== out.at(-1)) out.push(c); }
    return { stepMs: STEP_MS, colors: out.map(i => COLORS[i]) };
}
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
function body(req) { return new Promise((ok, no) => { let d = ''; req.on('data', c => { d += c; if (d.length > 8e6) req.destroy(); }); req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { no(e); } }); }); }

const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    try {
        if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html'))
            return fs.createReadStream(path.join(__dirname, 'public', 'index.html')).pipe(res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }));
        if (req.method === 'GET' && u.pathname === '/api/selftest')
            return send(res, 200, runMatrix(Number(u.searchParams.get('n')) || 40));

        if (req.method === 'POST' && u.pathname === '/api/challenge') {
            const id = crypto.randomBytes(8).toString('hex');
            const light = lightSequence();
            sessions.set(id, { light, at: Date.now() });
            return send(res, 200, { sessionId: id, light, box: 0.26, nonce: attest.issueNonce() });
        }
        if (req.method === 'POST' && u.pathname === '/api/enroll') {
            const b = await body(req);
            if (!b.deviceId || !Array.isArray(b.frames)) return send(res, 400, { error: 'bad_request' });
            const K = prnu.enroll(b.frames, 0);
            if (!K) return send(res, 400, { error: 'too_few_frames' });
            enrolled.set(b.deviceId, K);
            return send(res, 200, { ok: true, enrolledFrames: b.frames.length });
        }
        if (req.method === 'POST' && u.pathname === '/api/verify') {
            const b = await body(req);
            const sess = b.sessionId && sessions.get(b.sessionId);
            if (!sess) return send(res, 404, { error: 'unknown_session' });
            sessions.delete(b.sessionId);
            const frames = Array.isArray(b.frames) ? b.frames : [];
            // L0 content (ENFORCE): sensor-noise + PRNU-consistency + server-side live-light
            const content = cap.evaluate(frames, sess.light);
            // L1 camera enrolment (ENFORCE when enrolled; else advisory with note)
            const K = b.deviceId && enrolled.get(b.deviceId);
            const prnuRes = K ? prnu.verify(frames, K, 0) : { ok: true, pce: null, why: null, note: 'not_enrolled_advisory' };
            // item 3 virtual-camera (ENFORCE name/enumeration)
            const vc = vcam.enumerationSuspicious(b.devices || (b.camera ? [{ kind: 'videoinput', label: b.camera, groupId: 'g', deviceId: 'd' }] : []));
            // L2 attestation (ENFORCE when a token is present; on plain web none exists -> advisory + web-limit note)
            const att = b.attest ? attest.verify(b.attest, attest.hmacVerifier(MOCK_KEY))
                                 : { ok: true, why: null, note: 'web_no_platform_attestation_advisory' };
            const passed = content.ok && prnuRes.ok && !vc.suspicious && att.ok;
            const reason = !content.ok ? content.why : !prnuRes.ok ? prnuRes.why : vc.suspicious ? 'virtual_camera' : !att.ok ? att.why : null;
            return send(res, 200, {
                passed, reason,
                checks: {
                    content: { ok: content.ok, noiseOk: content.noiseOk, prnuOk: content.prnuOk, lightOk: content.lightOk,
                               noiseRms: content.noiseRms, prnuCorr: content.prnuCorr, lightR: content.lightR, why: content.why },
                    cameraEnrol: prnuRes, virtualCam: vc, attestation: att,
                },
            });
        }
        res.writeHead(404); res.end('not found');
    } catch (e) { send(res, 500, { error: String(e && e.message || e) }); }
});
server.listen(PORT, () => console.log(`staging defense-demo listening on ${PORT}`));
