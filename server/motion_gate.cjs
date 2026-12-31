// Motion-following gate: did the submitted hand actually perform the clip's
// finger movement? Blocks still photos and photos that are moved, looped or
// warped in front of a virtual camera (docs/static_photo_defense/README.md).
//
// Why a separate gate: scoring.computeScores() averages joint-angle error over
// time and joints, so a hand that never moves still clears 0.25 on clips where
// only one or two fingers move. This module looks at movement only.
//
//  1. Each frame is expressed in the palm's own coordinate frame (similarity
//     fit of wrist + four finger bases onto a fixed template). Moving, turning
//     or zooming a photo changes nothing in that frame.
//  2. The trajectories of the five fingertips in that frame, minus their time
//     average, are correlated with the clip's own trajectories (r), allowing
//     the person a delay of up to MAX_LAG clip frames.
//  3. gain = share of the clip's movement that was reproduced (still hand: 0).
//     margin = r minus the best r against any OTHER clip of the pool, so a
//     generic movement that fits every clip a little is not accepted.
//     best = r of the better-followed clip.
// r, gain and margin are averaged over the session's two clips. The cross-clip segment
// is skipped (there is no video movement to follow in it).
'use strict';

const PALM = [0, 5, 9, 13, 17], TIPS = [4, 8, 12, 16, 20];
const TEMPLATE = [[0, 0], [-.25, -.95], [0, -1], [.2, -.93], [.38, -.8]];
const MAX_LAG = 20, LAG_STEP = 2; // clip frames (30 fps)
// Chosen on 18 recorded participants and the photo attacks of round 1; see the doc.
// `best` (r of the better of the two clips) was added after a warped photo cleared the
// averages with two mediocre clips (r .45 and .53).
const LIMITS = { r: 0.40, gain: 0.25, margin: -0.05, best: 0.70 };

const turn = lm => (lm[5][0]-lm[0][0])*(lm[17][1]-lm[0][1]) - (lm[5][1]-lm[0][1])*(lm[17][0]-lm[0][0]);

// Fingertip positions in the palm frame: [x4,y4,x8,y8,...]
function tipsInPalm(lm, flip) {
    const p = i => [flip ? -lm[i][0] : lm[i][0], lm[i][1]];
    let mx = 0, my = 0, tx = 0, ty = 0;
    PALM.forEach((j, i) => { const q = p(j); mx += q[0]/5; my += q[1]/5; tx += TEMPLATE[i][0]/5; ty += TEMPLATE[i][1]/5; });
    let a = 0, b = 0, n = 1e-12;
    PALM.forEach((j, i) => {
        const q = p(j), x = q[0]-mx, y = q[1]-my, u = TEMPLATE[i][0]-tx, v = TEMPLATE[i][1]-ty;
        a += x*u + y*v; b += x*v - y*u; n += x*x + y*y;
    });
    a /= n; b /= n;
    return TIPS.flatMap(t => { const q = p(t), x = q[0]-mx, y = q[1]-my; return [a*x - b*y + tx, b*x + a*y + ty]; });
}
// Left/right orientation is decided once per trajectory, by majority.
function trajectory(frames) {
    const left = frames.reduce((s, f) => s + (turn(f) > 0 ? 1 : -1), 0) >= 0;
    return frames.map(f => tipsInPalm(f, !left));
}
function resample(d, n) {
    if (d.length === n) return d;
    return Array.from({ length: n }, (_, t) => {
        const x = n > 1 ? t/(n-1)*(d.length-1) : 0, lo = Math.floor(x), hi = Math.min(lo+1, d.length-1), f = x-lo;
        return d[lo].map((v, i) => v*(1-f) + d[hi][i]*f);
    });
}
function centred(X) {
    const m = X[0].map((_, i) => X.reduce((s, r) => s + r[i], 0)/X.length);
    return X.map(r => r.map((v, i) => v - m[i]));
}
function follow(user, clip) {
    const u = centred(user), c = centred(clip), n = c.length;
    let best = null;
    for (let lag = 0; lag <= MAX_LAG; lag += LAG_STEP) {
        let uc = 0, uu = 1e-12, cc = 1e-12;
        for (let t = 0; t < n; t++) {
            const a = u[Math.min(n-1, t+lag)], b = c[t];
            for (let i = 0; i < b.length; i++) { uc += a[i]*b[i]; uu += a[i]*a[i]; cc += b[i]*b[i]; }
        }
        const r = uc/Math.sqrt(uu*cc);
        if (!best || r > best.r) best = { r, gain: uc/cc, lag };
    }
    return best;
}

// segments/keyframes: same shapes as scoring.computeScores().
// pool: Map clipId -> clip (server/clips.cjs).
function evaluate(segments, keyframes, pool) {
    const wanted = new Set(keyframes.map(k => k.clipId)), byClip = new Map();
    for (const seg of segments) {
        const from = keyframes[seg.fromKf], to = keyframes[seg.toKf];
        if (!from || !to || from.clipId !== to.clipId) continue;
        const user = (seg.frames || []).filter(f => f.lm).map(f => f.lm);
        const clip = from.allBaseLm.slice(from.frameIdx, to.frameIdx+1);
        if (user.length < 3 || clip.length < 2) continue;
        const g = byClip.get(from.clipId) || { user: [], clip: [] };
        g.user.push({ frames: user, n: clip.length }); g.clip.push(...clip);
        byClip.set(from.clipId, g);
    }
    const perClip = [];
    for (const [clipId, g] of byClip) {
        const all = trajectory(g.user.flatMap(s => s.frames));
        let at = 0;
        const user = g.user.flatMap(s => resample(all.slice(at, at += s.frames.length), s.n));
        const own = follow(user, trajectory(g.clip));
        let other = -1;
        for (const [id, c] of pool) if (id !== clipId) other = Math.max(other, follow(user, resample(trajectory(c.byMirror.false.frames), user.length)).r);
        perClip.push({ ...own, margin: own.r - other });
    }
    if (perClip.length < wanted.size) return { ok: false, r: null, gain: null, margin: null, best: null, perClip };
    const mean = k => perClip.reduce((s, c) => s + c[k], 0)/perClip.length;
    const r = mean('r'), gain = mean('gain'), margin = mean('margin'), best = Math.max(...perClip.map(c => c.r));
    return { ok: r >= LIMITS.r && gain >= LIMITS.gain && margin >= LIMITS.margin && best >= LIMITS.best, r, gain, margin, best, perClip };
}

module.exports = { evaluate, trajectory, resample, follow, LIMITS };
