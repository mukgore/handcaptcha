'use strict';
// 서버 채점 함수를 그대로 호출한다. 서버는 동작 2개를 잇지만 여기서는 1개로 채점한다.
const s = require('../server/scoring.cjs');
const rows = JSON.parse(require('fs').readFileSync(0, 'utf8')).map(({ id, keyframes, truth, pred }) => {
  const gates = keyframes.map(k => s.isMatch(pred[k], truth[k]));
  const kfs = keyframes.map(k => ({ clipId: id, frameIdx: k, allBaseLm: truth }));
  const segments = keyframes.slice(1).map((k, i) => ({ fromKf: i, toKf: i + 1,
    frames: pred.slice(keyframes[i], k + 1).map(lm => ({ lm })) }));
  const r = s.computeScores(segments, kfs);
  return { id, gates: gates.filter(Boolean).length, score: r.captcha,
    passed: gates.every(Boolean) && r.captcha >= s.THRESHOLD && r.meetsSubmetricFloor };
});
process.stdout.write(JSON.stringify(rows));
