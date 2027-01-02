'use strict';
const assert = require('assert');
const vcam = require('./vcam_detect.cjs');
const attest = require('./attest.cjs');
const crypto = require('crypto');
let ok = 0;
const t = (name, fn) => { fn(); ok++; console.log('  ok -', name); };

// --- item 3: virtual-camera detection ---
t('virtual names flagged', () => {
    for (const n of ['OBS Virtual Camera','ManyCam Video','Snap Camera','NVIDIA Broadcast','v4l2loopback'])
        assert(vcam.isVirtualName(n), n);
});
t('real camera names pass', () => {
    for (const n of ['Integrated Camera','FaceTime HD Camera','Logitech BRIO','USB2.0 HD UVC WebCam'])
        assert(!vcam.isVirtualName(n), n);
});
t('enumeration: real integrated cam (paired audio group) not suspicious', () => {
    const r = vcam.enumerationSuspicious([
        { kind:'videoinput', deviceId:'v1', groupId:'g1', label:'Integrated Camera' },
        { kind:'audioinput', deviceId:'a1', groupId:'g1', label:'Microphone' },
    ]);
    assert.strictEqual(r.suspicious, false, JSON.stringify(r));
});
t('enumeration: lone unpaired videoinput flagged', () => {
    const r = vcam.enumerationSuspicious([{ kind:'videoinput', deviceId:'v1', groupId:'g9', label:'HD Camera' }]);
    assert(r.suspicious && r.reasons.includes('unpaired_group'), JSON.stringify(r));
});
t('enumeration: virtual name + duplicate labels flagged', () => {
    const r = vcam.enumerationSuspicious([
        { kind:'videoinput', deviceId:'v1', groupId:'g1', label:'OBS Virtual Camera' },
        { kind:'videoinput', deviceId:'v2', groupId:'g2', label:'OBS Virtual Camera' },
    ]);
    assert(r.suspicious && r.reasons.includes('virtual_name') && r.reasons.includes('duplicate_labels'), JSON.stringify(r));
});

// --- item 4 root: attestation flow ---
const KEY = 'platform-mock-key';
const sign = (nonce, dev) => crypto.createHmac('sha256', KEY).update(`${nonce}|${dev}`).digest('hex');
t('valid attestation token accepted', () => {
    const n = attest.issueNonce();
    const r = attest.verify({ nonce:n, deviceId:'devA', sig:sign(n,'devA') }, attest.hmacVerifier(KEY));
    assert(r.ok, JSON.stringify(r));
});
t('unknown nonce rejected', () => {
    const r = attest.verify({ nonce:'deadbeef', deviceId:'d', sig:'x' }, attest.hmacVerifier(KEY));
    assert(!r.ok && r.why==='unknown_nonce', JSON.stringify(r));
});
t('bad signature rejected', () => {
    const n = attest.issueNonce();
    const r = attest.verify({ nonce:n, deviceId:'devA', sig:'0'.repeat(64) }, attest.hmacVerifier(KEY));
    assert(!r.ok && r.why==='bad_signature', JSON.stringify(r));
});
t('replay (reused nonce) rejected', () => {
    const n = attest.issueNonce();
    const tok = { nonce:n, deviceId:'devA', sig:sign(n,'devA') };
    assert(attest.verify(tok, attest.hmacVerifier(KEY)).ok);
    const r2 = attest.verify(tok, attest.hmacVerifier(KEY));
    assert(!r2.ok && (r2.why==='replayed' || r2.why==='unknown_nonce'), JSON.stringify(r2));
});
console.log(`\nALL ${ok} UNIT TESTS PASSED`);
