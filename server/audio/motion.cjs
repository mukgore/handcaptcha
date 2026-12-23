// Random target motion for one attempt: D values in [0,1] over time.
//   finger: [opening]            0 = fist, 1 = open hand
//   space:  [x, y] or [x, y, nearness]   (createSpaceMotion)
//   mix:    [x, opening]
//
// Each silent gap lies inside one long, constant-speed stroke, with at least
// 0.75 s of that stroke audible first. That is what makes the hidden part
// something a person can work out (carry on as you were) and not a guess.
'use strict';

const GAP = 1.7;
const LEAD = [.8, 1.05];  // audible part of the stroke before the gap
const SPACE_GAP = 1.8;
const TAIL = .4;          // stroke left after the gap
const SMOOTH = .24;       // corners are rounded over this window (seconds)

// together: at least one gap hides a stroke that moves two axes at once.
function createMotion(dims, random = Math.random, { together = false } = {}) {
    const between = (a, b) => a + (b - a) * random();
    const low = () => between(0, .08), high = () => between(.92, 1);
    const flip = v => v > .5 ? low() : high();
    const middle = () => between(.42, .58);
    const corner = () => Array.from({ length: dims }, () => random() < .5 ? low() : high());

    const knots = [], gaps = [], bothIn = together ? Math.floor(2 * random()) : -1;
    const add = (duration, point) => knots.push({ t: (knots.at(-1)?.t ?? 0) + duration, p: point });
    const stroke = () => {
        const from = knots.at(-1), lead = between(...LEAD);
        // Move one axis, or two at once; never three, which is too hard to follow.
        const axes = [...Array(dims).keys()].sort(() => random() - .5).slice(0, dims > 1 && (gaps.length === bothIn || random() < .5) ? 2 : 1);
        gaps.push([from.t + lead, from.t + lead + GAP]);
        add(lead + GAP + TAIL, from.p.map((v, i) => axes.includes(i) ? flip(v) : v));
    };

    // One to three audible moves in random directions, ending at the edge of the
    // range. Without the variable count and pauses, attempts look so alike that
    // replaying the answer to an earlier one often passes.
    const wander = () => {
        for (let left = Math.floor(3 * random()); left > 0; left--) {
            const from = knots.at(-1).p;
            const to = from.map(v => v > .3 && v < .7 ? (random() < .5 ? low() : high()) : random() < .5 ? middle() : flip(v));
            add(.5 + .8 * Math.max(...to.map((v, d) => Math.abs(v - from[d]))) + between(0, .3), to);
        }
        const from = knots.at(-1).p, to = corner();
        add(.5 + .8 * Math.max(...to.map((v, d) => Math.abs(v - from[d]))) + between(0, .5), to);
    };

    add(0, Array(dims).fill(.5));
    add(.7, Array(dims).fill(.5));
    wander();
    stroke();
    wander();
    stroke();
    add(.7, knots.at(-1).p);

    return tabulate(knots, gaps, dims);
}

// Straight lines between knots, corners rounded, looked up from a table.
function tabulate(knots, gaps, dims) {
    const linear = t => {
        if (t <= 0) return knots[0].p;
        const i = knots.findIndex(k => k.t > t);
        if (i < 0) return knots.at(-1).p;
        const a = knots[i - 1], b = knots[i], u = (t - a.t) / (b.t - a.t);
        return a.p.map((v, d) => v + (b.p[d] - v) * u);
    };
    const N = 8;
    const smooth = t => {
        const sum = Array(dims).fill(0);
        for (let i = 0; i < N; i++) linear(t + SMOOTH * ((i + .5) / N - .5)).forEach((v, d) => { sum[d] += v / N; });
        return sum;
    };
    // Synthesis and scoring look this up tens of thousands of times: tabulate.
    const duration = knots.at(-1).t, STEP = .01;
    const table = Array.from({ length: Math.ceil(duration / STEP) + 2 }, (_, i) => smooth(i * STEP));
    const at = t => {
        const x = Math.max(0, Math.min(table.length - 1.001, t / STEP)), i = Math.floor(x), u = x - i;
        return table[i].map((v, d) => v + (table[i + 1][d] - v) * u);
    };
    return { dims, gaps, duration, at };
}

// Hand-position motion. A first real session (2026-12-23) showed that people
// hear WHICH WAY a sound moves, not exactly where it is: a turn in the middle
// was followed all the way to the edge and noticed about a second late. So the
// sound moves along one axis at a time, slowly, always to an edge, and rests
// there before the next move.
function createSpaceMotion(dims, random = Math.random) {
    const between = (a, b) => a + (b - a) * random();
    const pick = list => list[Math.floor(list.length * random())];
    const edge = high => high ? between(.94, 1) : between(0, .06);
    const knots = [{ t: 0, p: Array(dims).fill(.5) }], gaps = [], used = [];
    const add = (duration, point) => knots.push({ t: knots.at(-1).t + duration, p: point });
    const rest = () => add(between(.6, .9), knots.at(-1).p);
    const move = (axis, duration) => {
        const p = [...knots.at(-1).p];
        p[axis] = edge(used.includes(axis) ? p[axis] < .5 : random() < .5);
        if (!used.includes(axis)) used.push(axis);
        add(duration, p);
    };
    const stroke = () => {
        const lead = between(1, 1.3), start = knots.at(-1).t + lead;
        gaps.push([start, start + SPACE_GAP]);
        move(pick(used), lead + SPACE_GAP + TAIL);
        rest();
    };
    rest();
    for (let i = 0; i < 2; i++) {
        const fresh = [...Array(dims).keys()].filter(d => !used.includes(d));
        move(pick(fresh), between(1.3, 1.6)); rest();
        if (random() < .5) { move(pick(used), between(2.1, 2.6)); rest(); }
        stroke();
    }
    return tabulate(knots, gaps, dims);
}

module.exports = { createMotion, createSpaceMotion };
