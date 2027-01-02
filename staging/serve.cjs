// Staging "defense demo" server: integrates the NEW capture-authenticity checks
// (light-reflection + sensor-noise + PRNU + attestation) in ENFORCE mode, on a
// service separate from the live captcha. No private answer pool needed.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const cap = require('./capture_check.cjs');
const prnu = require('./prnu_enroll.cjs');
const attest = require('./attest.cjs');
const vcam = require('./vcam_detect.cjs');
const wa = require('./webauthn.cjs');
const { runMatrix } = require('./selftest.cjs');

const PORT = Number(process.env.PORT || 10000);
const COLORS = [[255,120,120],[120,255,120],[120,120,255],[255,255,255],[255,255,120],[120,255,255]];
const STEPS = 10, STEP_MS = 550;                       // improved challenge entropy (was 6 x 4)
const MOCK_KEY = 'staging-attest-demo-key';            // stands in for the platform hardware key
const sessions = new Map();                             // sessionId -> { light }
const enrolled = new Map();                             // deviceId  -> PRNU reference K
const waCreds = new Map();                              // deviceId  -> stored passkey { credId, spki, signCount }
const waChal = new Map();                               // deviceId  -> { challenge, kind }
const rpOf = req => { const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost'); return { rpId: host.split(':')[0], origin: (req.headers['x-forwarded-proto'] || (host.startsWith('localhost') ? 'http' : 'https')) + '://' + host, host }; };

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
            const strict = u.searchParams.get('strict') === '1';   // ?strict=1 gates every layer (demo)
            // WEB-ENFORCEABLE content: server-side live-light reflection + sensor-noise
            // presence + within-capture noise consistency. These hold up on real webcams
            // and catch injection/fabrication, so they are the real verdict on web.
            const content = cap.evaluate(frames, sess.light);
            // APP-GRADE layers -> ADVISORY on plain web (measured, shown, not gating),
            // because they are unreliable or impossible from a small screen-lit web patch:
            //  - PRNU camera enrolment: a 16x16 screen-lit skin patch carries no usable
            //    sensor PRNU; needs controlled/high-res capture (an app).
            //  - virtual-camera name/enumeration: client-reported and trivially spoofable;
            //    hard-blocking it only false-rejects honest users.
            //  - platform attestation: no such token exists in a plain browser.
            const K = b.deviceId && enrolled.get(b.deviceId);
            const prnuRes = K ? prnu.verify(frames, K, 0) : { ok: true, pce: null, why: null, note: 'not_enrolled' };
            const devs = (b.devices && b.devices.length) ? b.devices : (b.camera ? [{ kind: 'videoinput', label: b.camera, groupId: 'g', deviceId: 'd' }] : []);
            const vcAll = vcam.enumerationSuspicious(devs);
            const activeVirtual = vcam.isVirtualName(b.camera);   // is the ACTIVE camera itself virtual? (strong)
            const vc = { suspicious: vcAll.suspicious, reasons: vcAll.reasons, activeVirtual,
                         otherVirtualPresent: vcAll.reasons.includes('virtual_name') && !activeVirtual };
            const att = b.attest ? attest.verify(b.attest, attest.hmacVerifier(MOCK_KEY))
                                 : { ok: true, why: null, note: 'web_no_platform_attestation' };
            const passed = strict ? (content.ok && prnuRes.ok && !vc.suspicious && att.ok) : content.ok;
            const reason = !content.ok ? content.why
                         : strict ? (!prnuRes.ok ? prnuRes.why : vc.suspicious ? 'virtual_camera' : !att.ok ? att.why : null)
                         : null;
            return send(res, 200, {
                passed, reason, strict, cameraLabel: String(b.camera || '').slice(0, 120),
                checks: {
                    content: { ok: content.ok, enforced: true, noiseOk: content.noiseOk, prnuOk: content.prnuOk, lightOk: content.lightOk,
                               noiseRms: content.noiseRms, prnuCorr: content.prnuCorr, lightR: content.lightR, why: content.why },
                    cameraEnrol: { ...prnuRes, enforced: strict },
                    virtualCam: { ...vc, enforced: strict },
                    attestation: { ...att, enforced: strict },
                },
            });
        }
        // --- WebAuthn passkey "device stamp" (real device binding, web-reachable) ---
        if (req.method === 'POST' && u.pathname === '/api/webauthn/register/options') {
            const b = await body(req); const dev = String(b.deviceId || 'dev'); const { rpId } = rpOf(req);
            const challenge = wa.randomChallenge(); waChal.set(dev, { challenge, kind: 'reg' });
            return send(res, 200, {
                challenge, rp: { id: rpId, name: 'HandCaptcha Demo' },
                user: { id: wa.bufToB64url(Buffer.from(dev)), name: dev, displayName: dev },
                pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
                authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'preferred', residentKey: 'preferred' },
                attestation: 'none', timeout: 60000,
            });
        }
        if (req.method === 'POST' && u.pathname === '/api/webauthn/register/verify') {
            const b = await body(req); const dev = String(b.deviceId || 'dev'); const ch = waChal.get(dev); const { rpId, origin } = rpOf(req);
            if (!ch || ch.kind !== 'reg') return send(res, 400, { ok: false, why: 'no_challenge' });
            waChal.delete(dev);
            let r; try { r = wa.verifyRegistration(b.response || {}, { challenge: ch.challenge, origin, rpId }); }
            catch (e) { return send(res, 400, { ok: false, why: 'parse_error', detail: String(e.message) }); }
            if (r.ok) waCreds.set(dev, { credId: r.credId, spki: r.spki, signCount: r.signCount, alg: r.alg, uv: r.uv, aaguid: r.aaguid });
            return send(res, 200, r);
        }
        if (req.method === 'POST' && u.pathname === '/api/webauthn/auth/options') {
            const b = await body(req); const dev = String(b.deviceId || 'dev'); const cred = waCreds.get(dev);
            if (!cred) return send(res, 400, { ok: false, why: 'not_registered' });
            const challenge = wa.randomChallenge(); waChal.set(dev, { challenge, kind: 'auth' });
            return send(res, 200, { challenge, allowCredentials: [{ type: 'public-key', id: cred.credId }], userVerification: 'preferred', timeout: 60000 });
        }
        if (req.method === 'POST' && u.pathname === '/api/webauthn/auth/verify') {
            const b = await body(req); const dev = String(b.deviceId || 'dev'); const ch = waChal.get(dev); const cred = waCreds.get(dev); const { rpId, origin } = rpOf(req);
            if (!ch || ch.kind !== 'auth') return send(res, 400, { ok: false, why: 'no_challenge' });
            if (!cred) return send(res, 400, { ok: false, why: 'not_registered' });
            waChal.delete(dev);
            let r; try { r = wa.verifyAuthentication(b.response || {}, cred, { challenge: ch.challenge, origin, rpId }); }
            catch (e) { return send(res, 400, { ok: false, why: 'parse_error', detail: String(e.message) }); }
            if (r.ok && typeof r.signCount === 'number') { cred.signCount = r.signCount; waCreds.set(dev, cred); }
            return send(res, 200, { ...r, aaguid: cred.aaguid });
        }

        res.writeHead(404); res.end('not found');
    } catch (e) { send(res, 500, { error: String(e && e.message || e) }); }
});
server.listen(PORT, () => console.log(`staging defense-demo listening on ${PORT}`));
