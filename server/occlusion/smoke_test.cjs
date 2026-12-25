// 실제 HTTP API로 처음부터 끝까지 확인한다. 같은 프로세스라서 정답을 들여다볼 수 있다(점검용).
// 실행: node server/occlusion/smoke_test.cjs
'use strict';
const assert = require('assert');
const { server, sessions } = require('./serve.cjs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let base;
const api = async (p, body) => { const r = await fetch(base + p, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, text: await r.clone().text(), body: await r.json() }; };

// answer(정답 프레임들, f) → 제출할 손, delay: 화면보다 늦게 보내는 정도(ms)
async function attempt(mode, answer, delay = 0) {
    const c = await api('/api/challenge', { mode, thumbRight: true }), id = c.body.sessionId, seen = [c.text];
    const early = await fetch(`${base}/api/stream?session=${id}`);
    assert.equal(early.status, 409, '시작 자세 확인 전에는 화면을 주지 않는다'); await early.text();
    for (;;) {
        const { round } = sessions.get(id);
        for (let ok = false; !ok; await sleep(130)) ok = (await api('/api/match', { sessionId: id, lm: round.startPose })).body.advanced;
        const res = await fetch(`${base}/api/stream?session=${id}`), t0 = Date.now(), sends = []; let count = 0, buf = '';
        for await (const chunk of res.body) {
            buf += Buffer.from(chunk);
            const events = buf.split('\n\n'); buf = events.pop();
            for (const e of events.filter(x => x.startsWith('data'))) {
                const { f } = JSON.parse(e.slice(6)); count++;
                assert(Date.now() - t0 > f * 1000 / 15 - 80, `화면 ${f}이 예정보다 일찍 나왔다`);
                sends.push(sleep(delay).then(() => api('/api/track', { sessionId: id, samples: [{ t: f * 1000 / 15, lm: answer(round.frames, f) }] })));
            }
        }
        assert.equal(count, round.frames.length);
        assert.notEqual((await fetch(`${base}/api/stream?session=${id}`)).status, 200, '같은 문제를 두 번 볼 수 없다');
        await Promise.all(sends); await sleep(150);
        const done = await api('/api/finish', { sessionId: id }); if (!done.body.done) seen.push(done.text);
        assert.equal(done.status, 200, done.text);
        assert(!/"frames":\[|"(blackout|startPose|lm|answer|circles|review)":/.test(seen.join('')), '정답이 응답에 들어 있다');
        if (done.body.done) {
            assert(done.body.review.length === 2 && done.body.review.every(v => v.answer.length === c.body.frames), '끝난 뒤에는 정답을 돌려준다');
            return done.body;
        }
    }
}
const unit = P => P.map(p => [p[0] / 80, p[1] / 80]);
(async () => {
    await new Promise(r => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`;
    for (const mode of ['dots', 'gray']) {
        const [truth, still, late] = await Promise.all([attempt(mode, (F, f) => unit(F[f])), attempt(mode, F => unit(F[0])), attempt(mode, (F, f) => unit(F[f]), 1500)]);
            const brief = r => r.rounds.map(x => x.score === null ? null : +x.score.toFixed(3));
        console.log(mode, '정답', brief(truth), '정지', brief(still), '1.5초 늦은 정답', brief(late));
        assert(truth.passed && truth.token); assert(!still.passed && !still.token); assert(!late.passed && late.rounds.every(x => x.late > 50));
        assert.equal((await api('/api/consume', { token: truth.token })).status, 200); assert.equal((await api('/api/consume', { token: truth.token })).status, 403);
    }
    const id = (await api('/api/challenge', {})).body.sessionId;
    assert.equal((await api('/api/finish', { sessionId: id })).status, 409); assert.equal((await api('/api/track', { sessionId: 'x' })).status, 404);
    for (const p of ['/', '/gray']) assert.equal((await fetch(base + p)).status, 200);
    for (const p of ['/server/occlusion/motion.cjs', '/custom01.mp4', '/../package.json']) assert.equal((await fetch(base + p)).status, 404);
    console.log('SMOKE TEST PASSED'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
