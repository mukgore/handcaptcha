// Standalone unit test for liveness.cjs -- no server needed.
// Builds synthetic per-stage trajectories and checks the freeze gate.
'use strict';
const assert = require('assert');
const L = require('./liveness.cjs');

// A 21-landmark hand that "articulates": fingers open/close over time + a little jitter.
function handAt(phase, jitter = 0.002) {
    const lm = [];
    lm[0] = [0.5, 0.9];                 // wrist
    lm[9] = [0.5, 0.6];                 // middle MCP (palm size ref, ~0.3)
    for (let k = 1; k < 21; k++) {
        if (k === 9) continue;
        const open = 0.12 + 0.10 * Math.sin(phase);          // finger extension drives motion
        const ang = (k / 21) * Math.PI;
        lm[k] = [0.5 + open * Math.cos(ang) + (Math.random()-0.5)*jitter,
                 0.6 - open * Math.sin(ang) + (Math.random()-0.5)*jitter];
    }
    return lm;
}
// Build one stage: N frames over `durMs`, articulating. If freezeWin=[a,b], hold
// the pose still in that time window (a live person obeying "freeze").
function stage(durMs, N, freezeWin) {
    const frames = [];
    let heldPhase = null;
    for (let i = 0; i < N; i++) {
        const t = durMs * i / (N - 1);
        let phase = 2 * Math.PI * (t / durMs) * 1.5;
        if (freezeWin && t >= freezeWin[0] && t <= freezeWin[1]) {
            if (heldPhase === null) heldPhase = phase;
            frames.push({ t, lm: handAt(heldPhase, 0.0005) });   // nearly still
        } else { heldPhase = null; frames.push({ t, lm: handAt(phase) }); }
    }
    return { frames };
}

const durs = [1400, 1600, 1500];
let i = 0; const rng = () => [0.5, 0.5, 0.5][(i++) % 3];
const nonce = L.issue(3, durs, rng);   // deterministic: segIdx, startFrac
console.log('nonce:', JSON.stringify(nonce));

const segDur = durs[nonce.segIdx];
const a = Math.round(nonce.startFrac * segDur), b = a + nonce.freezeDurMs;

// 1) LIVE: correct articulating stream that DOES freeze in the window of segIdx.
const live = durs.map((d, s) => stage(d, 46, s === nonce.segIdx ? [a, b] : null));
const rLive = L.evaluate(live, nonce);
console.log('live  :', JSON.stringify(rLive));
assert(rLive.ok, 'live stream with a real freeze should PASS');

// 2) REPLAY/precompute: same correct motion, but NO freeze (built from the clip).
const replay = durs.map(d => stage(d, 46, null));
const rReplay = L.evaluate(replay, nonce);
console.log('replay:', JSON.stringify(rReplay));
assert(!rReplay.ok && rReplay.why === 'no_freeze', 'clip-derived stream with no freeze should FAIL');

// 3) Freeze in the WRONG place (attacker guesses a different spot) -> still fails.
const wrong = durs.map((d, s) => stage(d, 46, s === nonce.segIdx ? [50, 50 + L.FREEZE_DUR_MS] : null));
const rWrong = L.evaluate(wrong, nonce);
console.log('wrong :', JSON.stringify(rWrong));
assert(!rWrong.ok, 'a freeze at the wrong time should FAIL');

// 4) Fully static stream -> owned by hand_check/motion_gate, liveness abstains.
const static_ = durs.map(d => { const f = stage(d, 46, null).frames.map(x => ({ t: x.t, lm: handAt(0.0) })); return { frames: f }; });
const rStatic = L.evaluate(static_, nonce);
console.log('static:', JSON.stringify(rStatic));
assert(!rStatic.ok, 'static stream is not a valid pass');

console.log('\nALL UNIT ASSERTIONS PASSED');
