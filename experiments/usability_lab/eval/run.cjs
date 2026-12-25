// Automatic usability check. Drives the REAL page and REAL server with a synthetic
// camera and a scripted participant, once per variant x scenario, and measures what
// the screen does. Extends prod_usability_v5/browser-check.cjs (pass/fail regression)
// with timings and recovery scenarios.
// It finds dead ends, late cues and layout faults. It does NOT measure how real people
// feel or perform, and scores here say nothing about security.
//   node experiments/usability_lab/eval/run.cjs [--only base,e] [--out DIR] [--shots]
'use strict';
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const { loadClips } = require('../../../server/clips.cjs');
const arg = n => { const i = process.argv.indexOf('--' + n); return i < 0 ? null : process.argv[i + 1]; };
const OUT = path.resolve(arg('out') || path.join(__dirname, 'results'));
const SHOTS = process.argv.includes('--shots');
const VARIANTS = (arg('only') || 'base,core,a,b,c,d,f,g,h,e,e2').split(',');
const SCEN = arg('scen')?.split(',');
const RECS = arg('recordings') && JSON.parse(fs.readFileSync(arg('recordings'), 'utf8'));
const READ_CPS = 8;        // assumed Korean reading speed, characters per second
const HELP_LIMIT = 45000;  // no way forward for this long = dead end
const clips = Object.fromEntries([...loadClips().values()].map(c => {
    const d = c.byMirror.false; return [c.videoFile, { frames: d.frames, origIdx: d.origIdx, fps: d.fps }];
}));
const sim = fs.readFileSync(path.join(__dirname, 'sim.js'), 'utf8');
const VIEW = { desktop: [1280, 800], laptop: [1366, 650], phone: [390, 844], small: [360, 640], landscape: [820, 400] };
const SCENARIOS = {
    normal: { lag: 250 }, left: { lag: 250, left: true }, slow: { lag: 900, tau: 200 },
    missed: { lag: 250, missFirstMotion: true }, stuck: { lag: 250, wrongFrom: 1 },
    lostShort: { lag: 250, loseOnMotion: 2, loseMs: 1000 }, lostLong: { lag: 250, loseOnMotion: 2, loseMs: 2600 },
    back: { lag: 250, backMs: 3000 }, expired: { lag: 250, fault: 'expired' }, submitDrop: { lag: 250, fault: 'submit' },
    slowModel: { lag: 250, modelMs: 7000 }, slowServer: { lag: 250, fault: 'slowServer' }, second: { lag: 250, second: true }, rotate: { lag: 250, rotate: true, view: 'phone' },
    jump: { lag: 250, jump: true },
    stall: { lag: 250, fault: 'stall' }, hang: { lag: 250, fault: 'hang' }, videoHang: { lag: 250, fault: 'videoHang' }, videoBroken: { lag: 250, fault: 'videoBroken' }, slowNet: { lag: 250, fault: 'slowNet' }, slowLine: { lag: 250, fault: 'slowLine' }, denied: { lag: 250, fault: 'denied' }, far: { lag: 250, far: true }, tremor: { lag: 700, tau: 450 }, still: { lag: 250, still: true },
};
const port = 20000;
process.setMaxListeners(0);
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(1));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const urlOf = v => v === 'base' ? '/' : '/lab/run.html?ui=' + v;

function auditPage() {
    const g = id => document.getElementById(id);
    const vis = n => { if (!n) return false; const r = n.getBoundingClientRect(), c = getComputedStyle(n); return r.width > 1 && r.height > 1 && c.visibility !== 'hidden' && +c.opacity > .05; };
    const inView = n => { const r = n.getBoundingClientRect(); return Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) / (r.width * r.height); };
    const rgb = s => { const m = s.match(/[\d.]+/g).map(Number); return m.length < 4 ? [...m, 1] : m; };
    const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
    const bgOf = n => { for (; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c[3] > .9) return c; } return [255, 255, 255, 1]; };
    const screen = document.querySelector('.screen.active,.trial-container.active');
    const texts = [...screen.querySelectorAll('h1,h2,p,span,button,summary,div')].filter(n => vis(n) && !n.classList.contains('lab-title') && [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim()));
    let contrast = 99, font = 99, contrastText = '', fontText = '';
    for (const n of texts) {
        const a = lum(rgb(getComputedStyle(n).color)), b = lum(bgOf(n)), k = (Math.max(a, b) + .05) / (Math.min(a, b) + .05), f = parseFloat(getComputedStyle(n).fontSize);
        if (k < contrast) { contrast = k; contrastText = n.textContent.trim().slice(0, 20); }
        if (f < font) { font = f; fontText = n.textContent.trim().slice(0, 20); }
    }
    const live = [...screen.querySelectorAll('h1,#motionTitle,#motionDetail,#prepareHint,#trialStatus')].filter(n => vis(n) && !n.classList.contains('lab-title') && n.textContent.trim());
    const btn = [...document.querySelectorAll('button')].filter(n => vis(n) && !n.closest('dialog'));
    const o = { contrast: +contrast.toFixed(2), contrastText, font, fontText, live: live.length, liveChars: live.reduce((s, n) => s + n.textContent.trim().length, 0),
        minButton: Math.min(99, ...btn.map(b => Math.min(b.getBoundingClientRect().height, b.getBoundingClientRect().width))), overflowX: document.documentElement.scrollWidth > innerWidth };
    if (screen.id === 'screenTrial') {
        const ref = document.querySelector('.ref-area'), cam = document.querySelector('.camera-area'), st = g('motionTitle');
        o.view = { target: +inView(ref).toFixed(2), camera: +inView(cam).toFixed(2), guidance: vis(st) ? +inView(st).toFixed(2) : null };
        if (vis(st)) { const a = ref.getBoundingClientRect(), b = st.getBoundingClientRect(); o.gaze = Math.round(Math.hypot(a.x + a.width / 2 - b.x - b.width / 2, a.y + a.height / 2 - b.y - b.height / 2)); }
        o.targetSize = Math.round(Math.min(ref.getBoundingClientRect().height, ref.getBoundingClientRect().width));
        // Right hand: the clip already is a mirror view, the raw camera is not.
        const flip = n => getComputedStyle(n).transform.startsWith('matrix(-1');
        o.thumbSameSide = flip(g('refVideo')) !== flip(g('cameraVideo'));
    }
    return o;
}

if (RECS) { for (const k of Object.keys(SCENARIOS)) delete SCENARIOS[k]; for (const r of RECS) SCENARIOS['rec-' + r.id] = { rec: r, left: r.side === 'left' }; }

async function startServer(pair, tries = 5) {
    const myPort = port + Math.floor(Math.random() * 20000); // several evaluators may run side by side
    const server = spawn(process.execPath, ['-r', path.join(__dirname, 'seed.cjs'), path.join(__dirname, '../../../server/index.cjs'), String(myPort)],
        { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LAB_SEED: arg('seed') || '7', LAB_PAIR: pair || '', CAPTCHA_TOKEN_SECRET: 'local-evaluation' } });
    process.once('exit', () => server.kill());
    await new Promise((ok, no) => { server.stdout.on('data', d => String(d).includes('listening') && ok()); server.on('exit', c => no(new Error('server exit ' + c))); }).catch(e => { if (!tries) throw e; server.failed = true; });
    return server.failed ? startServer(pair, tries - 1) : { server, myPort };
}

async function session(browser, variant, name, viewport, during) {
    const p = SCENARIOS[name], { server, myPort } = await startServer(p.rec?.pair.join(','));
    const [width, height] = VIEW[p.view || viewport];
    const context = await browser.newContext({ viewport: { width, height }, permissions: ['camera'], hasTouch: width < 500 });
    const page = await context.newPage(), errors = [];
    let result = null, matches = 0, dropped = 0;
    page.on('pageerror', e => errors.push(String(e.message || e)));
    page.on('response', async r => { if (r.url().endsWith('/api/submit')) result = await r.json().catch(() => null); });
    await page.route('**/hands.js', r => r.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: '' }));
    await page.route('https://fonts.*/**', r => fontRoute(r));
    // An expired session stays expired until the page asks for a new challenge.
    let dead = false;
    if (p.fault === 'expired') {
        await page.route('**/api/match', r => { if (++matches === 12) dead = true; return dead ? r.fulfill({ status: 404, json: { error: 'no_such_session' } }) : r.continue(); });
        await page.route('**/api/challenge', r => { dead = false; return r.continue(); });
    }
    // One answer is lost for 9 s AFTER the server has processed the request.
    if (p.fault === 'stall') await page.route('**/api/match', async r => {
        if (++matches !== 6) return r.continue();
        const reply = await r.fetch(); await sleep(9000); await r.fulfill({ response: reply }).catch(() => {});
    });
    // Target video trouble: requests without an answer, a damaged download, a slow line.
    let clipsAsked = 0;
    if (p.fault === 'videoHang') await page.route('**/video/*', r => ++clipsAsked <= 2 ? undefined : r.continue());
    if (p.fault === 'videoBroken') await page.route('**/video/*', r => ++clipsAsked <= 8 ? r.fulfill({ contentType: 'video/mp4', body: 'damaged' }) : r.continue());
    if (p.fault === 'slowNet') {
        const net = await page.context().newCDPSession(page);
        await net.send('Network.enable');
        await net.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 187500, uploadThroughput: 187500 });
    }
    if (p.fault === 'slowLine') await page.route('**/api/match', async r => { const reply = await r.fetch(); await sleep(2000); await r.fulfill({ response: reply }).catch(() => {}); });
    // The request after "holding" at pose 2 never gets any answer (a real user hit this freeze).
    let holding = false, hung = false;
    if (p.fault === 'hang') await page.route('**/api/match', async r => {
        if (holding && !hung) { hung = true; return; }
        const reply = await r.fetch(), body = await reply.json();
        holding = !!body.holding && r.request().postDataJSON().kfIdx === 1;
        await r.fulfill({ response: reply }).catch(() => {});
    });
    if (p.fault === 'slowServer') await page.route('**/api/challenge', async r => { await sleep(7000); await r.continue().catch(() => {}); });
    if (p.fault === 'submit') await page.route('**/api/submit', r => dropped++ ? r.continue() : r.abort());
    await page.addInitScript(`window.__persona=${JSON.stringify(p)};window.__clips=${JSON.stringify(clips)};`);
    await page.addInitScript(sim);
    if (p.fault === 'denied') await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); }; });
    const extra = {};
    try {
        await page.goto(`http://127.0.0.1:${myPort}${urlOf(variant)}`);
        await page.evaluate(() => document.fonts.ready);
        if (during) await during(page, extra, 'intro');
        // Keyboard only: the button must be reachable and work with Enter.
        for (let i = 0; i < 8 && !await page.evaluate(() => document.activeElement?.id === 'cameraButton'); i++) await page.keyboard.press('Tab');
        extra.tabbed = await page.evaluate(() => document.activeElement?.id === 'cameraButton');
        if (extra.tabbed) await page.keyboard.press('Enter'); else await page.locator('#cameraButton').click();
        if (p.fault === 'denied') await sleep(800);
        else {
            if (during) await during(page, extra, 'trial');
            if (during && viewport !== 'desktop' && viewport !== 'phone') return { extra, errors };
            if (p.rotate || p.second) {
                await page.waitForFunction(() => { const v = document.getElementById('refVideo'); return document.getElementById('screenTrial').dataset.stage === 'perform' && !v.paused && v.currentTime > .3; }, {}, { timeout: 25000 });
                if (p.rotate) { await page.setViewportSize({ width: 844, height: 390 }); await sleep(400); extra.rotated = await page.evaluate(auditPage); }
                else extra.mark = await page.evaluate(() => { // is the user's own hand pointed out on the preview?
                    const m = document.querySelector('.lab-track'), v = document.getElementById('cameraVideo'); if (!m || !m.offsetWidth || getComputedStyle(m).opacity < .3 || !window.__own) return null;
                    const a = v.getBoundingClientRect(), k = Math.min(a.width / v.videoWidth, a.height / v.videoHeight), flip = getComputedStyle(v).transform.startsWith('matrix(-1');
                    const c = window.__own.reduce((s, p) => [s[0] + p.x / 21, s[1] + p.y / 21], [0, 0]), x = a.x + a.width / 2 + ((flip ? 1 - c[0] : c[0]) - .5) * v.videoWidth * k, y = a.y + a.height / 2 + (c[1] - .5) * v.videoHeight * k, b = m.getBoundingClientRect();
                    return x > b.left && x < b.right && y > b.top && y < b.bottom; });
            }
            const limit = Date.now() + (name === 'far' ? 40000 : ['stuck', 'expired', 'submitDrop'].includes(name) ? 45000 : 60000);
            while (Date.now() < limit) {
                if (await page.evaluate(() => document.getElementById('screenResult').classList.contains('active'))) break;
                if (name === 'stuck' && await page.evaluate(() => [...document.querySelectorAll('.trial-container button')].some(b => b.offsetParent && !b.disabled))) { await sleep(300); break; }
                await sleep(150);
            }
            await sleep(250);
            extra.focus = await page.evaluate(() => document.activeElement?.tagName);
            if (during) await during(page, extra, 'end');
        }
        const rec = await page.evaluate(() => window.__rec);
        return { variant, name, viewport, rec, errors, result, extra };
    } finally { await context.close(); server.kill(); }
}
const pick = (o, v) => Object.fromEntries(Object.entries(o).filter(([k]) => k.startsWith(v + '/')).sort(([a], [b]) => a < b ? -1 : 1));
const fontCache = new Map();
async function fontRoute(route) {
    const u = route.request().url();
    try {
        if (!fontCache.has(u)) fontCache.set(u, fetch(u, { headers: { 'user-agent': 'Mozilla/5.0 Chrome/120' } }).then(async r => ({ status: r.status, contentType: r.headers.get('content-type'), headers: { 'access-control-allow-origin': '*' }, body: Buffer.from(await r.arrayBuffer()) })));
        await route.fulfill(await fontCache.get(u));
    } catch { await route.abort().catch(() => {}); }
}

const text = s => s.texts.map(t => t.s).join(' | ');
function measure(r) {
    const { samples, events } = r.rec, at = n => events.find(e => e.name === n)?.t;
    const end = samples.find(s => s.active === 'screenResult')?.t ?? null;
    const m = { finished: end !== null, passed: r.result?.passed ?? null, score: r.result?.scores ? +r.result.scores.captcha.toFixed(3) : null, seconds: end && at('hand_shown') ? +((end - at('hand_shown')) / 1000).toFixed(1) : null, errors: r.errors };
    // warning before motion
    const cueRe = /곧 움직|재생 중|지금 함께/;
    m.lead = events.filter(e => e.name === 'motion_start').map(e => {
        const before = samples.filter(s => s.t <= e.t + 60); let i = before.length - 1;
        while (i >= 0 && !cueRe.test(text(before[i]))) i--;
        while (i > 0 && cueRe.test(text(before[i - 1]))) i--;
        return i < 0 ? 0 : Math.max(0, e.t - before[i].t);
    });
    // the one instruction that a timer, not the user, takes away
    let mask = '', shownMs = 0;
    samples.forEach((s, i) => { const t = s.texts.find(t => t.live && /검은 원/.test(t.s)); if (t) { mask = t.s; shownMs += (samples[i + 1]?.t ?? s.t) - s.t; } });
    m.mask = { text: mask, shownMs, needMs: Math.round(mask.length / READ_CPS * 1000) };
    // progress claims before anything is matched
    m.firstProgress = samples.find(s => s.stage === 'perform')?.progress ?? null;
    const after = (t, f) => { const s = samples.find(s => s.t >= t && f(s)); return s ? s.t - t : null; };
    if (r.name.startsWith('lost')) m.lostNotice = at('hand_lost') === undefined ? null : after(at('hand_lost'), s => /(손이 화면에서|손이 보이지|놓쳤)/.test(text(s)));
    if (r.name === 'back') { m.backNotice = after(at('hand_shown'), s => /손등/.test(text(s))); m.afterTurn = after(at('turned_palm'), s => s.stage === 'perform'); }
    if (['stuck', 'missed', 'expired', 'submitDrop'].includes(r.name)) {
        const from = at('motion_start') ?? 0;
        m.helpAfter = after(from, s => s.actions.length > 0 || /(다시 보여 드릴|새 동작|다시 시도|결과를 받지)/.test(text(s)));
        m.deadEnd = !m.finished && m.helpAfter === null;
        m.replays = events.filter(e => e.name === 'motion_start').length;
    }
    if (r.name === 'denied') m.message = samples.at(-1).texts.filter(t => t.live).map(t => t.s);
    if (r.name === 'still') m.sawMatched = samples.filter(s => /(맞았어요|좋아요)/.test(text(s))).length;
    m.extra = r.extra; m.plays = events.filter(e => e.name === 'motion_start').length;
    m.notes = ['다시 보여 드릴', '벗어났', '놓쳤어요', '새 동작', '멀어요', '가까워요', '가장자리', '손목 각도', '손등', '느려요'].map(w => [w, samples.filter((s, i) => text(s).includes(w) && !(i && text(samples[i - 1]).includes(w))).length]).filter(([, n]) => n).map(([w, n]) => w + 'x' + n);
    if (r.name === 'slowModel') m.waitNotice = after(samples.find(s => s.active === 'screenTrial')?.t ?? 0, s => /(준비하고 있|오래 걸|기다려)/.test(text(s)) && !/손바닥을 보여주면 곧/.test(text(s)));
    if (r.name === 'slowServer') m.waitNotice = after(at('hand_shown'), s => /(기다려|느려|오래 걸)/.test(text(s)));
    m.beeps = r.rec.beeps;
    const live = events.filter(e => e.name === 'live');
    m.live = { total: live.length, same: live.filter(e => e.same).length, rush: Math.max(0, ...live.map(e => live.filter(o => o.t >= e.t && o.t < e.t + 3000).length)) };
    if (r.name === 'jump') { const i = samples.findIndex(s => /한 손만/.test(text(s))), end = samples.findIndex((s, k) => k > i && !/한 손만/.test(text(s))); m.jumpHelp = i < 0 || end < 0 ? null : samples[end].t - samples[i].t; }
    m.resultText = samples.filter(s => s.active === 'screenResult').at(-1)?.texts.map(t => t.s);
    return m;
}

(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
    const jobs = [];
    for (const v of VARIANTS) {
        for (const n of Object.keys(SCENARIOS)) if (!SCEN || SCEN.includes(n)) jobs.push([v, n, 'desktop', null]);
        if (!RECS && (!SCEN || SCEN.includes('layout'))) for (const vp of Object.keys(VIEW)) jobs.push([v, 'normal', vp, 'layout']);
    }
    const report = { note: 'synthetic participant and camera; not human evidence', readingSpeed: READ_CPS, seed: arg('seed') || '7', runs: {}, layout: {} };
    async function work() {
        for (let j; j = jobs.shift();) {
            const [v, n, vp, mode] = j;
            const during = mode && (async (page, extra, when) => {
                const grab = async key => { extra[key] = await page.evaluate(auditPage); if (SHOTS) await page.screenshot({ path: path.join(OUT, `${v}-${vp}-${key}.png`) }); };
                if (when === 'intro') return grab('intro');
                if (when === 'end') return grab('result');
                await page.waitForFunction(() => document.getElementById('screenTrial').classList.contains('active') && /./.test(document.getElementById('prepareHint').textContent), {}, { timeout: 20000 }); await grab('prepare');
                await page.waitForFunction(() => document.getElementById('screenTrial').dataset.stage === 'perform' && document.getElementById('motionTitle').textContent, {}, { timeout: 20000 }); await grab('hold');
                await page.waitForFunction(() => { const v = document.getElementById('refVideo'); return !v.paused && v.currentTime > .3; }, {}, { timeout: 20000 }); await grab('moving');
            });
            let r; try { r = await session(browser, v, n, vp, during); } catch (e) { console.log(v, n, vp, 'RUNNER ERROR', e.message); report.runs[`${v}/${n}/${vp}`] = { runnerError: e.message }; continue; }
            if (mode) report.layout[`${v}/${vp}`] = r.extra;
            else { const m = report.runs[`${v}/${n}`] = measure(r); if (process.argv.includes('--trace')) m.trace = r.rec; }
            if (arg('verbose')) console.log('done', v, n, vp);
        }
    }
    await Promise.all(Array.from({ length: Number(arg('jobs') || 8) }, work));
    await browser.close();
    for (const v of VARIANTS) fs.writeFileSync(path.join(OUT, `${v}.json`), JSON.stringify({ ...report, runs: pick(report.runs, v), layout: pick(report.layout, v) }, null, 1));
    if (!RECS) return require('./summary.cjs')(OUT);
    for (const v of VARIANTS) for (const r of RECS) { const m = report.runs[`${v}/rec-${r.id}`]; if (!m || m.runnerError) { console.log(v, r.id, 'ERROR', m?.runnerError); continue; } console.log(v, r.id, r.pair.join('+'), `recorded ${r.recorded.score.toFixed(2)}/${r.recorded.seconds.toFixed(0)}s`, `now ${m.passed ? 'pass' : m.finished ? 'FAIL' : 'STUCK'} ${m.score ?? '-'}/${m.seconds ?? '-'}s plays ${m.plays}`, m.notes.join(', '), m.errors?.join(';') || ''); }
})().catch(e => { console.error(e); process.exitCode = 1; });
