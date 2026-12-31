// Drives the real page in Chromium against a server started with EXPOSE_SCORES=1.
//   node browser_check.cjs BASE follow|still SHOT_DIR                scripted hand (follows the video / never moves)
//   node browser_check.cjs BASE camera SHOT_DIR FILE.mjpeg MP_DIR    real MediaPipe on a virtual-camera video
// MP_DIR: unpacked npm package @mediapipe/hands@0.4.1675469240 (used when unpkg.com is unreachable).
// The scripted hand reads window.__clips, supplied here from ANSWERS_DIR; it tests the page, not security.
'use strict';
const { chromium } = require('playwright'), fs = require('fs'), path = require('path');
const [,, BASE, MODE, OUT, FILE, MP] = process.argv;
(async () => {
    const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
        '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
    if (FILE) args.push('--use-file-for-fake-video-capture=' + FILE);
    const browser = await chromium.launch({ args }), ctx = await browser.newContext({ permissions: ['camera'], viewport: { width: 1100, height: 800 } });
    const page = await ctx.newPage(), log = [], polls = { n: 0, media: 0, bytes: 0 };
    if (process.env.CAMERA_NAME) await page.addInitScript(n => Object.defineProperty(MediaStreamTrack.prototype, 'label', { get: () => n }), process.env.CAMERA_NAME); // pretend device name
    page.on('console', m => m.type() === 'error' && log.push(m.text().slice(0, 300))); page.on('pageerror', e => log.push('PAGE ' + e.message));
    let result = null;
    page.on('response', async r => { const u = r.url(); if (u.includes('/api/match')) polls.n++; if (u.includes('/api/media')) polls.media++; if (u.includes('/api/submit')) result = await r.json(); });
    await ctx.route('https://unpkg.com/**', r => {
        const f = MP && path.join(MP, new URL(r.request().url()).pathname.split('/').slice(3).join('/'));
        if (!f || !fs.existsSync(f)) return r.fulfill({ body: '', contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } });
        r.fulfill({ body: fs.readFileSync(f), contentType: f.endsWith('.js') ? 'text/javascript' : f.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
    });
    // A container without a GPU tracks at ~3 fps; the page's own 200/300 ms continuity limits would never let it start.
    if (MODE === 'camera') await ctx.route(BASE.replace(/\/$/, '') + '/', async r => {
        const res = await r.fetch(); r.fulfill({ response: res, body: (await res.text()).replace('gap>200', 'gap>2000').replace('PALM_SAMPLE_GAP_MS = 300', 'PALM_SAMPLE_GAP_MS = 3000') });
    });
    if (MODE !== 'camera') {
        const { loadClips } = require('../../server/clips.cjs'), clips = {};
        for (const c of loadClips().values()) clips[c.clipId] = { frames: c.byMirror.false.frames, idx: c.byMirror.false.origIdx };
        await page.addInitScript(({ clips, MODE }) => {
            const seen = [], palm = clips.custom01.frames[0]; let pose = null;
            window.Hands = class {
                setOptions() {} onResults(f) { this.f = f; } async initialize() {}
                async send() {
                    await new Promise(r => setTimeout(r, 34));
                    let target = palm;
                    if (MODE === 'follow' && trial.dataset.stage === 'perform') {
                        const kf = revealed[+rv.dataset.stage], c = clips[kf.debug.clipId], n = kf.debug.from + rv.currentTime*30;
                        let i = c.idx.findIndex(v => v >= Math.min(n, kf.debug.to)); target = c.frames[i < 0 ? c.idx.length-1 : i];
                    }
                    const now = performance.now(); seen.push([now, target]); while (seen.length > 2 && seen[1][0] < now-350) seen.shift(); // 0.35 s reaction
                    target = seen[0][1]; pose = pose ? pose.map((p, i) => p.map((v, k) => v + (target[i][k]-v)*.3)) : target;
                    const sx = (Math.random()-.5)*.006, sy = (Math.random()-.5)*.006; // tremor shared by the whole hand
                    this.f({ multiHandLandmarks: [pose.map(p => ({ x: 1-p[0]+sx+(Math.random()-.5)*.001, y: p[1]+sy+(Math.random()-.5)*.001, z: 0 }))], multiHandedness: [{ label: 'Left', score: .98 }] });
                }
            };
        }, { clips, MODE });
    }
    await page.goto(BASE.replace(/\/$/, '') + '/'); await page.click('#cameraButton');
    const end = Date.now() + (+process.env.LIMIT_S || (MODE === 'camera' ? 100 : 60))*1000; let seenCamera = null, shots = 0, stages = new Set(), texts = new Set();
    while (Date.now() < end && !result) {
        const s = await page.evaluate(() => ({ st: trial.dataset.stage, k: kfIdx, phase, cam: typeof cameraReport === 'object' && cameraReport && { pairs: cameraReport.pairs, same: cameraReport.same }, t: document.querySelector('#trialStatus').textContent || document.querySelector('#cameraStatus').textContent, moving: !rv.paused && rv.currentTime > .3 }));
        stages.add(s.phase + s.k); if (s.cam) seenCamera = s.cam; if (s.t) texts.add(s.t);
        if (s.moving && shots < 1) { shots++; await page.screenshot({ path: `${OUT}/${MODE}_playing.png` }); }
        await page.waitForTimeout(100);
    }
    await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/${MODE}_end.png` });
    console.log(MODE, JSON.stringify({ passed: result?.passed ?? null, reason: result?.reason, score: result?.scores?.captcha, camera: result?.camera, motion: result?.motion && { r: result.motion.r, gain: result.motion.gain, margin: result.motion.margin }, polls, seenCamera, stages: [...stages].join(' '), texts: [...texts], log }));
    await browser.close();
})();
