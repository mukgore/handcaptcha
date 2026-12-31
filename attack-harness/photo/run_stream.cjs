// Plays landmark streams (photo_attack.py output) against a running server, in
// real time, following the same steps as the browser client.
//   node attack-harness/photo/run_stream.cjs BASE STREAM_DIR SESSIONS_PER_STREAM OUT.jsonl [parallel=120]
'use strict';
const fs = require('fs'), path = require('path');
const [,, BASE, DIR, PER, OUT, PAR = 120] = process.argv;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function post(p, b) {
    const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b), signal: AbortSignal.timeout(30000) });
    return { status: r.status, body: await r.json() };
}
async function session(S) {
    const n = S.frames.length, off = Math.floor(Math.random()*n), T0 = Date.now();
    const at = ms => { let i = (off + Math.floor((ms-T0)/1000*S.fps)) % (2*n); if (i >= n) i = 2*n-1-i; return S.frames[i]; };
    const c = (await post('/api/challenge', { hand: Math.random() < .5 ? 'left' : 'right', transitionMode: 'smooth', source: 'attack_photo_' + S.kind })).body;
    const out = { kind: S.kind, photo: S.photo, seed: S.seed, clips: [c.current.videoFile] };
    let cur = c.current, k = 0; const segments = [];
    async function hold(frames, rec) { // one poll every 200 ms, 30 s per pose
        for (let i = 0; i < 150; i++) {
            const t = Date.now();
            if (frames) for (let z = 5; z >= 0; z--) if (t-z*33 > rec) frames.push({ t: t-z*33-rec, lm: at(t-z*33) });
            const lm = at(t);
            if (lm) {
                const r = await post('/api/match', { sessionId: c.sessionId, kfIdx: k, lm });
                if (r.body.advanced) return r.body;
                if (r.status === 404 || r.body.reason === 'attempt_cap') return null;
            }
            await sleep(200 - Math.min(150, Date.now()-t));
        }
        return null;
    }
    let r = await hold();
    while (r && !r.done) {
        const prev = cur; cur = r.next; k++;
        const rec = Date.now(), frames = [];
        if (cur.videoFile === prev.videoFile) {
            const d = (cur.time-prev.time)*1000;
            await sleep(d);
            for (let t = 33; t < d; t += 33) frames.push({ t, lm: at(rec+t) });
        } else out.clips.push(cur.videoFile);
        r = await hold(frames, rec + (frames.at(-1)?.t || 0));
        segments.push({ fromKf: k-1, toKf: k, frames });
    }
    if (!r) return { ...out, passed: false, reason: 'pose_not_matched', stage: k };
    const s = (await post('/api/submit', { sessionId: c.sessionId, segments })).body;
    return { ...out, passed: !!s.passed, token: !!s.token, reason: s.reason, score: s.scores?.captcha, motion: s.motion };
}
(async () => {
    const jobs = [];
    for (const f of fs.readdirSync(DIR).filter(f => f.endsWith('.json'))) { const S = JSON.parse(fs.readFileSync(path.join(DIR, f))); for (let i = 0; i < +PER; i++) jobs.push(S); }
    jobs.sort(() => Math.random()-.5);
    const res = [];
    await Promise.all(Array.from({ length: Math.min(+PAR, jobs.length) }, async (_, i) => {
        await sleep(i*20);
        while (jobs.length) { const j = jobs.pop(); let r; try { r = await session(j); } catch (e) { r = { kind: j.kind, error: String(e) }; } res.push(r); fs.appendFileSync(OUT, JSON.stringify(r)+'\n'); }
    }));
    const by = {};
    for (const r of res) { const b = by[r.kind] ??= { n: 0, passed: 0, scoreOnly: 0, error: 0 }; b.n++; b.passed += r.passed ? 1 : 0; b.error += r.error ? 1 : 0; b.scoreOnly += r.passed || r.reason === 'motion_not_followed' ? 1 : 0; }
    console.table(by); // scoreOnly: would have passed before the motion gate
})();
