'use strict';
// 개발 동작을 가림 없이 렌더링한다. 가림은 round1.py가 덧씌운다.
// node redblue/render.cjs <새 출력 폴더> <작업자> <작업자 수> [calib|full] [big]
// calib: 어긋남 보정용 참조 동작(시드 101-105)의 키프레임만
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const BIG = process.argv[6] === 'big'; // 큰 동작(gen_big.cjs)
const { generate } = require(BIG ? './gen_big.cjs' : './gen.cjs');
const DEV = BIG ? require('./holdout_big.json').dev_motions : require('./holdout.json').dev_motions.generated;
(async () => {
  const [out, w, n] = [process.argv[2], +process.argv[3], +process.argv[4]];
  const calib = process.argv[5] === 'calib', first = calib ? 101 : 1, count = calib ? 5 : 20;
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../experiments/prod_live_motion/motion.js'), 'utf8') });
  if (!await page.evaluate(() => !!document.createElement('canvas').getContext('webgl'))) throw new Error('WebGL 없음');
  const jobs = DEV.flatMap(p => Array.from({ length: count }, (_, i) => [p, i + first])).filter((_, i) => i % n === w);
  for (const [p, s] of jobs) {
    const clip = generate(p, s), dir = path.join(out, `${p}-${s}`);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'clip.json'), JSON.stringify({ name: p, seed: s, keyframes: clip.keyframes,
      frames: clip.frames.map(f => f.map(q => [q.x, q.y, q.z])) }));
    for (let a = 0; a < clip.frames.length; a += 30) {
      const urls = await page.evaluate(([frames, a]) => {
        const c = document.createElement('canvas');
        return frames.slice(a, a + 30).map((_, i) => { LiveMotion.paint(c, { frames }, (a + i) / 30, false, '3d', 0); return c.toDataURL('image/png'); });
      }, [clip.frames, a]);
      urls.forEach((u, i) => (!calib || clip.keyframes.includes(a + i)) && fs.writeFileSync(path.join(dir, `${String(a + i).padStart(3, '0')}.png`), Buffer.from(u.split(',')[1], 'base64')));
    }
  }
  await browser.close();
})().catch(e => { console.error(e); process.exitCode = 1; });
