// Turns downloaded result files into scripted participants that move like the recorded hand.
//   node experiments/usability_lab/eval/recordings.cjs OUT.json FILE...
// The output holds hand coordinates of real people: keep it out of git.
'use strict';
const fs = require('fs'), path = require('path');
const s = require('../../../server/scoring.cjs'), { loadClips } = require('../../../server/clips.cjs'), { findBestSplice } = require('../../../server/transitions.cjs');
const clips = [...loadClips().values()];
function pairOf(d) {
    if (d.keyframes) return [...new Set(d.keyframes.map(k => k.clip))];
    // Server-verified files do not name their clips: find the pair that reproduces the score.
    const m = d.selectedHand !== 'right'; let best = null;
    for (const a of clips) for (const b of clips) if (a !== b) {
        const A = a.byMirror[m].frames, B = b.byMirror[m].frames, ai = [...a.keyframeIdxs], bi = [...b.keyframeIdxs], q = findBestSplice(A, B);
        if (q && q.idxA > ai.at(-2) && q.idxB < bi[1]) { ai[ai.length - 1] = q.idxA; bi[0] = q.idxB; }
        const k = [...ai.map(i => ({ clipId: a.clipId, allBaseLm: A, frameIdx: i })), ...bi.map(i => ({ clipId: b.clipId, allBaseLm: B, frameIdx: i }))];
        const e = Math.abs(s.computeScores(d.segments, k).captcha - d.result.scores.captcha);
        if (!best || e < best.e) best = { e, pair: [a.clipId, b.clipId] };
    }
    if (best.e > 1e-6) throw new Error('clips not identified');
    return best.pair;
}
const [out, ...files] = process.argv.slice(2);
const round = f => ({ t: Math.round(f.t), lm: f.lm && f.lm.map(p => p.map(v => +v.toFixed(4))) });
fs.writeFileSync(out, JSON.stringify(files.map(f => {
    const d = JSON.parse(fs.readFileSync(f, 'utf8')), side = d.selectedHand || d.experimentInfo.selectedHand;
    const log = d.sessionLog.filter(x => x.phase === 'matching'), t0 = log[0].t;
    // Only what led up to the first match; the older client logs "matching" again later.
    let first = log.filter((x, i) => !i || x.t - log[i - 1].t < 500);
    // Keep the settled part: whatever happened before the hand came to rest is preparation.
    const mid = l => { const x = l.map(p => p[0]), y = l.map(p => p[1]); return [(Math.min(...x) + Math.max(...x)) / 2, (Math.min(...y) + Math.max(...y)) / 2]; };
    let cut = 0;
    for (let i = 1, last = first[0]; i < first.length; i++) {
        if (!first[i].lm) { cut = i + 1; continue; }
        if (last.lm && Math.hypot(...mid(first[i].lm).map((v, k) => v - mid(last.lm)[k])) > .15) cut = i;
        last = first[i];
    }
    if (cut < first.length) first = first.slice(cut);
    const base = first[0].t; first = first.map(x => ({ t: x.t - base + t0, lm: x.lm }));
    return { id: path.basename(f).slice(0, 8), side, pair: pairOf(d), first: first.map(x => round({ t: x.t - t0, lm: x.lm })), segments: d.segments.map(g => g.frames.map(round)),
        recorded: { score: (d.result?.scores || d.scores).captcha, seconds: (d.sessionLog.at(-1).t - t0) / 1000 } };
})));
