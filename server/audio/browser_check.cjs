// Drives every page in a real browser with a simulated person: a fake hand
// tracker answers the spoken guidance, moves with the target and must pass;
// a second one stops moving in the silences and must not.
//   node server/audio/browser_check.cjs      (needs Playwright)
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { server, audio, exportReport } = require('./serve.cjs');
const sim = require('./simulate.cjs');

// Runs in the page. Replaces the tracker and the voice, both of which need
// things a test machine lacks (network and an installed Korean voice).
function install({ shapes, mode, freeze }) {
    window.said = [];
    window.speechSynthesis.getVoices = () => [];
    window.speechSynthesis.cancel = () => {};
    window.speechSynthesis.speak = u => {
        said.push(u.text);
        setTimeout(() => u.onstart?.(), 5);
        setTimeout(() => u.onend?.(), 150);
    };
    let cue = null, motion = null, zero = null, clock = null, misplaced = 25;
    const realFetch = window.fetch;
    window.fetch = async (url, options) => {
        const name = /cue\/(\w+)\.wav/.exec(url)?.[1];
        if (name) cue = name.replace('mix_', '');
        const response = await realFetch(url, options);
        if (/challenge$/.test(url)) {
            const { sessionId } = await response.clone().json();
            if (sessionId) motion = await window.motionOf(sessionId);
            zero = null;
        }
        return response;
    };
    const realStart = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when, ...rest) {
        if (motion && zero === null) { zero = when; clock = this.context; }
        return realStart.call(this, when, ...rest);
    };
    window.addEventListener('audiocaptcha:result', e => { window.result = e.detail; motion = null; });
    const pose = () => {
        if (motion && zero !== null) {
            let t = Math.max(0, clock.currentTime - zero - .2);
            const gap = motion.gaps.find(([a, b]) => t >= a && t < b);
            if (freeze && gap) t = gap[0];
            // Nobody follows perfectly, and the server refuses those who do.
            return motion.table[Math.min(motion.table.length - 1, Math.round(t * 50))].map((v, d) => v + .07 * Math.sin(5 * clock.currentTime + d));
        }
        // "Put it back in the middle" ends the calibration.
        if (/가운데로 가져와|시작할게요|소리에 맞춰|두 가지를 함께|움직이는 대로 손을 천천히/.test(said.at(-1))) cue = null;
        if (mode === 'finger') return [cue === 'fist' ? 0 : 1];
        if (mode === 'mix') return [{ left: .05, right: .95 }[cue] ?? .5, cue === 'fist' ? 0 : 1];
        return { left: [.05, .5], right: [.95, .5], up: [.5, .95], down: [.5, .05] }[cue] || [.5, .5];
    };
    const drift = Array.from({ length: 21 }, () => [0, 0, 0]); // tracker errors carry over between frames
    window.Hands = class {
        setOptions() {}
        onResults(f) { this.done = f; }
        async initialize() {}
        async send({ image }) {
            await new Promise(r => setTimeout(r, 30));
            const p = pose(), aspect = image.videoHeight / image.videoWidth;
            const opening = mode === 'finger' ? p[0] : mode === 'mix' ? p[1] : 1;
            const world = shapes[Math.round(Math.max(0, Math.min(1, opening)) * 100)]
                .map((q, i) => q.map((v, k) => v + (drift[i][k] = .9 * drift[i][k] + .0015 * (Math.random() - .5))));
            let [x, y] = mode === 'finger' ? [.5, .25] : mode === 'mix' ? [.25 + .5 * p[0], .3] : [.25 + .5 * p[0], .1 + .4 * p[1]];
            if (misplaced > 0) { misplaced--; x = .2; } // first: too far to the user's left
            const lm = world.map(q => ({ x: 1 - (x + 1.6 * q[0]), y: 1 - (y + 1.6 * q[1]) / aspect, z: q[2] }));
            this.done({ multiHandLandmarks: [lm], multiHandedness: [],
                multiHandWorldLandmarks: [world.map(([x, y, z]) => ({ x, y, z }))] });
        }
    };
}

async function main() {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://localhost:${server.address().port}`;
    const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
    const shapes = Array.from({ length: 101 }, (_, i) => sim.handShape(i / 100));
    const run = async (mode, freeze, gap = '') => {
        const context = await browser.newContext({ permissions: ['camera'] });
        const page = await context.newPage(), errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.exposeFunction('motionOf', id => {
            const { motion } = audio.sessions.get(id);
            return { gaps: motion.gaps, table: Array.from({ length: Math.ceil(motion.duration * 50) }, (_, i) => motion.at(i / 50)) };
        });
        await page.addInitScript(install, { shapes, mode, freeze });
        await page.goto(`${base}/audio-${mode}/${gap && '?gap=' + gap}`);
        await page.keyboard.press('Tab'); // no mouse: reach the button like a keyboard user
        if (mode === 'space') await page.keyboard.press('Tab');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.result, null, { timeout: 60_000 }).catch(async e => {
            console.error(mode, await page.evaluate(() => said), errors); throw e; });
        const result = await page.evaluate(() => window.result), said = await page.evaluate(() => window.said);
        if (process.env.SHOT && !freeze) await page.screenshot({ path: `${process.env.SHOT}/${mode}.png` });
        await page.keyboard.press('Escape');
        const [file] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
        const text = require('fs').readFileSync(await file.path(), 'utf8'), data = JSON.parse(text);
        if (!exportReport) assert.ok(!data.attempts[0].scoring && !data.attempts[0].frames.some(f => f.evaluation), 'no answers in the file');
        else {
        const { frames, scoring, calibration } = data.attempts[0], good = frames.filter(f => f.evaluation?.scored);
        assert.equal(data.outcome, freeze ? 'failed' : 'passed');
        assert.ok(good.length > 100 && good.every(f => f.image.length === 21 && f.world.length === 21 && f.evaluation.value));
        assert.ok(good.some(f => f.evaluation.section === 'gap') && scoring.target.length > 400 && Object.keys(calibration).length >= 2);
        }
        if (gap) assert.equal(data.options.gap, gap);
        assert.ok(!text.includes('token') && data.guidance.length > 3);
        console.log(file.suggestedFilename(), Math.round(text.length / 1024) + ' KB', data.attempts[0].frames.length + ' frames');
        if (process.env.SHOT && !freeze) { await page.screenshot({ path: `${process.env.SHOT}/${mode}-end.png` }); await file.saveAs(`${process.env.SHOT}/${mode}.json`); }
        assert.ok(await page.locator(freeze ? '#begin' : '#status').isVisible());
        await context.close();
        assert.deepEqual(errors, []);
        assert.ok(said.includes('손을 오른쪽으로 조금 옮겨 주세요.'), 'guided a badly placed hand');
        console.log(mode, gap, freeze ? 'stops in gaps:' : 'follows:', JSON.stringify({ ...result, token: result.token && '...' }));
        return result;
    };
    try {
        const modes = ['finger', 'space', 'mix'];
        const [follow, freeze] = await Promise.all([false, true].map(f => Promise.all([...modes.map(m => run(m, f)), run('finger', f, 'noise')])));
        assert.ok(follow.every(r => r.passed && r.token));
        assert.ok(freeze.every(r => !r.passed && !r.token));
        console.log('BROWSER CHECK PASSED');
    } finally { await browser.close(); server.close(); }
}
main().catch(e => { console.error(e); process.exit(1); });
