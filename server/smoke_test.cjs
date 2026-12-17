// White-box end-to-end smoke test: drives the real HTTP API exactly like the
// browser client does, but is allowed to peek at clips.cjs directly (as the
// test author, not as an external attacker) to supply the *correct* landmark
// at each step, so a full legitimate session can be exercised without a
// camera or MediaPipe. Run: node server/smoke_test.cjs [port]
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const { loadClips } = require('./clips.cjs');

const PORT = Number(process.argv[2] || 8774);
const BASE = `http://127.0.0.1:${PORT}`;

async function api(p, body) {
    const r = await fetch(BASE + p, { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body||{}) });
    return { status: r.status, body: await r.json() };
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function main() {
    const clips = loadClips(); // same data the server itself loads; used only to feed correct answers
    const proc = spawn(process.execPath, [path.join(__dirname, 'index.cjs'), String(PORT)], { stdio: 'inherit' });
    await sleep(600);
    try {
        const { body: challenge } = await api('/api/challenge', { hand: 'right' });
        console.log('challenge:', challenge.sessionId, 'totalKeyframes=', challenge.totalKeyframes);
        let current = challenge.current;
        let kfIdx = 0;
        const segments = [];
        let steps = 0;
        let lastClipId = null, posInClip = -1;
        let prev = null; // {clipId, mirror, frameIdx} of the previous stage, for building the true base-segment slice
        while (true) {
            // Resolve this stage's target exactly once per stage (not per
            // poll retry) -- `current` only changes once we actually advance.
            const clipId = current.videoFile.replace('.mp4', '');
            posInClip = (clipId === lastClipId) ? posInClip + 1 : 0;
            lastClipId = clipId;
            const clip = clips.get(clipId);
            const frameIdx = clip.keyframeIdxs[posInClip];
            const target = clip.byMirror[current.mirror].frames[frameIdx];

            let advanced = false, m = null;
            while (!advanced) {
                steps++;
                if (steps > 400) throw new Error('too many steps -- probable index bug');
                const resp = await api('/api/match', { sessionId: challenge.sessionId, kfIdx, lm: target.map(([x,y]) => [x,y,0]) });
                if (resp.status === 429) { await sleep(140); continue; }
                if (resp.status !== 200) throw new Error('match http ' + resp.status);
                m = resp.body;
                if (!m.matched) throw new Error('ground-truth submission did not match -- scoring/clip index bug');
                if (m.advanced) advanced = true; else await sleep(140); // holding, poll again
            }

            if (prev) {
                // Feed the *true* base trajectory between the two stages as the
                // "recorded camera input" -- this is the strongest possible
                // (ground-truth) attacker/human, used here just to prove the
                // wiring is correct end to end, not to approximate a realistic
                // attacker (that's attack-harness/'s job).
                const prevClip = clips.get(prev.clipId);
                const prevFrames = prevClip.byMirror[prev.mirror].frames;
                const curFrames_ = clip.byMirror[current.mirror].frames;
                const baseSeg = (prev.clipId === clipId)
                    ? curFrames_.slice(prev.frameIdx, frameIdx+1)
                    : [...prevFrames.slice(prev.frameIdx), ...curFrames_.slice(0, frameIdx+1)];
                const frames = baseSeg.map((lm, i) => ({ t: i*33, lm: lm.map(([x,y]) => [x,y,0]) }));
                segments.push({ fromKf: kfIdx-1, toKf: kfIdx, frames });
            }
            prev = { clipId, mirror: current.mirror, frameIdx };
            if (m.done) break;
            kfIdx++;
            current = m.next;
        }
        const { body: result } = await api('/api/submit', { sessionId: challenge.sessionId, segments });
        console.log('submit result:', JSON.stringify(result, null, 2));
        if (!result.passed) { console.error('FAIL: ground-truth replay through the real API did not pass'); process.exitCode = 1; return; }
        const { body: consumed } = await api('/api/consume', { token: result.token });
        console.log('consume:', consumed);
        const { body: reuse } = await api('/api/consume', { token: result.token });
        console.log('reuse (should fail):', reuse);
        if (reuse.ok) { console.error('FAIL: token was consumable twice'); process.exitCode = 1; return; }
        console.log('SMOKE TEST PASSED');
    } finally {
        proc.kill();
    }
}

// This test only has the PUBLIC descriptor's `videoFile`, not frameIdx (by
// design). It reconstructs which of the clip's own keyframeIdxs we're on by
// resetting a position counter whenever the revealed clip changes, which
// works because buildKeyframes() appends a clip's keyframeIdxs contiguously.
// This is test-only bookkeeping, not something a real client/attacker can
// derive from the API responses.

main().catch(e => { console.error(e); process.exitCode = 1; });
