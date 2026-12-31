// False-rejection check on real participants' result files (hand_captcha_*.json
// from hand_captcha_prod.html). Prints counts and quantiles only; the files hold
// real people's hand coordinates and must stay out of git.
//   ANSWERS_DIR=... node attack-harness/photo/eval_humans.cjs DIR
'use strict';
const fs = require('fs'), path = require('path');
const { loadClips } = require('../../server/clips.cjs'), scoring = require('../../server/scoring.cjs'), gate = require('../../server/motion_gate.cjs'), hand = require('../../server/hand_check.cjs');
const clips = loadClips(), rows = [];
let reproduced = 0;
for (const f of fs.readdirSync(process.argv[2]).filter(f => f.endsWith('.json'))) {
    const d = JSON.parse(fs.readFileSync(path.join(process.argv[2], f), 'utf8'));
    const k = d.keyframes.map(x => ({ clipId: x.clip, frameIdx: x.frameIdx, allBaseLm: clips.get(x.clip).byMirror.false.frames }));
    const s = scoring.computeScores(d.segments, k), m = gate.evaluate(d.segments, k, clips);
    if (Math.abs(s.captcha - d.scores.captcha) < 1e-6) reproduced++;
    rows.push({ score: s.captcha >= scoring.THRESHOLD && s.meetsSubmetricFloor, m, h: hand.evaluate(d.segments) });
}
const q = k => { const v = rows.map(r => r.m[k]).sort((a, b) => a-b); return [0, .25, .5, .75, 1].map(p => +v[Math.round(p*(v.length-1))].toFixed(2)); };
console.log({ participants: rows.length, scoreReproduced: reproduced, passedScoreOnly: rows.filter(r => r.score).length,
    passedMotionGate: rows.filter(r => r.m.ok).length, passedHandCheck: rows.filter(r => r.h.ok).length, passedAll: rows.filter(r => r.score && r.m.ok && r.h.ok).length,
    'r[min,q1,med,q3,max]': q('r'), gain: q('gain'), margin: q('margin') });
