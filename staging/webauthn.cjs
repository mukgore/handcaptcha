// Minimal, dependency-free WebAuthn (passkey) verifier for the staging demo.
// Demonstrates DEVICE BINDING: the browser's platform authenticator creates a
// hardware-bound key (passkey) and signs a one-time server challenge, proving
// possession of THIS device's secure key. This is the web-reachable slice of
// the "real camera stamp" (attestation).
//
// Scope (honest): this verifies possession of a platform-bound credential and a
// fresh signature over the server challenge (anti-replay). It accepts self /
// 'none' attestation and does NOT walk the vendor attestation certificate chain,
// so it proves "a hardware-bound passkey on this device signed now", not yet
// "genuine Apple/Google hardware model X". That extra proof needs the
// attestationObject's att cert chain checked against FIDO/vendor roots (noted).
'use strict';
const crypto = require('crypto');

const b64urlToBuf = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='), 'base64');
const bufToB64url = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha256 = b => crypto.createHash('sha256').update(b).digest();

// --- minimal CBOR decoder (enough for attestationObject + COSE keys) ----------
function cborDecode(buf) {
    let p = 0;
    function readLen(ai) {
        if (ai < 24) return ai;
        if (ai === 24) { const v = buf[p]; p += 1; return v; }
        if (ai === 25) { const v = buf.readUInt16BE(p); p += 2; return v; }
        if (ai === 26) { const v = buf.readUInt32BE(p); p += 4; return v; }
        if (ai === 27) { const v = Number(buf.readBigUInt64BE(p)); p += 8; return v; }
        throw new Error('cbor len ' + ai);
    }
    function item() {
        const b = buf[p]; p += 1; const mt = b >> 5, ai = b & 0x1f;
        switch (mt) {
            case 0: return readLen(ai);                       // uint
            case 1: return -1 - readLen(ai);                  // negint
            case 2: { const n = readLen(ai); const v = buf.slice(p, p + n); p += n; return v; } // bytes
            case 3: { const n = readLen(ai); const v = buf.slice(p, p + n).toString('utf8'); p += n; return v; } // text
            case 4: { const n = readLen(ai); const a = []; for (let i = 0; i < n; i++) a.push(item()); return a; } // array
            case 5: { const n = readLen(ai); const m = new Map(); for (let i = 0; i < n; i++) { const k = item(); m.set(k, item()); } return m; } // map
            case 7: { if (ai === 20) return false; if (ai === 21) return true; if (ai === 22) return null; if (ai === 26) { const v = buf.readFloatBE(p); p += 4; return v; } if (ai === 27) { const v = buf.readDoubleBE(p); p += 8; return v; } return null; }
            default: throw new Error('cbor mt ' + mt);
        }
    }
    return { value: item(), bytesRead: p };
}

// COSE EC2 (P-256, alg ES256 -7) public key -> Node public key via SPKI DER.
const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex');
function coseToPublicKey(cose) {           // cose: Map
    const kty = cose.get(1), alg = cose.get(3);
    if (kty === 2 && alg === -7) {         // EC2 / ES256
        const x = cose.get(-2), y = cose.get(-3);
        if (!x || !y || x.length !== 32 || y.length !== 32) throw new Error('bad EC coords');
        const der = Buffer.concat([P256_SPKI_PREFIX, x, y]);
        return { key: crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }), alg: 'ES256' };
    }
    throw new Error('unsupported_cose_alg_' + alg);   // (RS256 etc. omitted; platform authenticators use ES256)
}

// authenticatorData: rpIdHash(32) | flags(1) | signCount(4) | [attestedCredData]
function parseAuthData(ad) {
    const rpIdHash = ad.slice(0, 32), flags = ad[32];
    const signCount = ad.readUInt32BE(33);
    const out = { rpIdHash, flags, up: !!(flags & 0x01), uv: !!(flags & 0x04), at: !!(flags & 0x40), signCount };
    if (out.at) {
        out.aaguid = ad.slice(37, 53);
        const idLen = ad.readUInt16BE(53);
        out.credId = ad.slice(55, 55 + idLen);
        const { value } = cborDecode(ad.slice(55 + idLen));
        out.cose = value;
    }
    return out;
}

function checkClientData(clientDataJSON, type, expectedChallengeB64url, expectedOrigin) {
    const c = JSON.parse(Buffer.from(clientDataJSON).toString('utf8'));
    if (c.type !== type) return 'bad_type';
    if (c.challenge !== expectedChallengeB64url) return 'challenge_mismatch';
    if (expectedOrigin && c.origin !== expectedOrigin) return 'origin_mismatch';
    return null;
}

// Registration: store the credential's public key.
function verifyRegistration({ attestationObject, clientDataJSON }, { challenge, origin, rpId }) {
    const why = checkClientData(b64urlToBuf(clientDataJSON), 'webauthn.create', challenge, origin);
    if (why) return { ok: false, why };
    const { value: att } = cborDecode(b64urlToBuf(attestationObject));
    const authData = parseAuthData(att.get('authData'));
    if (sha256(Buffer.from(rpId)).compare(authData.rpIdHash) !== 0) return { ok: false, why: 'rpid_mismatch' };
    if (!authData.at || !authData.cose) return { ok: false, why: 'no_credential' };
    const pk = coseToPublicKey(authData.cose);
    return {
        ok: true, fmt: att.get('fmt'),
        credId: bufToB64url(authData.credId),
        spki: pk.key.export({ type: 'spki', format: 'der' }).toString('base64'),
        alg: pk.alg, uv: authData.uv, signCount: authData.signCount,
        aaguid: authData.aaguid ? authData.aaguid.toString('hex') : null,
    };
}

// Authentication: verify the device signed the fresh challenge with the stored key.
function verifyAuthentication({ authenticatorData, clientDataJSON, signature }, stored, { challenge, origin, rpId }) {
    const why = checkClientData(b64urlToBuf(clientDataJSON), 'webauthn.get', challenge, origin);
    if (why) return { ok: false, why };
    const ad = b64urlToBuf(authenticatorData);
    const info = parseAuthData(ad);
    if (sha256(Buffer.from(rpId)).compare(info.rpIdHash) !== 0) return { ok: false, why: 'rpid_mismatch' };
    if (!info.up) return { ok: false, why: 'user_not_present' };
    const key = crypto.createPublicKey({ key: Buffer.from(stored.spki, 'base64'), format: 'der', type: 'spki' });
    const signed = Buffer.concat([ad, sha256(b64urlToBuf(clientDataJSON))]);
    const valid = crypto.verify('sha256', signed, key, b64urlToBuf(signature));   // ES256 = ECDSA/SHA-256, DER sig
    if (!valid) return { ok: false, why: 'bad_signature' };
    const replay = info.signCount !== 0 && info.signCount <= (stored.signCount || 0);
    return { ok: true, uv: info.uv, signCount: info.signCount, signCountReplay: replay };
}

module.exports = { verifyRegistration, verifyAuthentication, bufToB64url, b64urlToBuf, randomChallenge: () => bufToB64url(crypto.randomBytes(32)) };
