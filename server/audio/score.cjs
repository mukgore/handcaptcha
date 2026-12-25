// Compares a tracked hand with the target motion.
//
// The audible stretches tell us how THIS person follows (reaction lag plus
// Bluetooth delay, how far they move, where they rest). Those few numbers are
// fitted there and then frozen, and the silent gaps are judged with them.
'use strict';
const F = require('../../experiments/audio_common/features.js');

const MAX_LAG = { finger: 1.2, space: 1.05, mix: .9 }, LAG_STEP = .03;
const SETTLE = { finger: 1, space: 0, mix: 0 }; // seconds to find the first note, not scored
const GAIN = [.6, 1.6], OFFSET = .35;
const MIN_HEARD_MOVEMENT = .4;
const MIN_FINGER_RANGE = 25;      // mean degrees between fist and open hand
const MIN_REACH = [.12, .09, .15]; // image widths; the last is log palm size
const MIN_FPS = 5;
// Set from the simulated people and bots in test.cjs, NOT from human data.
const LIMITS = {
    finger: { heard: .18, gap: .24, slope: .4 },
    space: { heard: .20, gap: .22, slope: .4 },
    mix: { heard: .16, gap: .24, slope: .3 }, // the worse of the two movements must meet these
};
// Signs of a program, applied only to an attempt that would otherwise pass.
//  - precision: the recorded attack of 2026-12-24 was off by .010-.015; simulated
//    people by .025 or more. No recording of a real person passing exists yet.
//  - bones: a camera model re-estimates the hand every frame, so bone lengths
//    drift smoothly: correlation between frames .76-.94 in seven real clips
//    (five partly masked), .33 or more when thinned to 6 fps. A rigid model hand
//    with random jitter gives about 0; without jitter nothing varies at all.
// A bot that copies these properties still passes.
const MIN_HEARD_ERROR = .02, MIN_BONE_SMOOTHNESS = .2, MIN_BONE_VARIATION = .004;
const BONES = [[0,5],[5,6],[6,7],[7,8],[0,9],[9,10],[10,11],[11,12],[0,13],[13,14],[14,15],[15,16],
    [0,17],[17,18],[18,19],[19,20],[5,9],[9,13],[13,17]];
const AXES = [['left', 'right'], ['down', 'up'], ['far', 'near']];

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const isHand = h => Array.isArray(h) && h.length === 21 &&
    h.every(p => Array.isArray(p) && p.length >= 2 && p.every(Number.isFinite));

// What each CAPTCHA sends per tracked point, and how to read it:
//   finger [wx,wy,wz]   space [x,y]   mix [x,y,wx,wy,wz]   (w = 3D joint position)
const POINT_SIZE = { finger: 3, space: 2, mix: 5 };
const validHand = (mode, h) => isHand(h) && h.every(p => p.length >= POINT_SIZE[mode]);
const jointsOf = (mode, hand) => F.jointAngles(mode === 'mix' ? hand.map(p => p.slice(2)) : hand);

// poses: {open:[hand..], fist:[hand..]} and/or {left:[..], right:[..], ...}
// Returns {reader} where reader.value(hand) is D numbers in roughly [0,1], or {error}.
function calibrate(mode, dims, poses) {
    const pick = (name, feature) => {
        const hands = Array.isArray(poses?.[name]) ? poses[name].slice(0, 60).filter(h => validHand(mode, h)) : [];
        if (hands.length < 3) return null;
        const rows = hands.map(feature);
        return rows[0].map((_, i) => F.median(rows.map(r => r[i])));
    };
    let fingers = null;
    if (mode !== 'space') {
        const angles = hand => jointsOf(mode, hand);
        const open = pick('open', angles), fist = pick('fist', angles);
        if (!open || !fist) return { error: 'calibration_missing' };
        const range = open.map((v, i) => v - fist[i]);
        if (F.mean(range) < MIN_FINGER_RANGE) return { error: 'calibration_too_small' };
        const used = range.map((r, i) => r >= 10 ? i : -1).filter(i => i >= 0);
        const total = used.reduce((s, i) => s + range[i], 0);
        const joints = hand => { const a = angles(hand); return used.map(i => (a[i] - fist[i]) / range[i]); };
        const weight = used.map(i => range[i] / total);
        fingers = { joints, weight, meanRange: total / used.length,
            opening: hand => joints(hand).reduce((s, v, i) => s + v * weight[i], 0) };
        if (mode === 'finger') return { reader: { ...fingers, value: hand => [clamp(fingers.opening(hand), 0, 1)] } };
    }
    const lo = [], hi = [], axes = mode === 'mix' ? 1 : dims;
    for (let d = 0; d < axes; d++) {
        const a = pick(AXES[d][0], F.handPosition), b = pick(AXES[d][1], F.handPosition);
        if (!a || !b) return { error: 'calibration_missing' };
        if (b[d] - a[d] < MIN_REACH[d]) return { error: b[d] < a[d] - MIN_REACH[d] ? 'calibration_reversed' : 'calibration_too_small' };
        lo.push(a[d]); hi.push(b[d]);
    }
    // Reaching past the edge is not an error: nobody can hear where the edge is.
    const place = hand => F.handPosition(hand).slice(0, axes).map((v, d) => clamp((v - lo[d]) / (hi[d] - lo[d]), 0, 1));
    return { reader: mode === 'mix' ? { ...fingers, value: hand => [...place(hand), fingers.opening(hand)] } : { value: place } };
}

const distance = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / a.length);

function boneSignals(mode, hands) {
    const rows = hands.map(hand => {
        const p = mode === 'mix' ? hand.map(q => q.slice(2)) : hand;
        const lengths = BONES.map(([a, b]) => Math.hypot(...p[a].map((v, i) => v - p[b][i]))), size = F.mean(lengths) || 1;
        return lengths.map(v => v / size);
    });
    const each = BONES.map((_, k) => {
        const m = F.mean(rows.map(r => r[k])), off = rows.map(r => r[k] - m), power = F.mean(off.map(v => v * v)) || 1e-12;
        return { variation: Math.sqrt(power) / (m || 1), smoothness: F.mean(off.slice(1).map((v, i) => v * off[i])) / power };
    });
    return { boneVariation: F.median(each.map(e => e.variation)), boneSmoothness: F.median(each.map(e => e.smoothness)) };
}

// frames: [{t, hand|null, part}]; commits[k] = last instant accepted for part k.
function score(mode, motion, reader, frames) {
    const seen = frames.filter(f => f.hand).map(f => ({ ...f, u: reader.value(f.hand) }));
    const inGap = t => motion.gaps.findIndex(([a, b]) => t >= a && t < b);
    const fail = reason => ({ passed: false, reason });
    if (seen.length < MIN_FPS * motion.duration || seen.length < .6 * frames.length) return fail('hand_not_tracked');

    const { dims } = motion;
    let best = null;
    for (let lag = 0; lag <= MAX_LAG[mode] + 1e-9; lag += LAG_STEP) {
        const pairs = [];
        for (const f of seen) {
            const t = f.t - lag;
            if (t >= SETTLE[mode] && t <= motion.duration && inGap(t) < 0) pairs.push([f.u, motion.at(t)]);
        }
        if (pairs.length < 15) continue;
        const fit = [];
        for (let d = 0; d < dims; d++) {
            const mu = F.mean(pairs.map(p => p[0][d])), mt = F.mean(pairs.map(p => p[1][d]));
            let uu = 1e-9, ut = 0;
            for (const [u, t] of pairs) { uu += (u[d] - mu) ** 2; ut += (u[d] - mu) * (t[d] - mt); }
            const g = clamp(ut / uu, ...GAIN);
            fit.push([g, clamp(mt - g * mu, -OFFSET, OFFSET)]);
        }
        const err = F.mean(pairs.map(([u, t]) => distance(u.map((v, d) => fit[d][0] * v + fit[d][1]), t)));
        if (!best || err < best.err) best = { lag, fit, err };
    }
    if (!best) return fail('hand_not_tracked');

    // One well-followed axis must not hide an ignored one.
    const heard = mode === 'finger' ? best.err : Math.max(...best.fit.map(([g, b], d) => F.mean(seen
        .filter(f => f.t >= best.lag && f.t - best.lag <= motion.duration && inGap(f.t - best.lag) < 0)
        .map(f => Math.abs(g * f.u[d] + b - motion.at(f.t - best.lag)[d])))));
    // An axis held still can keep a small average error when its target rests a
    // lot, so also ask how much of the audible movement was made on each axis.
    const heardMovement = best.fit.map(([g], d) => {
        const pairs = seen.map(f => [g * f.u[d], f.t - best.lag])
            .filter(([, t]) => t >= SETTLE[mode] && t <= motion.duration && inGap(t) < 0).map(([u, t]) => [u, motion.at(t)[d]]);
        const mu = F.mean(pairs.map(p => p[0])), mt = F.mean(pairs.map(p => p[1]));
        const asked = pairs.reduce((s, [, t]) => s + (t - mt) ** 2, 0);
        // The sound may never use this axis at all (3D uses two of the three).
        return asked / pairs.length < .005 ? 1 : pairs.reduce((s, [u, t]) => s + (u - mu) * (t - mt), 0) / asked;
    });
    const errors = motion.gaps.map(() => []);
    const moves = motion.gaps.map(() => []);
    for (const f of seen) {
        const t = f.t - best.lag, k = inGap(t);
        // Only frames committed before the sound came back count (part === k).
        if (k < 0 || f.part !== k) continue;
        const target = motion.at(t);
        const apply = (v, d) => best.fit[d][0] * v + best.fit[d][1];
        // Fingers are judged joint by joint; position is judged as a point.
        // Being ahead of the hidden finger movement is half an error: people
        // hear which way it goes better than how fast.
        const way = mode === 'finger' ? Math.sign(motion.at(motion.gaps[k][1])[0] - motion.at(motion.gaps[k][0])[0]) : 0;
        const miss = v => (Math.sign(v) === way ? .5 : 1) * Math.abs(v);
        const jointError = d => reader.joints(f.hand).reduce((s, v, i) => s + reader.weight[i] * miss(apply(clamp(v, 0, 1), d) - target[d]), 0);
        errors[k].push(mode === 'finger' ? [jointError(0)]
            : mode === 'mix' ? [Math.abs(apply(f.u[0], 0) - target[0]), jointError(1)]
            : [distance(f.u.map(apply), target)]);
        moves[k].push([f.u.map(apply), target]);
    }
    if (errors.some(e => e.length < 3)) return { ...fail('gap_not_tracked'), heardError: heard, lagMs: Math.round(best.lag * 1000), fit: best.fit };
    const gapErrors = errors[0][0].map((_, i) => F.mean(errors.map(e => F.mean(e.map(v => v[i])))));
    const gapError = Math.max(...gapErrors);

    // How much of the hidden movement was actually made: 1 = all of it, 0 = froze.
    // mix looks at each movement on its own; the others at the movement as a whole.
    // A finger movement that already reached its end during the gap is complete.
    const finished = mode === 'finger' ? moves.map((m, k) => {
        const up = motion.at(motion.gaps[k][1])[0] > motion.at(motion.gaps[k][0])[0], end = F.median(m.slice(-3).map(p => p[0][0]));
        return up ? end > .85 : end < .15;
    }) : [];
    const tts = Array(dims).fill(1e-9), uts = Array(dims).fill(0);
    for (const [k, m] of moves.entries()) for (let d = 0; d < dims; d++) {
        const mu = F.mean(m.map(p => p[0][d])), mt = F.mean(m.map(p => p[1][d]));
        for (const [u, t] of m) { tts[d] += (t[d] - mt) ** 2; uts[d] += finished[k] ? (t[d] - mt) ** 2 : (u[d] - mu) * (t[d] - mt); }
    }
    const sum = v => v.reduce((a, b) => a + b, 0), slopes = uts.map((v, d) => v / tts[d]);
    const slope = mode === 'mix' ? Math.min(...slopes) : sum(uts) / sum(tts), limit = LIMITS[mode];
    const failed = heard > limit.heard || Math.min(...heardMovement) < MIN_HEARD_MOVEMENT ? 'did_not_follow' : slope < limit.slope ? 'stopped_in_gap'
        : gapError > limit.gap ? 'gap_too_far' : null;
    const signals = boneSignals(mode, seen.map(f => f.hand));
    const suspect = [heard < MIN_HEARD_ERROR && 'too_precise', signals.boneSmoothness < MIN_BONE_SMOOTHNESS && 'jittery_bones',
        signals.boneVariation < MIN_BONE_VARIATION && 'rigid_bones'].filter(Boolean);
    // The reason that goes out does not say which sign it was.
    const reason = failed || (suspect.length ? 'not_confirmed' : null);
    const part = (e, max) => clamp(1 - e / (2 * max), 0, 1);
    return {
        passed: !reason, ...(reason && { reason }), signals: { ...signals, suspect },
        score: .4 * part(heard, limit.heard) + .6 * part(gapError, limit.gap),
        heardError: heard, heardMovement, fit: best.fit, gapError, gapMovement: slope, lagMs: Math.round(best.lag * 1000),
        ...(mode !== 'space' && { gapJointErrorDeg: gapErrors.at(-1) * reader.meanRange }),
        ...(mode === 'mix' && { gapErrorByAxis: gapErrors, gapMovementByAxis: slopes }),
    };
}

// Everything the verdict was based on, frame by frame, for the result file.
function report(mode, motion, reader, frames, result) {
    const r = v => Math.round(v * 1e4) / 1e4, rs = v => v.map(r);
    const lag = (result.lagMs ?? 0) / 1000, step = .02;
    return {
        axes: mode === 'finger' ? ['opening'] : mode === 'mix' ? ['x', 'opening'] : ['x', 'y', 'nearness'].slice(0, motion.dims),
        limits: LIMITS[mode], durationSec: r(motion.duration), gapsSec: motion.gaps.map(rs),
        targetStepSec: step,
        target: Array.from({ length: Math.floor(motion.duration / step) + 1 }, (_, i) => rs(motion.at(i * step))),
        frames: frames.map(f => {
            const heardAt = f.t - lag, gap = motion.gaps.findIndex(([a, b]) => heardAt >= a && heardAt < b);
            const section = heardAt < 0 ? 'before' : heardAt > motion.duration ? 'after' : gap >= 0 ? 'gap' : 'sound';
            const target = motion.at(heardAt), value = f.hand && reader.value(f.hand);
            const fitted = value && result.fit ? value.map((v, d) => result.fit[d][0] * v + result.fit[d][1]) : null;
            return { t: f.t, part: f.part, section, target: rs(target), value: value && rs(value),
                fitted: fitted && rs(fitted),
                scored: Boolean(f.hand) && (section === 'sound' || (section === 'gap' && f.part === gap)),
                ...(mode !== 'space' && f.hand && { jointAnglesDeg: jointsOf(mode, f.hand).map(v => Math.round(v * 10) / 10) }) };
        }),
    };
}

module.exports = { boneSignals, calibrate, score, report, validHand, LIMITS };
