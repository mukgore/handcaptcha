'use strict';
// 공격자용 참조 동작: 개발 패턴, 시드 101-140 (평가 동작 1-20과 겹치지 않음). 좌표만 낸다.
const { generate } = require('./gen.cjs');
const out = [];
for (const name of require('./holdout.json').dev_motions.generated)
  for (let seed = 101; seed <= 140; seed++) {
    const c = generate(name, seed);
    out.push({ name, seed, keyframes: c.keyframes, frames: c.frames.map(f => f.map(p => [p.x, p.y])) });
  }
process.stdout.write(JSON.stringify(out));
