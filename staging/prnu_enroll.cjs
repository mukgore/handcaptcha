// Item 4 root, layer 2: CAMERA PRNU ENROLMENT + VERIFICATION.
//
// The real-time-peek attacker defeats every *content* check (it renders the live
// light reflection and injects a consistent sensor fingerprint). The only thing it
// cannot produce is the victim's OWN enrolled camera: PRNU (photo-response non-
// uniformity) is a per-sensor fixed pattern fixed at manufacture. So we enrol the
// device camera's PRNU once (enrolment gated by platform attestation so we know it
// is a genuine device/camera), then verify each challenge's patches match it.
//
// Verify statistic = Peak-to-Correlation-Energy (PCE)-style normalised correlation
// between the session's estimated PRNU and the enrolled reference. Patches are at
// server-chosen, client-aligned landmark boxes, so we correlate aligned (a full PCE
// would also search small shifts; noted, not needed for aligned boxes).
//
// LIMIT (honest): PRNU can be *transplanted* onto a forged frame by an attacker who
// already holds the victim camera's fingerprint (Goljan/Fridrich fingerprint-copy
// attack). Enrolment therefore raises cost enormously (needs the victim's specific
// camera) but is not unbreakable on its own -- platform attestation (layer 1,
// attest.cjs) is the backstop that also binds the session to the genuine device.
'use strict';

const PCE_MIN = 0.50;   // min normalised PRNU correlation to accept as the enrolled camera

function highFreqResidual(patch) {           // patch.rgb length g*g*3, 0..1 -> residual vector
    const g = patch.g, px = patch.rgb, at = (x, y, c) => px[(y * g + x) * 3 + c], res = new Array(g * g * 3);
    for (let y = 0; y < g; y++) for (let x = 0; x < g; x++) for (let c = 0; c < 3; c++) {
        let s = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= g || yy >= g) continue; s += at(xx, yy, c); n++;
        }
        res[(y * g + x) * 3 + c] = at(x, y, c) - s / n;
    }
    return res;
}
function meanResidual(frames, landmark = 0) {  // average high-freq residual -> PRNU estimate
    const acc = []; let n = 0;
    for (const f of frames) {
        const p = f.patches && f.patches[landmark]; if (!p) continue;
        const r = highFreqResidual(p);
        if (!acc.length) acc.length = r.length, acc.fill(0);
        for (let k = 0; k < r.length; k++) acc[k] += r[k];
        n++;
    }
    if (!n) return null;
    for (let k = 0; k < acc.length; k++) acc[k] /= n;
    return acc;
}
function ncc(a, b) {                            // zero-mean normalised cross-correlation
    if (!a || !b || a.length !== b.length) return 0;
    let ma = 0, mb = 0; for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; } ma /= a.length; mb /= a.length;
    let xy = 0, xx = 1e-12, yy = 1e-12;
    for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; xy += x * y; xx += x * x; yy += y * y; }
    return xy / Math.sqrt(xx * yy);
}
// Enrol: estimate the camera PRNU from several reference captures (done once, under
// attestation). Returns the reference pattern K.
function enroll(referenceFrames, landmark = 0) { return meanResidual(referenceFrames, landmark); }
// Verify the session's patches against enrolled K.
function verify(frames, K, landmark = 0) {
    const est = meanResidual(frames, landmark);
    const pce = ncc(est, K);
    return { ok: pce >= PCE_MIN, pce: est ? +pce.toFixed(3) : null, why: pce >= PCE_MIN ? null : 'camera_fingerprint_mismatch' };
}
module.exports = { enroll, verify, ncc, highFreqResidual, PCE_MIN };
