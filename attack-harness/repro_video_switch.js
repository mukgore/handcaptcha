// Standalone repro: does switching a <video> element's src between two pool
// clips served by server/index.cjs hang, independent of camera/MediaPipe?
// Isolates exactly the sequence server-side client code's seekKeyframe()
// does. Run: node attack-harness/repro_video_switch.js [baseUrl]
'use strict';
const { chromium } = require('playwright');

async function main() {
    const base = process.argv[2] || 'http://localhost:8773';
    const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const page = await browser.newPage();
    page.on('console', msg => console.log('[page]', msg.text()));
    page.on('pageerror', err => console.log('[pageerror]', err.message));

    await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 15000 });
    const result = await page.evaluate(async ({ clipA, clipB }) => {
        function waitForMedia(video, ready, timeoutMs) {
            return new Promise((resolve, reject) => {
                const events = ['loadedmetadata', 'loadeddata', 'canplay', 'seeked', 'playing', 'error'];
                const finish = error => {
                    clearTimeout(timeout);
                    events.forEach(e => video.removeEventListener(e, check));
                    if (error) reject(error); else resolve();
                };
                const check = () => { if (video.error) finish(video.error); else if (ready()) finish(); };
                const timeout = setTimeout(() => finish(new Error('timed out after ' + timeoutMs + 'ms')), timeoutMs);
                events.forEach(e => video.addEventListener(e, check));
                check();
            });
        }
        async function seekTo(rv, videoFile, time, log) {
            const t0 = performance.now();
            const stamp = (label) => log.push(`${label} +${(performance.now()-t0).toFixed(0)}ms readyState=${rv.readyState} networkState=${rv.networkState} seeking=${rv.seeking} currentTime=${rv.currentTime} error=${rv.error ? rv.error.code : null}`);
            stamp('start');
            rv.pause();
            const src = '/video/' + videoFile;
            if (!rv.src.endsWith(src) || rv.error) { rv.src = src; rv.load(); stamp('after load()'); }
            await waitForMedia(rv, () => rv.readyState >= 1, 15000);
            stamp('after first waitForMedia');
            if (Math.abs(rv.currentTime - time) > .001) rv.currentTime = time;
            stamp('after set currentTime');
            await waitForMedia(rv, () => rv.readyState >= 2 && !rv.seeking, 15000);
            stamp('after second waitForMedia -- DONE');
        }

        const rv = document.createElement('video');
        rv.muted = true; rv.playsInline = true;
        document.body.appendChild(rv);
        const log = [];
        try {
            await seekTo(rv, clipA, 0.5, log);
            log.push('--- first clip OK, now switching ---');
            await seekTo(rv, clipB, 0.3, log);
            log.push('--- second clip OK ---');
        } catch (e) {
            log.push('EXCEPTION: ' + e.message);
        }
        return log;
    }, { clipA: 'custom01.mp4', clipB: 'custom04.mp4' });

    console.log('\n=== RESULT ===');
    result.forEach(line => console.log(line));
    await browser.close();
}

main().catch(e => { console.error(e); process.exitCode = 1; });
