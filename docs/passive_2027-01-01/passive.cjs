// Passive liveness hardening -- no user prompt, no added interaction time.
// Strengthens the passive stack (motion_gate + hand_check + fingerprint replay)
// with a MICRO-MOTION NATURALNESS FLOOR.
//
// Why: a genuine hand-landmark stream (MediaPipe on a real hand through a real
// webcam) always carries small involuntary high-frequency motion -- sensor
// noise + physiological tremor. A stream built by taking a few recovered poses
// and smoothly interpolating between them (the §3.4 matching-oracle's
// smoothstep output, or any keyframe-reconstruct attack) is far too smooth.
// Measured on the pool (docs/passive_2027-01-01.md): real landmarks median
// micro-amplitude ~0.0025 (p10 ~0.0017 of palm size); 3/5-keyframe smoothstep
// ~0.0002-0.0006 (p90 ~0.0012). A floor at 0.0013 separates them cleanly.
//
// Effect: it does NOT burden the user and needs no human-vs-attacker corpus
// (the threshold is an absolute, palm-normalised property of real tracking).
// It forces an attacker off the cheap "recover keyframes + interpolate" path
// and onto stealing a FULL real trajectory -- raising cost -- but it CANNOT
// tell a stolen real trajectory from a live one (that is the passive ceiling,
// see the report). Default gate; PASSIVE_MICRO=off to disable.
'use strict';

const MICRO_MIN = 0.0013;   // palm-normalised median high-frequency residual
const SMOOTH_HALF = 2;      // centered moving-average half-window (=> window 5)

function palmSize(lm) { return Math.hypot(lm[9][0] - lm[0][0], lm[9][1] - lm[0][1]) || 1e-6; }

// Median |landmark - local moving average| / palm size, pooled over a segment.
function microAmpSeg(frames) {
    const F = (frames || []).filter(f => f && f.lm).map(f => f.lm);
    if (F.length < 2 * SMOOTH_HALF + 4) return null;
    const vals = [];
    for (let i = SMOOTH_HALF; i < F.length - SMOOTH_HALF; i++) {
        const sz = palmSize(F[i]);
        for (let k = 0; k < F[i].length; k++) {
            let sx = 0, sy = 0, n = 0;
            for (let j = i - SMOOTH_HALF; j <= i + SMOOTH_HALF; j++) { sx += F[j][k][0]; sy += F[j][k][1]; n++; }
            vals.push(Math.hypot(F[i][k][0] - sx / n, F[i][k][1] - sy / n) / sz);
        }
    }
    if (!vals.length) return null;
    vals.sort((a, b) => a - b);
    return vals[vals.length >> 1];
}

// segments: session.segments. Returns { ok, microAmp, why }.
function evaluate(segments) {
    const amps = [];
    for (const seg of (segments || [])) { const a = microAmpSeg(seg && seg.frames); if (a != null) amps.push(a); }
    if (!amps.length) return { ok: false, microAmp: null, why: 'no_frames' };
    amps.sort((a, b) => a - b);
    const microAmp = amps[amps.length >> 1];            // median over segments
    return { ok: microAmp >= MICRO_MIN, microAmp, why: microAmp >= MICRO_MIN ? null : 'too_smooth' };
}

module.exports = { evaluate, microAmpSeg, MICRO_MIN };
