// White-box end-to-end test over the real HTTP API: a session answered with the
// true movement must pass, a still hand must not, and no route may give out clips.
// Starts its own server with EXPOSE_SCORES=1. Run: node server/smoke_test.cjs [port]
'use strict';
const { spawn } = require('child_process');
const assert = require('assert');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { loadClips } = require('./clips.cjs');
const cameraCheck = require('./camera_check.cjs');

const PORT = Number(process.argv[2] || 8774), BASE = `http://127.0.0.1:${PORT}`;
const collectOnly = process.env.COLLECT_ONLY === '1';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function api(p, body) {
    const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { status: r.status, body: await r.json() };
}
const get = p => fetch(BASE + p);
function open(buf, key) {
    const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(-16));
    const plain = Buffer.concat([d.update(buf.subarray(12, -16)), d.final()]);
    return plain.subarray(4, 4 + plain.readUInt32BE(0));
}

// answer(stage) -> list of hands over the stage's video. Returns the submit reply, or null if a pose never matched.
const REAL_CAMERA = { label: 'Integrated Camera', pairs: 300, same: 2 };
async function run(clips, answer, camera = REAL_CAMERA) {
    const { body: c } = await api('/api/challenge', { hand: 'right', source: 'smoke_test' });
    let cur = c.current;
    for (;;) {
        // media: this stage opens, the next is delivered but stays shut, later ones are refused
        const sealed = Buffer.from(await (await get(`/api/media/${c.sessionId}/${cur.idx}`)).arrayBuffer());
        assert.strictEqual(open(sealed, cur.key).subarray(4, 8).toString(), 'ftyp');
        if (cur.idx + 1 < c.totalKeyframes) {
            const next = Buffer.from(await (await get(`/api/media/${c.sessionId}/${cur.idx + 1}`)).arrayBuffer());
            assert.throws(() => open(next, cur.key));
            assert.strictEqual(next.length, sealed.length);
        }
        if (cur.idx + 2 < c.totalKeyframes) assert.strictEqual((await get(`/api/media/${c.sessionId}/${cur.idx + 2}`)).status, 404);

        const hands = answer(clips, cur), lm = hands.at(-1), t0 = Date.now();
        const early = await api('/api/match', { sessionId: c.sessionId, kfIdx: cur.idx, lm });
        if (cur.seconds > .3) assert.strictEqual(early.body.matched, false, 'matched before the video could have ended');
        await sleep(cur.seconds*1000 + 150);
        const frames = hands.map((h, i) => ({ t: hands.length > 1 ? i/(hands.length-1)*cur.seconds*1000 : i, lm: h }));
        while (frames.length < 3) frames.push({ t: frames.length, lm });
        const without = await api('/api/match', { sessionId: c.sessionId, kfIdx: cur.idx, lm }); await sleep(140);
        if (!without.body.matched) return null;
        if (cur.idx > 0) {
            const r = await api('/api/match', { sessionId: c.sessionId, kfIdx: cur.idx, lm }); await sleep(140);
            assert(!r.body.advanced, 'advanced without a recording');
        }
        let r;
        for (let i = 0; i < 5 && !r?.body.advanced; i++) { r = await api('/api/match', { sessionId: c.sessionId, kfIdx: cur.idx, lm, frames }); await sleep(140); }
        assert(r.body.advanced, `stage ${cur.idx} did not advance: ${JSON.stringify(r)}`);
        if (r.body.done) break;
        cur = r.body.next;
    }
    return (await api('/api/submit', { sessionId: c.sessionId, camera })).body;
}
const truth = (clips, s) => clips.get(s.debug.clipId).byMirror[s.mirror];
const follow = (clips, s) => { const d = truth(clips, s); return d.frames.filter((_, i) => d.origIdx[i] >= s.debug.from && d.origIdx[i] <= s.debug.to); };
let held = null;
const still = (clips, s) => { held ??= truth(clips, s).frames[0]; return Array.from({ length: 30 }, () => held); };

// Hand colour that answers the page's colours 150 ms late, against one that ignores them.
function checkLight() {
    const light = cameraCheck.lightSequence(), noise = () => (Math.random()-.5)*.6;
    const hand = lit => Array.from({ length: 100 }, (_, i) => { const t = i*33, c = light.colors[Math.max(0, Math.floor((t-150)/light.stepMs))];
        return { t, rgb: [150, 110, 95].map((v, k) => v*(1 + (lit ? .03*c[k]/255 : 0)) + noise()) }; });
    const lit = cameraCheck.lightResponse(hand(true), light), dead = cameraCheck.lightResponse(hand(false), light);
    console.log('screen light: reacting r', lit.r.toFixed(2), 'not reacting r', dead.r.toFixed(2));
    assert(lit.r > .8 && dead.r < .5);
}

(async () => {
    checkLight();
    const clips = loadClips();
    const proc = spawn(process.execPath, [path.join(__dirname, 'index.cjs'), String(PORT)], { stdio: 'inherit', env: { ...process.env, EXPOSE_SCORES: '1', CHALLENGES_PER_WINDOW: '25' } });
    try {
        for (let i = 0; i < 1200; i++) { try { await get('/'); break; } catch { await sleep(250); } } // first start cuts the video segments
        for (const p of ['/video/custom01.mp4', '/custom01.mp4', '/api/pool-videos', '/lab/', '/pool_manifest.json', '/custom01_landmarks.json', '/server/private_media/custom01_0_41.mp4'])
            assert.strictEqual((await get(p)).status, 404, p);
        const good = await run(clips, follow);
        console.log('true movement:', JSON.stringify(collectOnly ? good.scores : { passed: good.passed, score: good.scores.captcha, motion: good.motion }));
        if (collectOnly) {
            assert(good.logged && !('passed' in good) && !('token' in good));
            console.log('SMOKE TEST (COLLECT_ONLY) PASSED');
            return;
        }
        assert(good.passed);
        assert((await api('/api/consume', { token: good.token })).body.ok);
        assert(!(await api('/api/consume', { token: good.token })).body.ok, 'token was consumable twice');
        const frozen = await run(clips, follow, { ...REAL_CAMERA, same: 290 });
        assert(!frozen.passed && frozen.reason === 'camera_not_live', 'repeated camera picture accepted');
        assert.strictEqual((await api('/api/challenge', { hand: 'left', camera: 'OBS Virtual Camera' })).status, 403);
        const replies = await Promise.all(Array.from({ length: 12 }, () => run(clips, still)));
        console.log('still hand:', replies.map(r => r ? r.passed ? 'PASSED' : r.reason : 'pose_not_matched').join(' '));
        assert(replies.every(r => !r?.passed));
        let limited = 0;
        for (let i = 0; i < 20; i++) limited += (await api('/api/challenge', {})).status === 429;
        assert.strictEqual(limited, 20 - (25 - 15), 'challenge limit');
        const from = async ip => (await fetch(BASE + '/api/challenge', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `1.1.1.1, ${ip}` }, body: '{}' })).status;
        let served = 0;
        for (let i = 0; i < 100; i++) served += (await from('10.0.0.' + i)) === 200;
        assert.strictEqual(served, 75, 'network limit');
        assert.strictEqual(await from('10.0.1.1'), 200, 'other networks are unaffected');
        console.log('SMOKE TEST PASSED');
    } catch (e) { console.error(e); process.exitCode = 1; }
    finally { proc.kill(); }
})();
