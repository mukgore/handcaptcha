// node --test server/audio/test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { render, RATE } = require('./synth.cjs');
const { calibrate, score } = require('./score.cjs');
const { commitTimes } = require('./routes.cjs');
const sim = require('./simulate.cjs');
const { server, audio, exportReport } = require('./serve.cjs');

const VARIANTS = [['finger', 1], ['space', 2], ['space', 3], ['mix', 2]];
const samples = (wav, channel = 0, channels = 1) =>
    Array.from({ length: (wav.length - 44) / 2 / channels }, (_, i) => wav.readInt16LE(44 + 2 * (i * channels + channel)));
const rms = x => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
// Lag (in samples) at which b best matches a.
function bestLag(a, b, max) {
    let best = [-Infinity, 0];
    for (let lag = -max; lag <= max; lag++) {
        let sum = 0;
        for (let i = 4000; i < 12000; i++) sum += a[i] * b[i + lag];
        if (sum > best[0]) best = [sum, lag];
    }
    return best[1];
}

test('every gap sits inside one steady stroke that is audible beforehand', () => {
    const random = sim.rng(1);
    for (let i = 0; i < 600; i++) {
        const [mode, dims] = VARIANTS[i % 4], m = sim.makeMotion(mode, dims, random);
        assert.equal(m.gaps.length, 2);
        assert.ok(m.duration < (mode === 'finger' ? 32 : 22));
        for (const [a, b] of m.gaps) {
            const speed = t => m.at(t + .1).map((v, d) => (v - m.at(t)[d]) / .1);
            const before = speed(a - .5);
            assert.ok(Math.hypot(...before) > .2, 'moving before the gap');
            for (let t = a; t < b; t += .1) speed(t).forEach((v, d) => assert.ok(Math.abs(v - before[d]) < .02));
        }
    }
});

test('opening the hand is higher and louder', () => {
    const [low, high] = [0, 1].map(v => samples(render('finger', () => [v], 0, .8)));
    const strongest = x => { // the fundamental is the loudest harmonic
        let best = [-1, 0];
        for (let f = 100; f <= 1000; f += 2) {
            let re = 0, im = 0;
            for (let i = 4000; i < 8000; i++) { re += x[i] * Math.cos(2 * Math.PI * f * i / RATE); im += x[i] * Math.sin(2 * Math.PI * f * i / RATE); }
            if (re * re + im * im > best[0]) best = [re * re + im * im, f];
        }
        return best[1];
    };
    assert.ok(Math.abs(strongest(low) - 196) <= 4);
    assert.ok(Math.abs(strongest(high) - 784) <= 4);
    assert.ok(rms(high) > 4 * rms(low));
});

test('a sound on the right reaches the right ear first and louder', () => {
    for (const [x, sign] of [[1, 1], [0, -1]]) {
        const wav = render('space', () => [x, .5], 0, .8);
        const left = samples(wav, 0, 2), right = samples(wav, 1, 2);
        const delay = -sign * bestLag(left, right, 30) / RATE * 1000;
        assert.ok(delay > .5 && delay < .8, `interaural delay ${delay} ms`);
        assert.ok(sign * (rms(right) - rms(left)) > 0);
    }
});

test('the noise is loud enough to hide every harmonic of the tone', () => {
    const { TONE_UNDER_NOISE } = require('./synth.cjs');
    // Power in the third-octave band around f, roughly one auditory filter.
    const band = (x, f) => { let sum = 0; const n = 12000, step = RATE / n;
        for (let g = Math.ceil(f / 1.122 / step) * step; g <= f * 1.122; g += step) {
            let re = 0, im = 0;
            for (let i = 0; i < n; i++) { const p = 2 * Math.PI * g * i / RATE; re += x[i] * Math.cos(p); im += x[i] * Math.sin(p); }
            sum += (re * re + im * im) / (n * n) * 2;
        }
        return sum; };
    for (const v of [0, .5, 1]) {
        const f = 196 * 2 ** (2 * v);
        const tone = samples(render('finger', () => [v], 0, 1, { quiet: true })).slice(3000, 15000);
        const all = samples(render('finger', () => [v], 0, 1, { quiet: true, noiseUntil: 2.7 }));
        assert.ok(Math.abs(all.length / RATE - 2.75) < .01, 'reaches past the end of the gap');
        const noise = all.slice(28000, 40000);
        const margins = [1, 2, 3, 4, 5, 6].map(h => 10 * Math.log10(band(noise, f * h) / band(tone, f * h)));
        console.log(`opening ${v}: noise above each harmonic of ${Math.round(f)} Hz by ${margins.map(m => m.toFixed(1))} dB`);
        assert.ok(Math.min(...margins) > 4);
        assert.ok(Math.max(...noise.map(Math.abs)) <= 32767);
        assert.ok(rms(all.slice(22900, 23500)) > .5 * rms(noise), 'no hole where the tone ends');
    }
    assert.ok(Math.abs(TONE_UNDER_NOISE - .158) < .001, 'finger.js cueGain matches');
});

test('calibration refuses a hand that never moves and swapped sides', () => {
    const still = sim.calibration('finger', 1).open;
    assert.equal(calibrate('finger', 1, { open: still, fist: still }).error, 'calibration_too_small');
    const c = sim.calibration('space', 2);
    assert.equal(calibrate('space', 2, { ...c, left: c.right, right: c.left }).error, 'calibration_reversed');
    assert.equal(calibrate('space', 2, {}).error, 'calibration_missing');
    assert.equal(calibrate('finger', 1, { open: 'x', fist: [[1]] }).error, 'calibration_missing');
});

// Simulated followers only. This guards the scoring code against regressions;
// it does not show how real people or real attackers would do.
for (const [mode, dims] of VARIANTS) test(`${mode} ${dims}D separates followers from non-followers`, () => {
    const random = sim.rng(11), n = 80;
    const rate = (who, options) => {
        let passed = 0;
        for (let i = 0; i < n; i++) {
            const m = sim.makeMotion(mode, dims, random), { reader } = calibrate(mode, dims, sim.calibration(mode, dims, random));
            passed += score(mode, m, reader, sim.record(mode, m, sim.followers[who](m, random), { random, ...options })).passed;
        }
        return passed / n;
    };
    assert.ok(rate('person') >= .85);
    assert.ok(rate('person', { fps: 10 }) >= .75, 'slow phone');
    if (mode === 'finger') assert.ok(rate('slow') >= .9, 'turns followed about a second late');
    if (mode !== 'mix') { // people hear direction, not exact position
        assert.ok(rate('direction') >= .85);
        assert.ok(rate('directionFreeze') <= .15);
    }
    assert.equal(rate('reported', { tracker: false }), 0, 'the attack of 2026-12-24');
    console.log(`${mode} ${dims}D: improved bot (mimic) still passes ${Math.round(100 * rate('mimic'))}%`);
    assert.equal(rate('still'), 0);
    if (dims > 1) assert.ok(rate('oneAxis') <= .1, 'follows only one of the movements');
    for (const bot of ['freeze', 'sweep', 'replay']) assert.ok(rate(bot) <= .15, bot);
});

test('real tracker recordings do not look like a model hand, the attack does', () => {
    const { boneSignals } = require('./score.cjs');
    // Statistics only; raw recordings of people are not in the repository.
    for (const seed of [1, 2, 3]) {
        const random = sim.rng(seed), m = sim.makeMotion('finger', 1, random);
        const smooth = options => boneSignals('finger', sim.record('finger', m, t => m.at(t), { random, dropout: 0, ...options }).map(f => f.hand)).boneSmoothness;
        assert.ok(smooth({}) > .5 && smooth({ fps: 6 }) > .3, 'simulated tracker is as smooth as the real ones');
        assert.ok(smooth({ tracker: false }) < .15);
    }
});

test('one address gets a limited number of challenges and passes', () => {
    const { createLimiter, clientKey } = require('./limit.cjs');
    let now = 1e9;
    const limiter = createLimiter({ challenges: 3, passes: 1, now: () => now });
    assert.deepEqual([1, 2, 3, 4].map(() => limiter.take('a', 'challenge')), [true, true, true, false]);
    assert.ok(limiter.take('b', 'challenge') && limiter.take('b', 'pass') && limiter.full('b', 'pass') && !limiter.take('b', 'pass'));
    now += 10 * 60 * 1000 + 1;
    assert.ok(limiter.take('a', 'challenge') && !limiter.full('b', 'pass'));
    const from = (ip, header) => clientKey({ headers: header ? { 'cf-connecting-ip': header } : {}, socket: { remoteAddress: ip } });
    assert.equal(from('::ffff:1.2.3.4', '9.9.9.9'), '1.2.3.4', 'a visitor cannot choose their address');
    process.env.TRUST_PROXY = '1';
    try {
        assert.equal(from('10.0.0.1', '9.9.9.9'), '9.9.9.9');
        assert.equal(from('10.0.0.1', '2001:db8:1:2:3:4:5:6'), from('10.0.0.1', '2001:db8:1:2::9'));
        assert.notEqual(from('10.0.0.1', '2001:db8:1:2::9'), from('10.0.0.1', '2001:db8:1:3::9'));
    } finally { delete process.env.TRUST_PROXY; }
});

const unlock = (data, key) => {
    const d = require('crypto').createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), Buffer.alloc(12));
    d.setAuthTag(data.subarray(-16));
    return Buffer.concat([d.update(data.subarray(0, -16)), d.final()]).toString('base64');
};
test('the server reveals sound part by part and keeps the CAPTCHAs apart', async t => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (path, body) => {
        const r = await fetch(`${base}/api/audio/${path}`, { method: 'POST', body: JSON.stringify(body) });
        return { status: r.status, body: await r.json() };
    };
    for (const url of ['/audio-finger/', '/audio-space/', '/audio-mix/', '/audio-common/common.js', '/api/audio/cue/mix_left.wav', '/api/audio/cue/open.wav'])
        assert.equal((await fetch(base + url)).status, 200, url);
    for (const url of ['/server/audio/motion.cjs', '/audio-common/../../server/sessions.cjs', '/api/audio/cue/constructor.wav'])
        assert.equal((await fetch(base + url)).status, 404, url);
    assert.equal((await post('finger/challenge', { calibration: {} })).status, 400);

    const attempt = async (mode, dims, who, options) => {
        const { body } = await post(`${mode}/challenge`, { dims, calibration: sim.calibration(mode, dims) });
        const began = Date.now(), { motion } = audio.sessions.get(body.sessionId);
        const frames = sim.record(mode, motion, sim.followers[who](motion, Math.random), options);
        const commits = commitTimes(motion);
        let { part } = body, locked;
        for (let k = 0; ; k++) {
            if (part.key) part.audio = unlock(locked, part.key), delete part.key;
            assert.deepEqual(Object.keys(part).sort(), ['audio', 'commitAt', 'index', 'last', 'parts', 'startAt']);
            const seconds = Buffer.from(part.audio, 'base64').readUInt32LE(40) / 2 / (mode === 'finger' ? 1 : 2) / RATE;
            const soundEnd = k < 2 ? motion.gaps[k][0] : motion.duration;
            assert.ok(Math.abs(part.startAt + seconds - soundEnd) < .01, 'sound stops where the gap starts');
            if (options?.preload && k < 2) { // the locked sound and early frames
                const r = await post(`${mode}/sound`, { sessionId: body.sessionId, index: k + 1 });
                assert.deepEqual(Object.keys(r.body), ['data'], 'no key before the commit');
                locked = Buffer.from(r.body.data, 'base64');
                assert.equal((locked.length - 16) % 192_000, 0, 'the size hides the length');
                assert.equal((await post(`${mode}/sound`, { sessionId: body.sessionId, index: k + 1 })).status, 409);
                assert.equal((await post(`${mode}/sound`, { sessionId: body.sessionId, index: k + 2 })).status, 409);
                assert.equal((await post(`${mode}/frames`, { sessionId: body.sessionId, index: k, frames: frames.filter(f => f.part === k).slice(0, 40) })).status, 200);
            }
            await new Promise(r => setTimeout(r, Math.max(0, began + commits[k] * 1000 + 20 - Date.now())));
            const r = await post(`${mode}/next`, { sessionId: body.sessionId, index: k, frames: frames.filter(f => f.part === k) });
            assert.equal(r.status, 200, JSON.stringify(r.body));
            if (r.body.done) return r.body;
            part = r.body.part;
        }
    };
    const rejected = async (challengeMode, nextMode, index) => {
        const { body } = await post(`${challengeMode}/challenge`, { calibration: sim.calibration(challengeMode, 2) });
        return (await post(`${nextMode}/next`, { sessionId: body.sessionId, index, frames: [] })).body.error;
    };
    const results = await Promise.all([
        attempt('finger', 1, 'mimic', { preload: true }), attempt('space', 2, 'mimic', { preload: true }), attempt('space', 3, 'mimic'), attempt('mix', 2, 'mimic'), attempt('finger', 1, 'still'), attempt('mix', 2, 'oneAxis'),
        attempt('finger', 1, 'reported', { tracker: false }),
        rejected('finger', 'finger', 0), rejected('finger', 'space', 0), rejected('space', 'space', 1), rejected('mix', 'space', 0),
    ]);
    for (const r of results.slice(0, 7)) {
        if (exportReport) assert.ok(r.report.target.length && 'score' in r);
        else assert.deepEqual(Object.keys(r).filter(k => !['done', 'passed', 'reason', 'token'].includes(k)), [], 'no answers or scores leak');
    }
    for (const r of results.slice(0, 4)) { assert.ok(r.passed, JSON.stringify(r)); assert.ok(r.token); }
    for (const r of results.slice(4, 7)) { assert.equal(r.passed, false); assert.equal(r.token, undefined); }
    assert.equal(results[6].reason, 'not_confirmed');
    assert.deepEqual(results.slice(7), ['too_early', 'no_such_session', 'wrong_part', 'no_such_session']);
});
