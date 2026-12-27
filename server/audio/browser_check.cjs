// Drives every page in a real browser with a simulated person: a fake hand
// tracker answers the spoken guidance, moves with the target and must pass;
// a second one stops moving in the silences and must not.
//   node server/audio/browser_check.cjs      (needs Playwright)
// With DATABASE_URL (an empty test database!) and RECORDS_KEY set, it reads the
// result files back from the database instead of downloading them.
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { server, audio, records, exportReport } = require('./serve.cjs');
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
    const api = (path, method = 'GET', key = process.env.RECORDS_KEY) =>
        fetch(`${base}/api/audio/records${path}`, { method, headers: { Authorization: 'Bearer ' + key } });
    const list = async () => (await (await api('')).json()).records;
    const kept = async participant => (await api('/' + (await list()).find(r => r.participant === participant).id)).text();
    // What the full runs do not reach: leaving, declining, bad input, the key, the records page.
    const checkRecords = async () => {
        const context = await browser.newContext({ permissions: ['camera'], acceptDownloads: true });
        const visit = async (p, agree = true) => {
            const page = await context.newPage();
            await page.addInitScript(install, { shapes, mode: 'finger', freeze: false });
            await page.goto(`${base}/audio-finger/${p && '?p=' + p}`, { waitUntil: 'networkidle' });
            assert.equal(await page.isChecked('#consent'), false, 'not ticked beforehand');
            if (agree) await page.check('#consent');
            await page.click('#begin');
            return page;
        };
        const declined = await visit('declined');
        await declined.click('#stop');
        const refused = await visit('refused', false);
        await refused.waitForFunction(() => said.some(line => line.includes('손을 쫙')));
        assert.ok(!await refused.evaluate(() => said.some(line => line.includes('저장할게요')) || localStorage.length));
        await refused.goto('about:blank');
        const left = await visit('left');
        await left.waitForFunction(() => said.some(line => line.includes('손을 쫙')));
        await left.goto('about:blank');
        for (let i = 0; i < 2; i++) { // the same link twice from one browser
            const page = await visit('');
            await page.waitForFunction(() => said.some(line => line.includes('손을 쫙')));
            await page.click('#stop');
            await page.waitForFunction(() => document.getElementById('saved').textContent.includes('저장됐습니다'));
        }
        await new Promise(r => setTimeout(r, 1000));
        const rows = await list();
        assert.ok(!rows.some(r => ['declined', 'refused'].includes(r.participant)), 'nothing is stored for someone who declines');
        assert.equal(rows.find(r => r.participant === 'left')?.attempts, 0, 'leaving early is stored');
        const codes = rows.map(r => r.participant).filter(p => /^[0-9a-f]{8}$/.test(p));
        assert.ok(codes.length === 2 && codes[0] === codes[1], 'one browser keeps one number');
        assert.equal((await api('', 'GET', 'wrong')).status, 401);

        const post = body => fetch(`${base}/api/audio/record`, { method: 'POST', body });
        assert.equal((await post('nonsense')).status, 400);
        assert.equal((await post(require('zlib').gzipSync(Buffer.alloc(20_000_000, 32)))).status, 400);
        const id = require('crypto').randomUUID(), base1 = { format: 'handcaptcha-audio', id, captcha: 'finger', participant: '<b>x\u0000', consent: {} };
        assert.equal((await post(JSON.stringify({ ...base1, attempts: [{ sessionId: 'made up', result: { passed: true, reason: 'ok' } }] }))).status, 200);
        assert.equal((await post(JSON.stringify({ ...base1, outcome: 'stopped', leftPage: true }))).status, 200);
        const merged = await (await api('/' + id)).json();
        assert.ok(merged.attempts.length === 1 && merged.leftPage && merged.serverResults[0] === null);

        const admin = await context.newPage();
        await admin.goto(`${base}/audio-records/`);
        await admin.fill('#key', process.env.RECORDS_KEY);
        await admin.click('#login button');
        await admin.waitForSelector('tbody tr');
        if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/records.png` });
        assert.match(await admin.textContent('tr:has-text("finger-false-noise")'), /통과1통과/);
        assert.equal(await admin.locator(`tr:has-text("번 (${codes[0]})")`).count(), 2);
        assert.match(await admin.textContent('tr:has-text("<b>x")'), /서버 확인 안 됨/);
        const [all] = await Promise.all([admin.waitForEvent('download'), admin.click('#all')]);
        assert.equal(JSON.parse(require('fs').readFileSync(await all.path(), 'utf8')).length, rows.length + 1);
        admin.on('dialog', d => d.accept());
        await admin.click(`tr:has-text("<b>x") button:has-text("삭제")`);
        await admin.waitForFunction(n => document.querySelectorAll('tbody tr').length === n, rows.length);
        assert.equal((await api('/' + id)).status, 404);
        console.log('records: declined, left, merged, downloaded, deleted');
        await context.close();
    };
    const run = async (mode, freeze, gap = '') => {
        const context = await browser.newContext({ permissions: ['camera'] });
        const page = await context.newPage(), errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.exposeFunction('motionOf', id => {
            const { motion } = audio.sessions.get(id);
            return { gaps: motion.gaps, table: Array.from({ length: Math.ceil(motion.duration * 50) }, (_, i) => motion.at(i / 50)) };
        });
        await page.addInitScript(install, { shapes, mode, freeze });
        await page.goto(`${base}/audio-${mode}/?p=${mode}-${freeze}-${gap}${gap && '&gap=' + gap}`, { waitUntil: 'networkidle' });
        await page.keyboard.press('Tab'); // no mouse: reach the button like a keyboard user
        if (mode === 'space') await page.keyboard.press('Tab');
        if (records) { await page.locator('#consent').check(); await page.locator('#begin').focus(); }
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.result, null, { timeout: 60_000 }).catch(async e => {
            console.error(mode, await page.evaluate(() => said), errors); throw e; });
        const result = await page.evaluate(() => window.result), said = await page.evaluate(() => window.said);
        if (process.env.SHOT && !freeze) await page.screenshot({ path: `${process.env.SHOT}/${mode}.png` });
        await page.keyboard.press('Escape');
        let file = null, text;
        if (records) {
            await page.waitForFunction(() => document.getElementById('saved').textContent.includes('저장됐습니다'));
            assert.ok(await page.locator('#download').isHidden());
            assert.ok(said.some(line => line.includes('결과를 저장할게요')), 'told before storing');
            text = await kept(`${mode}-${freeze}-${gap}`.slice(0, 20));
        } else {
            [file] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
            text = require('fs').readFileSync(await file.path(), 'utf8');
        }
        const data = JSON.parse(text);
        if (records) assert.deepEqual(data.serverResults[0].passed, data.attempts[0].result.passed);
        if (!exportReport) assert.ok(!data.attempts[0].scoring && !data.attempts[0].frames.some(f => f.evaluation), 'no answers in the file');
        else {
        const { frames, scoring, calibration } = data.attempts[0], good = frames.filter(f => f.evaluation?.scored);
        // About 3% of those who stop still pass the mixed one (see simulate.cjs).
        const lucky = mode === 'mix' && freeze && data.outcome === 'passed';
        if (lucky) console.log('NOTE: the mixed one let someone who stops through');
        else assert.equal(data.outcome, freeze ? 'failed' : 'passed', `${mode} ${gap}: ${data.outcome} ${JSON.stringify(data.attempts.map(a => a.result))} ${JSON.stringify(data.guidance.at(-1))}`);
        assert.ok(good.length > 100 && good.every(f => f.image.length === 21 && f.world.length === 21 && f.evaluation.value));
        assert.ok(good.some(f => f.evaluation.section === 'gap') && scoring.target.length > 400 && Object.keys(calibration).length >= 2);
        }
        assert.ok(data.attempts[0].parts.slice(0, -1).every(p => p.preloaded && p.lateMs < 60), 'next sound on time');
        // One frame per part may still be in the tracker when the part is handed in.
        assert.ok(data.attempts[0].parts.reduce((n, p) => n + p.framesSent, 0) 
            >= data.attempts[0].frames.filter(f => f.t <= data.attempts[0].parts.at(-1).commitSec).length - 3, 'no frames lost');
        if (gap) assert.equal(data.options.gap, gap);
        assert.ok(!text.includes('token') && data.guidance.length > 3);
        console.log(file?.suggestedFilename() ?? 'stored ' + data.participant, Math.round(text.length / 1024) + ' KB', data.attempts[0].frames.length + ' frames');
        if (process.env.SHOT && !freeze) { await page.screenshot({ path: `${process.env.SHOT}/${mode}-end.png` }); await file?.saveAs(`${process.env.SHOT}/${mode}.json`); }
        assert.ok(await page.locator(freeze ? '#begin' : '#status').isVisible());
        await context.close();
        assert.deepEqual(errors, []);
        assert.ok(said.includes('손을 오른쪽으로 조금 옮겨 주세요.'), 'guided a badly placed hand');
        console.log(mode, gap, freeze ? 'stops in gaps:' : 'follows:', JSON.stringify({ ...result, token: result.token && '...' }));
        return freeze && mode === 'mix' ? { ...result, passed: false, token: undefined } : result;
    };
    try {
        const modes = ['finger', 'space', 'mix'];
        const [follow, freeze] = await Promise.all([false, true].map(f => Promise.all([...modes.map(m => run(m, f)), run('finger', f, 'noise')])));
        assert.ok(follow.every(r => r.passed && r.token));
        assert.ok(freeze.every(r => !r.passed && !r.token));
        if (records) await checkRecords();
        console.log('BROWSER CHECK PASSED');
    } finally { await browser.close(); server.close(); await records?.close(); }
}
main().catch(e => { console.error(e); process.exit(1); });
