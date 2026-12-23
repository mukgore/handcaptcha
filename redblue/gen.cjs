'use strict';
// 원본 motion.js를 고치지 않고 패턴과 시드를 지정해 생성한다. 보류 패턴은 거부한다.
const fs = require('fs'), path = require('path'), vm = require('vm');
const held = require('./holdout.json').holdout_motions.generated;
const file = path.join(__dirname, '../experiments/prod_live_motion/motion.js');
const marker = 'return { createChallenge,';
const src = fs.readFileSync(file, 'utf8');
if (src.split(marker).length !== 2) throw new Error('motion.js 구조가 바뀜');
const ctx = { module: { exports: {} }, console };
vm.runInNewContext(src.replace(marker, 'return { makeClip, MOTIONS, createChallenge,'), ctx);
const M = ctx.module.exports;

function rng(seed) { // mulberry32
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function generate(name, seed, final = false) {
  if (!final && (held.includes(name) || seed > 1000)) throw new Error(`보류 항목: ${name} ${seed}`);
  const index = M.MOTIONS.findIndex(m => m.name === name);
  if (index < 0) throw new Error(`없는 패턴: ${name}`);
  const random = rng(seed * 7919 + index);
  // 원본은 8회 뒤 다른 패턴으로 넘어간다. 여기서는 패턴별 20개를 채우려고 횟수만 늘린다.
  for (let i = 0; i < 200; i++) { const clip = M.makeClip(M.MOTIONS[index], random); if (clip) return clip; }
  throw new Error(`생성 실패: ${name} ${seed}`);
}
module.exports = { generate, rng, mask: M.mask };
