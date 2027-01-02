// Hand-skin-patch capture check (items 4 & 5, and the server-side half of 1).
//
// Privacy (item 5): the client never sends whole frames. The server names a few
// HAND landmarks per challenge; the client returns only a small GxG raw RGB
// patch of skin around each, per frame. No face, no identity-bearing pixels.
//
// From those patches the SERVER itself computes (never trusting client numbers):
//   A. noise presence  : real capture always carries high-frequency sensor noise;
//                        a too-clean fabricated fill has none.
//   B. PRNU consistency : the FIXED part of that noise (photo-response non-
//                        uniformity -- the sensor's own fingerprint, which exists
//                        because each sensor's pixels differ slightly at manufacture)
//                        must be STABLE across frames. Random per-frame noise with no
//                        fixed pattern (cheap fabrication) fails; a real sensor passes.
//                        NOTE: without a trusted per-device enrolment this proves
//                        "a single real sensor produced all patches", not "THIS user's
//                        camera". Enrolment / platform attestation (attest.cjs, item 4
//                        root) is what binds it to a device.
//   C. light reflection : the challenge flashes a random colour sequence; the patch's
//                        mean colour must track it (server-side correlation, best lag).
//                        A pre-recorded injected video cannot reflect THIS session's
//                        random light -> this is the real injection catcher (item 1).
'use strict';

const NOISE_MIN = 0.004;   // min median high-freq RMS (0..1 scale) -> not too clean
const PRNU_MIN  = 0.30;    // min even/odd PRNU-pattern correlation -> a fixed sensor pattern
const LIGHT_MIN = 0.45;    // min patch-vs-screen colour correlation -> reflects live light
const MIN_FRAMES = 16;

const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
function corr(a, b) {
    const n = Math.min(a.length, b.length); if (n < 3) return 0;
    let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
    let xy = 0, xx = 1e-12, yy = 1e-12;
    for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; xy += x * y; xx += x * x; yy += y * y; }
    return xy / Math.sqrt(xx * yy);
}
// one patch = { g, rgb:[r,g,b, r,g,b, ...] } length g*g*3, values 0..1 (grey world per channel ok)
function highFreq(p) { // residual = patch - 3x3 box blur, per channel; returns {res:[], rms}
    const g = p.g, px = p.rgb, res = new Array(g * g * 3), at = (x, y, c) => px[(y * g + x) * 3 + c];
    let ss = 0;
    for (let y = 0; y < g; y++) for (let x = 0; x < g; x++) for (let c = 0; c < 3; c++) {
        let s = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= g || yy >= g) continue; s += at(xx, yy, c); n++;
        }
        const r = at(x, y, c) - s / n; res[(y * g + x) * 3 + c] = r; ss += r * r;
    }
    return { res, rms: Math.sqrt(ss / res.length) };
}
function patchMeanRGB(p) { const g = p.g, px = p.rgb; let r = 0, gr = 0, b = 0; const n = g * g;
    for (let i = 0; i < n; i++) { r += px[i*3]; gr += px[i*3+1]; b += px[i*3+2]; } return [r/n, gr/n, b/n]; }

// frames: [{ t, patches:[patch,...] }]  (patches in the server-requested landmark order)
// light:  session.light = { stepMs, colors:[[r,g,b],...] }  (0..255)
function evaluate(frames, light) {
    const F = (Array.isArray(frames) ? frames : []).filter(f => f && Array.isArray(f.patches) && f.patches.length
        && f.patches.every(p => p && p.g >= 4 && Array.isArray(p.rgb) && p.rgb.length === p.g * p.g * 3));
    if (F.length < MIN_FRAMES) return { ok: false, why: 'too_few_patches', frames: F.length };
    const nL = F[0].patches.length;

    // --- A & B: per landmark, noise presence + even/odd PRNU consistency ---
    const rmsAll = [], prnuCorrs = [];
    for (let l = 0; l < nL; l++) {
        const hf = F.map(f => highFreq(f.patches[l]));
        for (const h of hf) rmsAll.push(h.rms);
        const len = hf[0].res.length, even = new Array(len).fill(0), odd = new Array(len).fill(0);
        let ne = 0, no = 0;
        hf.forEach((h, i) => { const t = (i & 1) ? odd : even; for (let k = 0; k < len; k++) t[k] += h.res[k]; (i & 1) ? no++ : ne++; });
        for (let k = 0; k < len; k++) { even[k] /= (ne || 1); odd[k] /= (no || 1); }
        prnuCorrs.push(corr(even, odd));
    }
    rmsAll.sort((a, b) => a - b);
    const noiseRms = rmsAll[rmsAll.length >> 1];
    prnuCorrs.sort((a, b) => a - b);
    const prnuCorr = prnuCorrs[prnuCorrs.length >> 1];       // median landmark
    const noiseOk = noiseRms >= NOISE_MIN;
    const prnuOk = prnuCorr >= PRNU_MIN;

    // --- C: server-side light reflection (best lag <= 500ms), detrended channel shares ---
    const share = c => { const s = c[0] + c[1] + c[2] || 1; return [c[0]/s, c[1]/s, c[2]/s]; };
    const span = light.stepMs * light.colors.length;
    let lightR = null;
    const samples = F.map(f => ({ t: f.t, rgb: patchMeanRGB(f.patches[0]) })).filter(s => Number.isFinite(s.t));
    for (let lag = 0; lag <= 500; lag += 50) {
        const use = samples.filter(s => s.t >= lag && s.t - lag < span);
        if (use.length < 12) continue;
        const t = use.map(s => s.t);
        const detr = rows => { const n = rows.length, mt = mean(t), vt = t.reduce((a, b) => a + (b - mt) ** 2, 1e-9);
            return [0,1,2].flatMap(k => { const m = mean(rows.map(r => r[k])), sl = rows.reduce((a, r, i) => a + (r[k]-m)*(t[i]-mt), 0)/vt;
                return rows.map((r, i) => r[k]-m-sl*(t[i]-mt)); }); };
        const hand = detr(use.map(s => share(s.rgb)));
        const screen = detr(use.map(s => share(light.colors[Math.floor((s.t - lag) / light.stepMs)])));
        const r = corr(hand, screen);
        if (lightR === null || r > lightR) lightR = r;
    }
    const lightOk = lightR !== null && lightR >= LIGHT_MIN;

    return {
        ok: noiseOk && prnuOk && lightOk,
        noiseOk, prnuOk, lightOk,
        noiseRms: +noiseRms.toFixed(5), prnuCorr: +prnuCorr.toFixed(3), lightR: lightR === null ? null : +lightR.toFixed(3),
        why: !noiseOk ? 'too_clean' : !prnuOk ? 'no_sensor_fingerprint' : !lightOk ? 'no_live_light_reflection' : null,
    };
}
module.exports = { evaluate, NOISE_MIN, PRNU_MIN, LIGHT_MIN };
