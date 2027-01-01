// Active liveness in the MOTION channel -- a timed "freeze" challenge.
//
// Gap this fills (docs/agentic_attack_test §5.1/§7, liveness_2027-01-01.md):
//   The existing stack proves the submitted motion *follows the clip*
//   (motion_gate), *looks like a real hand* (hand_check), *comes through a
//   non-virtual camera used with the page* (camera_check), and *is not a
//   byte-identical replay* (fingerprint). All of that is satisfiable by an
//   attacker who obtains the correct motion off-band (e.g. studies the public
//   clip) and synthesises a FRESH, natural-looking, clip-following stream
//   through a fabricated camera payload. Nothing currently forces the motion
//   stream to react, live, to an unpredictable server command.
//
// This module adds exactly that, WITHOUT duplicating camera_check's light
// challenge (which lives in the colour/reflection channel and measures the
// camera, not a commanded action):
//   At /api/challenge the server picks, per session, a secret (segment,
//   within-segment time window) and tells the page to flash "지금 멈추세요"
//   there. A live person briefly holds still, so the hand's motion dips to
//   near zero in that window. A stream built only from the clip has no dip at
//   the server's random spot, because the command is not in the clip.
//
// The check is GEOMETRIC and SELF-CALIBRATING: the freeze-window motion is
// compared to the same session's own median motion, so it needs no human-vs-
// attacker corpus (unlike vitals.cjs's rPPG/texture/timing, which stay
// advisory for want of that corpus). Defaults to advisory; LIVENESS_FREEZE=
// enforce turns it into a gate once the page renders the prompt and a little
// webcam data has confirmed the false-reject rate.
'use strict';

const FREEZE_DUR_MS = 420;       // how long the page asks the hand to hold still
const FREEZE_FRAC = 0.40;        // freeze-window motion must fall below this share of the session median
const MIN_WINDOW_FRAMES = 4;     // need at least this many frames inside the window to judge
const MIN_BASE_MOTION = 1e-4;    // below this the whole stream is static -> hand_check/motion_gate own it

// Deterministic-per-session nonce. `rng` is a function returning [0,1); pass a
// seeded one for tests, Math.random (or crypto) in production.
const MIN_SEGMENT_MS = FREEZE_DUR_MS + 300;   // a stage must be long enough to host the freeze
function issue(nStages, stageDurationsMs, rng) {
    rng = rng || Math.random;
    // Candidate stages: not the first/last (entering/leaving poses are naturally
    // slow), and -- when durations are known -- long enough to host the window.
    let cand = [];
    for (let j = 0; j < nStages; j++) {
        if (nStages >= 3 && (j === 0 || j === nStages - 1)) continue;
        if (Array.isArray(stageDurationsMs) && (stageDurationsMs[j] || 0) < MIN_SEGMENT_MS) continue;
        cand.push(j);
    }
    // Fallbacks: if duration filtering left nothing, take the longest stage; if
    // there are no durations at all, keep the old middle-stage choice.
    if (!cand.length && Array.isArray(stageDurationsMs)) {
        let best = 0; for (let j = 1; j < nStages; j++) if ((stageDurationsMs[j]||0) > (stageDurationsMs[best]||0)) best = j;
        cand = [best];
    }
    if (!cand.length) { const lo = nStages >= 3 ? 1 : 0, hi = nStages >= 3 ? nStages - 1 : nStages;
        for (let j = lo; j < hi; j++) cand.push(j); if (!cand.length) cand = [0]; }
    const segIdx = cand[Math.floor(rng() * cand.length)];
    // A FRACTION of the chosen stage; the window's ms are resolved at evaluate
    // time from that stage's real frame timestamps, so it needs no duration
    // estimate and the page renders the prompt at the same fraction of playback.
    const startFrac = 0.30 + rng() * 0.30;          // [0.30, 0.60]
    return { segIdx, startFrac, freezeDurMs: FREEZE_DUR_MS };
}

// Per-frame motion: mean landmark displacement from the previous frame,
// normalised by palm size (wrist->middle-MCP), so it is invariant to how far
// the hand is from the camera. Global translation is kept on purpose: a real
// freeze stops the whole hand, an articulating clip-stream does not.
function palmSize(lm) {
    const dx = lm[9][0] - lm[0][0], dy = lm[9][1] - lm[0][1];
    return Math.hypot(dx, dy) || 1e-6;
}
function frameMotions(frames) {
    const f = frames.filter(x => x && x.lm);
    const out = [];
    for (let i = 1; i < f.length; i++) {
        const a = f[i].lm, b = f[i - 1].lm, sz = (palmSize(a) + palmSize(b)) / 2;
        let s = 0, n = 0;
        for (let k = 0; k < a.length; k++) { s += Math.hypot(a[k][0] - b[k][0], a[k][1] - b[k][1]); n++; }
        out.push({ t: f[i].t, m: (s / n) / sz });
    }
    return out;
}
function median(a) {
    if (!a.length) return 0;
    const s = a.slice().sort((x, y) => x - y);
    return s[s.length >> 1];
}

// segments: the per-stage trajectories (session.segments). nonce: from issue().
// Returns { ok, ratio, freezeMotion, baseMotion, windowFrames }.
function evaluate(segments, nonce) {
    const fail = extra => ({ ok: false, ratio: null, freezeMotion: null, baseMotion: null, windowFrames: 0, ...extra });
    if (!nonce || !Array.isArray(segments)) return fail({ why: 'no_nonce' });
    const seg = segments[nonce.segIdx];
    if (!seg || !Array.isArray(seg.frames) || seg.frames.length < 6) return fail({ why: 'segment_missing' });

    const mot = frameMotions(seg.frames);
    if (mot.length < 6) return fail({ why: 'too_few_frames' });

    const t0 = mot[0].t, tEnd = mot[mot.length - 1].t, span = tEnd - t0;
    if (span <= nonce.freezeDurMs + 100) return fail({ why: 'segment_too_short' });
    const rel = mot.map(x => ({ m: x.m, t: x.t - t0 }));
    const a = Math.round(nonce.startFrac * span), b = a + nonce.freezeDurMs;
    const inWin = rel.filter(x => x.t >= a && x.t <= b).map(x => x.m);
    const outWin = rel.filter(x => x.t < a - 60 || x.t > b + 60).map(x => x.m);
    if (inWin.length < MIN_WINDOW_FRAMES || outWin.length < 4) return fail({ why: 'window_unsampled', windowFrames: inWin.length });

    const baseMotion = median(outWin);
    const freezeMotion = median(inWin);
    if (baseMotion < MIN_BASE_MOTION) return fail({ why: 'stream_static', baseMotion, freezeMotion });

    const ratio = freezeMotion / baseMotion;
    return {
        ok: ratio <= FREEZE_FRAC,                 // a genuine dip where the server asked for one
        ratio, freezeMotion, baseMotion,
        windowFrames: inWin.length, why: ratio <= FREEZE_FRAC ? null : 'no_freeze',
    };
}

module.exports = { issue, evaluate, FREEZE_DUR_MS, FREEZE_FRAC };
