// White-box end-to-end smoke test: drives the real HTTP API exactly like the
// browser client does, but is allowed to peek at clips.cjs directly (as the
// test author, not as an external attacker) to supply the *correct* landmark
// at each step, so a full legitimate session can be exercised without a
// camera or MediaPipe. Run: node server/smoke_test.cjs [port]
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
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
    const collectOnly = process.env.COLLECT_ONLY === '1';
    const proc = spawn(process.execPath, [path.join(__dirname, 'index.cjs'), String(PORT)],
        { stdio: 'inherit', env: process.env });
    await sleep(600);
    try {
        const transitionMode = process.env.TRANSITION_MODE === 'smooth' ? 'smooth' : 'crossfade';
        const { body: challenge } = await api('/api/challenge', { hand: 'right', source: 'smoke_test', transitionMode });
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
            const clipId = current.videoFile.replace('.mp4', '').split('/').pop();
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
                // Legacy flow returns matched:true/false per probe; ORACLE_SAFE
                // returns no matched bit at all (advance is dwell-only). Only
                // treat an explicit matched:false (wrong ground truth) as a bug.
                if (m.matched === false) throw new Error('ground-truth submission did not match -- scoring/clip index bug');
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

        if (collectOnly) {
            if (!result.logged) { console.error('FAIL: COLLECT_ONLY submit did not report logged:true'); process.exitCode = 1; return; }
            if ('passed' in result || 'token' in result) {
                console.error('FAIL: COLLECT_ONLY response leaked a pass/fail verdict or token'); process.exitCode = 1; return;
            }
            const recordPath = path.join(__dirname, 'data', 'collected', `${challenge.sessionId}.json`);
            if (!fs.existsSync(recordPath)) { console.error('FAIL: no record written at', recordPath); process.exitCode = 1; return; }
            const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
            if (record.source !== 'smoke_test') { console.error('FAIL: record source mismatch'); process.exitCode = 1; return; }
            if (!Array.isArray(record.stageDurationsMs) || record.stageDurationsMs.length !== challenge.totalKeyframes) {
                console.error('FAIL: stageDurationsMs missing/wrong length'); process.exitCode = 1; return;
            }
            console.log('COLLECT_ONLY record written:', recordPath, '-- stageDurationsMs:', record.stageDurationsMs);
            console.log('SMOKE TEST (COLLECT_ONLY) PASSED');
            return;
        }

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
