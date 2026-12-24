'use strict';
// 큰 생성 동작. 원본 motion.js 파일은 고치지 않고 손 모형, 투영, 가림 검사를 불러 쓴다.
// 다른 점: 네 손가락을 주먹 쥘 만큼 굽히고, 키프레임마다 손가락별 굽힘을 따로 뽑는다.
const fs = require('fs'), path = require('path'), vm = require('vm');
const CONFIG = require('./holdout_big.json');
const { rng } = require('./gen.cjs');
const marker = 'return { createChallenge,';
const src = fs.readFileSync(path.join(__dirname, '../experiments/prod_live_motion/motion.js'), 'utf8');
if (src.split(marker).length !== 2) throw new Error('motion.js 구조가 바뀜');
const ctx = { module: { exports: {} }, console };
vm.runInNewContext(src.replace(marker, 'return { FINGERS, MASK, HAND_SCALE, pose, createChallenge,'), ctx);
const { FINGERS, MASK, HAND_SCALE, pose } = ctx.module.exports;
for (const f of FINGERS.slice(1)) f.flexion = [70, 95, 55]; // 도. 굽힘 1 = 손끝이 손바닥 쪽으로 접힘 (임의로 정한 값)
const GROUPS = { 'index-middle': [1, 2], 'ring-pinky': [3, 4], 'index-middle-ring': [1, 2, 3], 'middle-ring-pinky': [2, 3, 4] };
const TIPS = [4, 8, 12, 16, 20], rad = d => d * Math.PI / 180;
const STRAIGHT = .15, CLEAR = 5; // 편 자세(손끝이 원에서 가장 멀리 나오는 굽힘), 보인다고 치는 최소 돌출 px(원본은 9)

const distance = p => Math.hypot(p.x - MASK.x, p.y - MASK.y), inside = p => distance(p) <= MASK.r;
const maskPasses = p => [9, 10].every(i => distance(p[i]) + FINGERS[2].width * HAND_SCALE + 2 <= MASK.r) &&
  TIPS.filter(i => distance(p[i]) >= MASK.r + CLEAR).length >= 2 && p.every(q => q.x >= 16 && q.x <= 496 && q.y >= 16 && q.y <= 404);

function make(group, random) {
  const between = (a, b) => a + (b - a) * random();
  const pick = () => [0, .5, 1][Math.floor(random() * 3)];
  const poses = Array.from({ length: 4 }, () => {
    const level = [between(0, .3), 0, 0, 0, 0];
    for (const f of group) level[f] = STRAIGHT + (1 - STRAIGHT) * Math.min(1, Math.max(0, pick() + between(-.08, .08)));
    for (let f = 1; f < 5; f++) if (!group.includes(f)) { // 옆 손가락이 접히면 조금 따라 굽는다
      const near = Math.max(...group.map(g => Math.abs(g - f) === 1 ? level[g] : 0));
      level[f] = STRAIGHT + between(0, .1) * near;
    }
    return { flex: level, fan: rad(between(4, 10)), yaw: rad(between(-4, 4)), pitch: rad(between(1, 7)) };
  });
  const biggest = i => Math.max(...group.map(f => Math.abs(poses[i].flex[f] - poses[i - 1].flex[f])));
  if (![1, 2, 3].every(i => biggest(i) >= .4)) return null; // 구간마다 뚜렷한 움직임
  const keyframes = [0];
  for (let i = 1; i < 4; i++) keyframes.push(keyframes[i - 1] + Math.round(between(43, 56)));
  const frames = Array.from({ length: keyframes[3] + 1 }, (_, t) => {
    const k = t < keyframes[1] ? 0 : t < keyframes[2] ? 1 : 2, a = poses[k], b = poses[k + 1];
    const u = (t - keyframes[k]) / (keyframes[k + 1] - keyframes[k]), e = u ** 3 * (10 + u * (-15 + 6 * u));
    const mix = (x, y) => x + (y - x) * e;
    return pose({ flex: a.flex.map((v, f) => mix(v, b.flex[f])), fan: mix(a.fan, b.fan), yaw: mix(a.yaw, b.yaw), pitch: mix(a.pitch, b.pitch) });
  });
  // 원본과 같은 가림 검사(중지 첫 마디 가림, 손끝 2개 이상 보임, 화면 안) + 굽히는 손가락의 손끝이 모두 한 번은 원 안으로 들어감
  const hides = group.every(f => frames.some(p => inside(p[TIPS[f]])));
  return frames.every(maskPasses) && hides ? { frames, keyframes } : null;
}
function generate(name, seed, final = false) {
  if (!final && (name === CONFIG.holdout_motion || seed > 1000)) throw new Error(`보류 항목: ${name} ${seed}`);
  if (!GROUPS[name]) throw new Error(`없는 패턴: ${name}`);
  const random = rng(seed * 7919 + 100 + Object.keys(GROUPS).indexOf(name));
  for (let i = 0; i < 5000; i++) { const c = make(GROUPS[name], random); if (c) return { ...c, tries: i + 1 }; }
  throw new Error(`생성 실패: ${name} ${seed}`);
}
module.exports = { generate };
if (require.main === module) { // node gen_big.cjs <첫 시드> <끝 시드>  -> 개발 동작 좌표(JSON)
  const [a, b] = process.argv.slice(2).map(Number), out = [];
  for (const name of CONFIG.dev_motions) for (let seed = a; seed <= b; seed++) {
    const c = generate(name, seed);
    out.push({ name, seed, tries: c.tries, keyframes: c.keyframes, frames: c.frames.map(f => f.map(p => [p.x, p.y])) });
  }
  process.stdout.write(JSON.stringify(out));
}
