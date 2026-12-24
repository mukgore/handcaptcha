// Synthetic hands, people and bots for tests. A stand-in for real recordings,
// which do not exist yet: good for catching bugs and gross threshold errors,
// not evidence about real human pass rates.
'use strict';

function rng(seed) { // mulberry32
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const gaussian = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

// 21 points in metres. opening: 1 = straight fingers, 0 = fist.
// bendOf lets each joint close at its own pace, as real hands do.
function handShape(opening, { noise = 0, random = Math.random, bendOf = v => v } = {}) {
    const points = Array(21);
    points[0] = [0, 0, 0];
    [[1, -.03, .025], [2, -.045, .045], [3, -.055, .065], [4, -.06, .085]].forEach(([i, x, y]) => { points[i] = [x, y, 0]; });
    [[5, -.025], [9, 0], [13, .02], [17, .04]].forEach(([base, x], f) => {
        let p = [x, .09 - .004 * f, 0], bend = 0;
        points[base] = p;
        [[.042, 80], [.026, 95], [.02, 55]].forEach(([length, full], j) => {
            bend += (1 - bendOf(opening, f, j)) * full * Math.PI / 180;
            p = [p[0], p[1] + length * Math.cos(bend), p[2] + length * Math.sin(bend)];
            points[base + 1 + j] = p;
        });
    });
    return points.map(p => p.map(v => v + noise * gaussian(random)));
}
// Palm at a [0,1]^D position inside the camera view, in features.js user frame.
function handAt([x, y, z = .5], { noise = 0, random = Math.random, shape = handShape(1) } = {}) {
    const size = 1.6 * Math.exp(.6 * (z - .5));
    return shape.map(p => [.25 + .5 * x + size * p[0] + noise * gaussian(random),
        .1 + .4 * y + size * p[1] + noise * gaussian(random)]);
}

// Both at once: image position plus 3D joints, as the mix CAPTCHA sends them.
function handMix([x, opening], { noise = 0, random = Math.random, bendOf } = {}) {
    const shape = handShape(opening, { noise: noise / 2, random, bendOf });
    return handAt([x, .5], { noise, random, shape }).map((p, i) => [...p, ...shape[i]]);
}

function calibration(mode, dims, random = Math.random) {
    const many = make => Array.from({ length: 12 }, make);
    if (mode === 'finger') return Object.fromEntries([['open', .97], ['fist', .03]].map(([name, v]) =>
        [name, many(() => handShape(v, { noise: .001, random }))]));
    if (mode === 'mix') return Object.fromEntries(Object.entries({ left: [0, .97], right: [1, .97], open: [.5, .97], fist: [.5, .03] })
        .map(([name, p]) => [name, many(() => handMix(p, { noise: .003, random }))]));
    const out = {};
    [['left', 'right'], ['down', 'up'], ['far', 'near']].slice(0, dims).forEach((names, d) => names.forEach((name, side) => {
        const p = [.5, .5, .5]; p[d] = side;
        out[name] = many(() => handAt(p, { noise: .003, random }));
    }));
    return out;
}

// Follower: maps time -> intended position, given what it could have heard.
const clamp = v => Math.max(-.1, Math.min(1.1, v));
const inGap = (m, t) => m.gaps.find(([a, b]) => t >= a && t < b);
const followers = {
    // Lags, over/undershoots, drifts, and carries on through the gap at a
    // misjudged speed (or, if attentive = 0, not at all).
    person(m, random, { attentive = 1 } = {}) {
        const lag = .15 + .3 * random(), gain = .8 + .35 * random(), speeds = m.gaps.map(() => 1 + .3 * gaussian(random));
        const wobble = Array.from({ length: m.dims }, () => [6.28 * random(), .5 + random()]);
        return t => {
            const h = t - lag, gap = inGap(m, h);
            let p = m.at(h);
            if (gap) {
                const a = m.at(gap[0] - .3), b = m.at(gap[0]), dt = (h - gap[0]) * attentive * Math.max(0, speeds[m.gaps.indexOf(gap)]);
                p = b.map((v, d) => Math.max(0, Math.min(1, v + (v - a[d]) / .3 * dt)));
            }
            return p.map((v, d) => clamp(.5 + gain * (v - .5) + .06 * Math.sin(wobble[d][0] + 6.28 * wobble[d][1] * t)));
        };
    },
    // Modelled on the first real session: hears only which way each axis is
    // moving, reacts late, and heads for the edge at their own speed.
    direction(m, random, { attentive = 1 } = {}) {
        const lag = .45 + .4 * random(), speed = .35 + .35 * random(), step = .02, path = [];
        const p = m.at(0).map(v => v + .1 * gaussian(random)), heading = Array(m.dims).fill(0);
        for (let t = 0; t < m.duration + 2; t += step) {
            const h = t - lag, gap = inGap(m, h);
            if (!gap && h > .2) m.at(h).forEach((v, d) => { const s = (v - m.at(h - .2)[d]) / .2; if (Math.abs(s) > .15) heading[d] = Math.sign(s); });
            if (!gap || attentive) p.forEach((v, d) => { p[d] = Math.max(-.2, Math.min(1.2, v + heading[d] * speed * step)); });
            path.push([...p]);
        }
        return t => path[Math.min(path.length - 1, Math.round(t / step))].map(v => v + .02 * gaussian(random));
    },
    directionFreeze: (m, random) => followers.direction(m, random, { attentive: 0 }),
    freeze: (m, random) => followers.person(m, random, { attentive: 0 }), // follows sound, stops in silence
    // Follows one of the movements and ignores the rest.
    oneAxis(m, random) { const f = followers.person(m, random), keep = Math.floor(m.dims * random()); return t => f(t).map((v, d) => d === keep ? v : .5); },
    still: m => () => Array(m.dims).fill(.5),
    // Sweeps back and forth without listening.
    sweep(m, random) { const f = .15 + .3 * random(), p = Array.from({ length: m.dims }, () => 6.28 * random()); return t => p.map(q => .5 + .48 * Math.sin(q + 6.28 * f * t)); },
    // Another attempt's correct answer, replayed.
    replay(m, random) { const other = makeMotion(m.mode, m.dims, random); return t => other.at(t); },
    // The attack that passed 30 out of 30 on 2026-12-24: extrapolate plus a fixed
    // reaction lag. Recorded with { tracker: false }, a rigid hand with random jitter.
    reported(m) { const f = followers.extrapolate(m); return t => f(t - .15); },
    // The same attack, improved to copy human sloppiness. Nothing here stops it.
    mimic(m, random) { const f = followers.reported(m), w = Array.from({ length: m.dims }, () => [6.28 * random(), .5 + random()]);
        return t => f(t).map((v, d) => clamp(v + .07 * Math.sin(w[d][0] + 6.28 * w[d][1] * t))); },
    // Signal processing: reads the pitch perfectly, extends the last slope.
    extrapolate(m) { return t => { const g = inGap(m, t); if (!g) return m.at(t); const a = m.at(g[0] - .3), b = m.at(g[0] - .13); return b.map((v, d) => clamp(v + (v - a[d]) / .17 * (t - g[0] + .13))); }; },
};

const { createMotion, createSpaceMotion } = require('./motion.cjs');
const { commitTimes } = require('./routes.cjs');
function record(mode, m, follow, { fps = 24, random = Math.random, dropout = .03, tracker = true } = {}) {
    const commits = commitTimes(m), frames = [];
    const pace = Array.from({ length: 12 }, () => .75 + .6 * random());
    const bendOf = (v, f, j) => Math.max(0, Math.min(1, v)) ** pace[f * 3 + j];
    // A camera model's errors carry over from frame to frame, as in real recordings.
    const drift = Array.from({ length: 21 }, () => Array(5).fill(0)), keep = tracker ? Math.exp(-1 / fps / .25) : 0;
    const blur = (hand, sizes) => hand.map((p, i) => p.map((v, k) =>
        v + (drift[i][k] = keep * drift[i][k] + Math.sqrt(1 - keep ** 2) * sizes[k] * gaussian(random))));
    const big = .004, small = tracker ? .002 : .001;
    for (let t = .02; t < commits.at(-1); t += 1 / fps) {
        const p = follow(t);
        const hand = random() < dropout ? null
            : mode === 'finger' ? blur(handShape(p[0], { bendOf }), Array(3).fill(small))
            : mode === 'mix' ? blur(handMix(p, { bendOf }), [big, big, small, small, small]) : blur(handAt(p), [big, big]);
        frames.push({ t, hand, part: commits.findIndex(c => t <= c) });
    }
    return frames;
}

// The motion each CAPTCHA really uses.
function makeMotion(mode, dims, random) {
    const m = mode === 'space' ? createSpaceMotion(dims, random) : createMotion(dims, random, { together: mode === 'mix' });
    return { ...m, mode };
}

module.exports = { makeMotion, rng, handShape, handAt, handMix, calibration, followers, record };
