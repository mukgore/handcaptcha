// Item 4 (root fix), server side only. The strongest defense against injection is
// proving the frames came from a genuine device capture path. On a NATIVE APP this
// is Apple App Attest / Android Play Integrity; on the WEB the reachable ceiling is a
// WebAuthn assertion binding the session to a hardware authenticator (it attests the
// device/user, not the camera path -- documented limit). This module is the server
// half: issue a per-challenge nonce, then verify a signed attestation token that binds
// that nonce. The client/app supplies the real platform token; here the signature is
// checked with an enrolled verifier. Tests use an HMAC mock key in place of the
// platform's real (asymmetric) key -- the verification flow is what we exercise.
'use strict';
const crypto = require('crypto');

const nonces = new Map(); // nonce -> { exp }
const NONCE_TTL_MS = 2 * 60 * 1000;
const used = new Set();   // replay guard

function issueNonce() {
    const n = crypto.randomBytes(16).toString('hex');
    nonces.set(n, { exp: Date.now() + NONCE_TTL_MS });
    return n;
}
// token = { nonce, deviceId, sig }  where sig = HMAC-SHA256(key, nonce|deviceId) (mock).
// verifySig(token) -> boolean is injected so production can swap in App Attest /
// Play Integrity / WebAuthn signature verification without touching this flow.
function verify(token, verifySig) {
    if (!token || typeof token !== 'object') return { ok: false, why: 'no_token' };
    const { nonce } = token;
    const rec = nonce && nonces.get(nonce);
    if (!rec) return { ok: false, why: 'unknown_nonce' };
    if (Date.now() > rec.exp) { nonces.delete(nonce); return { ok: false, why: 'expired' }; }
    if (used.has(nonce)) return { ok: false, why: 'replayed' };
    if (typeof verifySig !== 'function' || !verifySig(token)) return { ok: false, why: 'bad_signature' };
    nonces.delete(nonce); used.add(nonce);
    return { ok: true };
}
// Mock verifier for tests: stands in for the platform's attestation signature check.
function hmacVerifier(key) {
    return token => {
        if (!token || !token.sig) return false;
        const want = crypto.createHmac('sha256', key).update(`${token.nonce}|${token.deviceId || ''}`).digest('hex');
        return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(String(token.sig).padEnd(want.length).slice(0, want.length)));
    };
}
module.exports = { issueNonce, verify, hmacVerifier, NONCE_TTL_MS };
