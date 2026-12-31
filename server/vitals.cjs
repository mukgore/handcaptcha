// Advisory-only signals exploring whether the incoming camera feed is a
// genuine live capture or an injected/virtual-camera synthetic one (e.g. an
// OBS-style virtual camera replaying a pre-rendered hand animation driven by
// landmark coordinates). None of this gates pass/fail -- same posture as
// scoring.segmentRampSignature: logged so a later attacker-vs-human corpus
// (collected via COLLECT_ONLY + attack-harness) can show whether any of it
// is actually separating, before anything here is promoted to a real check.
// See docs/security_remediation_2026-12-17.md's discussion with the user
// for the literature this follows (arXiv:2512.10653 on virtual-camera/
// video-injection detection; Pan et al.'s anti-spoofing survey, PMC8321190;
// rPPG-based deepfake/replay detection, e.g. Qi et al.'s DeepRhythm).
//
// `samples`: [{t, meanR, meanG, meanB, texture}], one per tracked camera
// frame, built client-side from a small fixed skin patch near the wrist
// landmark (index 0 -- a comparatively flat, reliably-visible point
// regardless of finger articulation). Sent once at /api/submit as
// `vitalSamples`, covering the whole session (not split by segment -- rPPG
// needs several continuous seconds, which a single stage rarely has).
'use strict';

// 1. Frame-timing jitter: a real camera's frame delivery has natural
// capture/encode/transport jitter; a looped or precomputed virtual-camera
// feed can (not always -- weak signal by itself, hence advisory) show
// suspiciously uniform inter-frame intervals.
function frameTimingJitter(samples) {
    if (!samples || samples.length < 5) return null;
    const dts = [];
    for (let i = 1; i < samples.length; i++) {
        const dt = samples[i].t - samples[i-1].t;
        if (dt > 0) dts.push(dt);
    }
    if (dts.length < 4) return null;
    const mean = dts.reduce((a,b) => a+b, 0) / dts.length;
    const variance = dts.reduce((a,b) => a+(b-mean)**2, 0) / dts.length;
    const std = Math.sqrt(variance);
    return { meanIntervalMs: mean, stdIntervalMs: std, coeffOfVariation: mean > 0 ? std/mean : null, n: dts.length };
}

// 2. Patch texture: real camera sensors show high-frequency pixel-to-pixel
// noise even over visually "flat" skin; a crude landmark-driven render
// (flat-filled skin tone, or a too-clean synthetic texture) may look
// unnaturally smooth, or alternatively show a texture signature that
// doesn't fluctuate the way a live feed's does frame to frame. No
// known-good/known-bad range established yet -- just logs the distribution.
function textureSummary(samples) {
    if (!samples || samples.length < 5) return null;
    const vals = samples.map(s => s.texture).filter(v => typeof v === 'number' && isFinite(v));
    if (vals.length < 5) return null;
    const mean = vals.reduce((a,b) => a+b, 0) / vals.length;
    const variance = vals.reduce((a,b) => a+(b-mean)**2, 0) / vals.length;
    return { meanTexture: mean, stdTexture: Math.sqrt(variance), n: vals.length };
}

// 3. rPPG: detrend the green-channel series (most sensitive to the
// hemoglobin absorption band in consumer RGB sensors) and look for a
// concentrated peak in the plausible resting/active heart-rate band
// (0.7-3Hz, 42-180bpm) via a brute-force DFT restricted to that band --
// sample counts here are small (tens to low hundreds), so this is plenty
// fast without an FFT library. A real pulse should show a sharper,
// better-isolated peak than compression noise or a flat/static render,
// which have no physiological reason to concentrate power there at all.
function rppgSignature(samples) {
    if (!samples || samples.length < 30) return null;
    const t0 = samples[0].t;
    const ts = samples.map(s => (s.t - t0) / 1000); // seconds
    const duration = ts[ts.length - 1];
    if (duration < 4) return null; // need a handful of seconds minimum

    const g = samples.map(s => s.meanG);
    const mean = g.reduce((a,b) => a+b, 0) / g.length;
    const detrended = g.map(v => v - mean);

    function power(freqHz) {
        let re = 0, im = 0;
        for (let i = 0; i < ts.length; i++) {
            const phase = 2 * Math.PI * freqHz * ts[i];
            re += detrended[i] * Math.cos(phase);
            im -= detrended[i] * Math.sin(phase);
        }
        return (re*re + im*im) / ts.length;
    }

    const BAND_LO = 0.5, BAND_HI = 4.0, PULSE_LO = 0.7, PULSE_HI = 3.0, STEP = 0.05;
    let totalPower = 0, pulsePower = 0, peakHz = null, peakPower = 0;
    for (let f = BAND_LO; f <= BAND_HI + 1e-9; f += STEP) {
        const p = power(f);
        totalPower += p;
        if (f >= PULSE_LO && f <= PULSE_HI) {
            pulsePower += p;
            if (p > peakPower) { peakPower = p; peakHz = f; }
        }
    }
    return {
        peakHz, peakBpm: peakHz !== null ? Math.round(peakHz * 60) : null,
        peakPowerRatio: totalPower > 0 ? peakPower / totalPower : null,
        pulseBandPowerRatio: totalPower > 0 ? pulsePower / totalPower : null,
        durationSec: duration, n: samples.length,
    };
}

const MAX_SAMPLES = 3000; // defensive cap -- readJson already caps the whole request body at 2MB

function computeVitalsAdvisory(rawSamples) {
    if (!Array.isArray(rawSamples) || rawSamples.length === 0) return null;
    const samples = rawSamples.slice(-MAX_SAMPLES).filter(s => s && typeof s.t === 'number');
    return {
        frameTiming: frameTimingJitter(samples),
        texture: textureSummary(samples),
        rppg: rppgSignature(samples),
    };
}

module.exports = { frameTimingJitter, textureSummary, rppgSignature, computeVitalsAdvisory };
