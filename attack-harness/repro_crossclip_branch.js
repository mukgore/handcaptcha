// Verifies the from.videoFile !== to.videoFile fix: drives the real page's
// own beginNextTransition() for a synthetic cross-clip pair (different
// videoFile), no camera/MediaPipe involved, and checks that rv.src actually
// switches to the new clip -- if the old (buggy) from.clipId comparison
// were still in place, this branch would never fire and rv.src would
// incorrectly stay on the first clip.
// Run: node attack-harness/repro_crossclip_branch.js [baseUrl]
'use strict';
const { chromium } = require('playwright');

async function main() {
    const base = process.argv[2] || 'http://localhost:8773';
    const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const page = await browser.newPage();
    page.on('console', msg => console.log('[page]', msg.text()));
    page.on('pageerror', err => console.log('[pageerror]', err.message));
    await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 15000 });

    const result = await page.evaluate(async () => {
        const log = [];
        const { body: challenge } = await api('/api/challenge', { hand: 'right', transitionMode: 'crossfade' });
        sessionId = challenge.sessionId; totalKeyframes = challenge.totalKeyframes;
        revealed = new Array(totalKeyframes).fill(null);
        // Force a deterministic, clearly-different synthetic pair regardless
        // of what /api/challenge actually drew.
        revealed[0] = { ...challenge.current, videoFile: 'custom01.mp4', time: 3.9 };
        kfIdx = 0;
        const fakeNext = { idx: 1, videoFile: 'custom08.mp4', mirror: false, time: 0.2, fps: 30, width: 100, height: 100 };

        const before = performance.now();
        const timeoutMs = 10000;
        const timed = Promise.race([
            beginNextTransition(fakeNext).then(() => 'resolved'),
            new Promise(r => setTimeout(() => r('timeout'), timeoutMs)),
        ]);
        const outcome = await timed;
        log.push(`beginNextTransition: ${outcome} after ${(performance.now()-before).toFixed(0)}ms`);
        // Give the (now-corrected, cross-clip) branch's own awaits a moment
        // to actually land even if beginNextTransition's outer promise
        // already resolved (the cross-clip branch does fully await before
        // returning, but double-check post-hoc anyway).
        await new Promise(r => setTimeout(r, 500));
        log.push(`rv.src ends with custom08.mp4: ${rv.src.endsWith('/video/custom08.mp4')}`);
        log.push(`rv.src ends with custom01.mp4 (bug signature): ${rv.src.endsWith('/video/custom01.mp4')}`);
        log.push(`phase=${phase}, trial.dataset.pending=${JSON.stringify(trial.dataset.pending)}`);
        return log;
    });

    console.log('\n=== RESULT ===');
    result.forEach(l => console.log(l));
    await browser.close();
}

main().catch(e => { console.error('FAILED:', e.message); process.exitCode = 1; });
