// Do the submitted coordinates behave like a tracked real hand? Round 2 of the
// red/blue tests (docs/static_photo_defense/README.md section 5): hands computed
// from a rigid model follow the video well enough to clear the motion gate, but
//  - palm : a real palm tilts and bends in front of the camera, so wrist + finger
//           bases are never one rigid 2-D shape (95th percentile of the residual
//           after a similarity fit to the middle frame, relative to palm size);
//  - joint: neighbouring joints move together; independent noise per joint does not
//           (correlation of the frame-to-frame steps of joints 9 and 13).
// Both can be imitated by somebody who knows them (round 3).
'use strict';
const PALM = [0, 1, 5, 9, 13, 17], LIMITS = { palm: 0.04, joint: 0.75 };

function centred(lm) {
    const mx = PALM.reduce((s, p) => s+lm[p][0], 0)/PALM.length, my = PALM.reduce((s, p) => s+lm[p][1], 0)/PALM.length;
    return PALM.map(p => [lm[p][0]-mx, lm[p][1]-my]);
}
function evaluate(segments) {
    const runs = segments.map(s => (s.frames || []).filter(f => f.lm).map(f => f.lm)), all = runs.flat();
    if (all.length < 20) return { ok: false, palm: null, joint: null };
    const ref = centred(all[all.length >> 1]), size = ref.reduce((s, q) => s+q[0]**2+q[1]**2, 1e-12);
    const residual = all.map(lm => {
        const q = centred(lm); let a = 0, b = 0, n = 1e-12, e = 0;
        q.forEach((v, i) => { a += v[0]*ref[i][0]+v[1]*ref[i][1]; b += v[0]*ref[i][1]-v[1]*ref[i][0]; n += v[0]**2+v[1]**2; });
        a /= n; b /= n;
        q.forEach((v, i) => { e += (a*v[0]-b*v[1]-ref[i][0])**2 + (b*v[0]+a*v[1]-ref[i][1])**2; });
        return Math.sqrt(e/size);
    }).sort((x, y) => x-y);
    let uv = 0, uu = 1e-12, vv = 1e-12;
    for (const r of runs) for (let i = 1; i < r.length; i++) for (const k of [0, 1]) {
        const u = r[i][9][k]-r[i-1][9][k], v = r[i][13][k]-r[i-1][13][k];
        uv += u*v; uu += u*u; vv += v*v;
    }
    const palm = residual[Math.floor(residual.length*.95)], joint = uv/Math.sqrt(uu*vv);
    return { ok: palm >= LIMITS.palm && joint >= LIMITS.joint, palm, joint };
}
module.exports = { evaluate, LIMITS };
