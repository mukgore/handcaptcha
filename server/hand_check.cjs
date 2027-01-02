// Do the submitted coordinates behave like a tracked real hand? Round 2 of the
// red/blue tests (docs/static_photo_defense/README.md section 5): hands computed
// from a rigid model follow the video well enough to clear the motion gate, but
//  - palm : a real palm tilts and bends in front of the camera, so the five points
//           that define the motion gate's palm frame (wrist + four finger bases)
//           are never one rigid 2-D shape (95th percentile of the residual after a
//           similarity fit to the middle frame, relative to palm size);
//  - joint: neighbouring joints move together; independent noise per joint does not
//           (correlation of the frame-to-frame steps of joints 9 and 13).
// The palm set is exactly motion_gate.js's PALM = [0,5,9,13,17]. Earlier this check
// also used joint 1 (thumb base), which the motion gate ignores: an attacker could
// wobble only joint 1 to clear this check without touching the motion score
// (the "trick" attack, dot_occlusion.md section 3). Keeping the two checks on the
// same five points means any wobble that clears this one also moves the points the
// motion gate scores from, so it costs motion score. The 'spread' guard (95th
// percentile of the largest single-point share of the non-rigid residual energy)
// catches a wobble injected into just one palm point: a real palm deforms across
// the knuckles, so no one point dominates (humans & a coherent fake sit near 0.5;
// a single-point wobble is 0.68+). Spreading the wobble to evade it costs motion
// score. Both can still be imitated by somebody who knows them, but not for free.
'use strict';
const PALM = [0, 5, 9, 13, 17], LIMITS = { palm: 0.04, joint: 0.75, spread: 0.65 };

function centred(lm) {
    const mx = PALM.reduce((s, p) => s+lm[p][0], 0)/PALM.length, my = PALM.reduce((s, p) => s+lm[p][1], 0)/PALM.length;
    return PALM.map(p => [lm[p][0]-mx, lm[p][1]-my]);
}
function evaluate(segments) {
    const runs = segments.map(s => (s.frames || []).filter(f => f.lm).map(f => f.lm)), all = runs.flat();
    if (all.length < 20) return { ok: false, palm: null, joint: null };
    const ref = centred(all[all.length >> 1]), size = ref.reduce((s, q) => s+q[0]**2+q[1]**2, 1e-12);
    const shares = [];
    const residual = all.map(lm => {
        const q = centred(lm); let a = 0, b = 0, n = 1e-12, e = 0;
        q.forEach((v, i) => { a += v[0]*ref[i][0]+v[1]*ref[i][1]; b += v[0]*ref[i][1]-v[1]*ref[i][0]; n += v[0]**2+v[1]**2; });
        a /= n; b /= n;
        let emax = 0;
        q.forEach((v, i) => { const pe = (a*v[0]-b*v[1]-ref[i][0])**2 + (b*v[0]+a*v[1]-ref[i][1])**2; e += pe; if (pe > emax) emax = pe; });
        shares.push(emax/(e + 1e-12));                 // share of the non-rigid residual carried by one palm point
        return Math.sqrt(e/size);
    }).sort((x, y) => x-y);
    shares.sort((x, y) => x-y);
    const spread = shares[Math.floor(shares.length*.95)]; // a real palm deforms across the knuckles; a single injected wobble sits on one point
    let uv = 0, uu = 1e-12, vv = 1e-12;
    for (const r of runs) for (let i = 1; i < r.length; i++) for (const k of [0, 1]) {
        const u = r[i][9][k]-r[i-1][9][k], v = r[i][13][k]-r[i-1][13][k];
        uv += u*v; uu += u*u; vv += v*v;
    }
    const palm = residual[Math.floor(residual.length*.95)], joint = uv/Math.sqrt(uu*vv);
    return { ok: palm >= LIMITS.palm && joint >= LIMITS.joint && spread <= LIMITS.spread, palm, joint, spread };
}
module.exports = { evaluate, LIMITS };
