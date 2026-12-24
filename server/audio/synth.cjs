// Turns a trajectory into sound. Runs on the server so that the client only
// ever gets samples, and never gets samples for a stretch that was cut out.
//
//   finger: one channel. Hand opening -> pitch AND loudness (redundant, so
//           either cue alone is enough).
//   space:  two channels for earphones. x -> binaural direction, y -> pitch,
//           nearness -> loudness.
//   mix:    two channels. x -> binaural direction, hand opening -> pitch and
//           loudness. No height: pitch is already taken by the opening.
//
// Height uses pitch because up/down hearing depends on the listener's own ear
// shape and is unreliable with generic filters. Left/right does not have that
// problem: it comes from the time and level difference between the ears, which
// a spherical head model reproduces (Woodworth ITD; Brown & Duda 1998 shadow).
'use strict';

const RATE = 24000;
const FADE = 0.03;
const HEAD_RADIUS = 0.0875, SOUND_SPEED = 343;
const MAX_AZIMUTH = 80 * Math.PI / 180;
const BLOCK = 24; // control rate: 1 ms
const HARMONICS = [1, .5, .33, .25, .2, .16];
const HARMONIC_SUM = HARMONICS.reduce((a, b) => a + b, 0);

const db = value => 10 ** (value / 20);
const pitch = v => 196 * 2 ** (2 * v);

function controls(mode, point) {
    if (mode === 'finger') return { freq: pitch(point[0]), gain: db(-16 + 16 * point[0]), azimuth: 0 };
    if (mode === 'mix') return { ...controls('finger', [point[1]]), azimuth: (point[0] * 2 - 1) * MAX_AZIMUTH };
    return {
        freq: pitch(point[1]),
        gain: point.length > 2 ? db(-16 + 16 * point[2]) : db(-4),
        azimuth: (point[0] * 2 - 1) * MAX_AZIMUTH,
    };
}

// Interaural delay in seconds, positive when the source is on the right.
const itd = azimuth => HEAD_RADIUS / SOUND_SPEED * (azimuth + Math.sin(azimuth));
// High-frequency gain at an ear, by angle between the ear and the source.
// Extra level difference on top of the head model, which on its own leaves the
// low harmonics equally loud in both ears and makes positions hard to tell apart.
const FAR_EAR_DB = -10;
const shadow = incidence => 1.05 + .95 * Math.cos(incidence * 180 / 150);

// noiseUntil (finger only): fill the gap after this part with noise up to then.
function render(mode, valueAt, from, to, { noiseUntil = 0, quiet = false } = {}) {
    const n = Math.round((to - from) * RATE);
    const mono = new Float32Array(n), azimuth = new Float32Array(n);
    let phase = 0, noise = 0;
    let next = controls(mode, valueAt(from));
    for (let start = 0; start < n; start += BLOCK) {
        const now = next;
        next = controls(mode, valueAt(from + (start + BLOCK) / RATE));
        for (let i = 0; i < BLOCK && start + i < n; i++) {
            const u = i / BLOCK, mix = key => now[key] + (next[key] - now[key]) * u;
            phase += 2 * Math.PI * mix('freq') / RATE;
            let s = 0;
            for (let h = 0; h < HARMONICS.length; h++) s += HARMONICS[h] * Math.sin(phase * (h + 1));
            s /= HARMONIC_SUM;
            if (mode !== 'finger') { // a little breath noise makes direction easier to hear
                noise += .5 * ((Math.random() * 2 - 1) - noise);
                s = .85 * s + .15 * noise;
            }
            const t = (start + i) / RATE, left = (n - start - i) / RATE;
            mono[start + i] = .8 * s * mix('gain') * Math.min(1, t / FADE, left / FADE);
            azimuth[start + i] = mix('azimuth');
        }
    }
    if (mode === 'finger') {
        if (quiet) mono.forEach((v, i) => { mono[i] = v * TONE_UNDER_NOISE; });
        return wav([noiseUntil ? coverWithNoise(mono, noiseUntil - to) : mono]);
    }

    const lowpass = 1 - Math.exp(-2 * SOUND_SPEED / HEAD_RADIUS / RATE);
    const ear = side => { // side: +1 right, -1 left
        const out = new Float32Array(n);
        let low = 0;
        for (let i = 0; i < n; i++) {
            const at = i - RATE * (.0004 - side * itd(azimuth[i]) / 2);
            const k = Math.floor(at), f = at - k;
            const x = (mono[k] || 0) * (1 - f) + (mono[k + 1] || 0) * f;
            low += lowpass * (x - low);
            const a = shadow(Math.PI / 2 - side * azimuth[i]);
            const away = Math.max(0, -side * azimuth[i] / MAX_AZIMUTH);
            out[i] = .5 * db(FAR_EAR_DB * away) * (a * x + (1 - a) * low);
        }
        return out;
    };
    return wav([ear(-1), ear(1)]);
}

// A tone seems to carry on behind a noise only if the noise could really have
// hidden it and leaves no hole at the edges. So the noise is pink (equal power
// per octave, like hearing) with less at the bottom, where the tone is softer,
// and nothing wasted above its harmonics; the tone is turned down to sit below it, and the
// noise overlaps the end of this tone and the start of the next.
const NOISE_RMS = .28, TONE_UNDER_NOISE = db(-16), OVERLAP = .05;
function coverWithNoise(mono, gap) {
    const start = mono.length - Math.round(OVERLAP * RATE), n = Math.round((gap + 2 * OVERLAP) * RATE);
    const noise = pinkNoise(n), ramp = .01 * RATE;
    const out = new Float32Array(start + n);
    mono.forEach((v, i) => { out[i] = v; });
    noise.forEach((v, i) => { out[start + i] += v * Math.min(1, i / ramp, (n - i) / ramp); });
    return out;
}
function pinkNoise(n) {
    const out = new Float32Array(n), b = [0, 0, 0];
    let slow = 0, smooth = 0, power = 0;
    const highpass = 1 - Math.exp(-2 * Math.PI * 400 / RATE), lowpass = 1 - Math.exp(-2 * Math.PI * 5000 / RATE);
    for (let i = 0; i < n; i++) {
        const w = Math.random() * 2 - 1; // Kellet's pink filter, then 400-5000 Hz
        b[0] = .99765 * b[0] + w * .0990460; b[1] = .96300 * b[1] + w * .2965164; b[2] = .57000 * b[2] + w * 1.0526913;
        const pink = b[0] + b[1] + b[2] + w * .1848;
        slow += highpass * (pink - slow);
        smooth += lowpass * (pink - slow - smooth);
        out[i] = smooth; power += out[i] ** 2;
    }
    const scale = NOISE_RMS / Math.sqrt(power / n);
    return out.map(v => v * scale);
}

function wav(channels) {
    const n = channels[0].length, c = channels.length, bytes = n * c * 2;
    const out = Buffer.alloc(44 + bytes);
    out.write('RIFF', 0); out.writeUInt32LE(36 + bytes, 4); out.write('WAVEfmt ', 8);
    out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(c, 22);
    out.writeUInt32LE(RATE, 24); out.writeUInt32LE(RATE * c * 2, 28);
    out.writeUInt16LE(c * 2, 32); out.writeUInt16LE(16, 34);
    out.write('data', 36); out.writeUInt32LE(bytes, 40);
    for (let i = 0; i < n; i++) for (let ch = 0; ch < c; ch++)
        out.writeInt16LE(Math.round(32767 * Math.max(-1, Math.min(1, channels[ch][i]))), 44 + 2 * (i * c + ch));
    return out;
}

// Held sounds used to teach the mapping and to calibrate. Not secret.
const CUES = {
    open: ['finger', [1]], fist: ['finger', [0]],
    left: ['space', [0, .5, .7]], right: ['space', [1, .5, .7]],
    down: ['space', [.5, 0, .7]], up: ['space', [.5, 1, .7]],
    far: ['space', [.5, .5, 0]], near: ['space', [.5, .5, 1]],
    mix_left: ['mix', [0, 1]], mix_right: ['mix', [1, 1]],
    mix_open: ['mix', [.5, 1]], mix_fist: ['mix', [.5, 0]],
};
const cache = new Map();
function cue(name) {
    if (!Object.hasOwn(CUES, name)) return null;
    if (!cache.has(name)) cache.set(name, render(CUES[name][0], () => CUES[name][1], 0, 1.4));
    return cache.get(name);
}

module.exports = { RATE, TONE_UNDER_NOISE, render, cue };
