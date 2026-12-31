// Is the picture coming from a real camera? Three layers, weakest claim first
// (docs/static_photo_defense/README.md section 4 has the sources and the limits).
//
//  1. name   : the selected device calls itself a virtual camera. Enforced.
//  2. frozen : consecutive camera frames are bit-identical in two native-resolution
//              patches. A sensor never repeats its noise; a still picture sent
//              through a virtual camera does. Enforced.
//  3. light  : the page shows a random colour sequence chosen here while the palm is
//              held up; light reflected by the hand must change with it (Face
//              Flashing, NDSS 2018). Only logged until real webcams have been
//              measured; CAMERA_LIGHT=enforce turns it into a requirement.
//
// The browser reports all three, so somebody who calls the API without the page can
// invent them. This stops virtual-camera software used with the page, nothing more.
'use strict';
const crypto = require('crypto');

// Apps that relay a real phone camera (DroidCam, Iriun, Camo) are deliberately absent.
const VIRTUAL_NAME = /\bobs\b|virtual|vcam|manycam|snap camera|xsplit|splitcam|webcamoid|youcam|v4l2|loopback|dummy|sparkocam|altercam|avatarify|deepfacelive|\bndi\b/i;
const isVirtualName = label => typeof label === 'string' && VIRTUAL_NAME.test(label.slice(0, 200));

const COLORS = [[255, 120, 120], [120, 255, 120], [120, 120, 255], [255, 255, 255]];
const STEPS = 6, STEP_MS = 550; // under two changes a second, below the WCAG 2.3.1 limit of three flashes
const MIN_PAIRS = 30, FROZEN_SHARE = 0.5, LIGHT_R = 0.5;

function lightSequence() {
    const out = [];
    while (out.length < STEPS) { const c = crypto.randomInt(COLORS.length); if (c !== out.at(-1)) out.push(c); }
    return { stepMs: STEP_MS, colors: out.map(i => COLORS[i]) };
}

const share = c => { const s = c[0] + c[1] + c[2] || 1; return [c[0]/s, c[1]/s, c[2]/s]; };
// Correlation of the hand's colour with the screen's, best delay up to 0.5 s, slow drift removed.
function lightResponse(samples, light) {
    const s = (Array.isArray(samples) ? samples.slice(0, 600) : []).filter(x => x && Number.isFinite(x.t) &&
        Array.isArray(x.rgb) && x.rgb.length === 3 && x.rgb.every(Number.isFinite));
    if (s.length < 20 || s.at(-1).t < light.stepMs*light.colors.length*.7) return null;
    const flat = (rows, t) => { // subtract each channel's straight-line trend
        const n = t.length, mt = t.reduce((a, b) => a+b)/n, vt = t.reduce((a, b) => a+(b-mt)**2, 1e-9);
        return [0, 1, 2].flatMap(k => {
            const m = rows.reduce((a, r) => a+r[k], 0)/n, slope = rows.reduce((a, r, i) => a+(r[k]-m)*(t[i]-mt), 0)/vt;
            return rows.map((r, i) => r[k]-m-slope*(t[i]-mt));
        });
    };
    let best = null;
    for (let lag = 0; lag <= 500; lag += 50) {
        const use = s.filter(x => x.t >= lag && x.t - lag < light.stepMs*light.colors.length);
        if (use.length < 20) continue;
        const t = use.map(x => x.t), hand = flat(use.map(x => share(x.rgb)), t);
        const screen = flat(use.map(x => share(light.colors[Math.floor((x.t-lag)/light.stepMs)])), t);
        let xy = 0, xx = 1e-12, yy = 1e-12;
        hand.forEach((h, i) => { xy += h*screen[i]; xx += h*h; yy += screen[i]**2; });
        const r = xy/Math.sqrt(xx*yy);
        if (!best || r > best.r) best = { r, lag, strength: xy/yy };
    }
    return best;
}

function evaluate(report, light) {
    const c = report && typeof report === 'object' ? report : {};
    const pairs = Number.isInteger(c.pairs) ? c.pairs : 0, same = Number.isInteger(c.same) ? c.same : 0;
    const response = lightResponse(c.light, light);
    const virtualName = isVirtualName(c.label), frozen = pairs >= MIN_PAIRS && same/pairs >= FROZEN_SHARE;
    const dark = process.env.CAMERA_LIGHT === 'enforce' && !(response && response.r >= LIGHT_R);
    return { ok: !virtualName && !frozen && !dark, virtualName, frozen, pairs, sameShare: pairs ? same/pairs : null, light: response };
}

module.exports = { isVirtualName, lightSequence, lightResponse, evaluate };
