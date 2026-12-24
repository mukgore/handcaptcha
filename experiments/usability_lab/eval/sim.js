// Runs inside the page before any page script. Replaces MediaPipe with a scripted
// "synthetic participant" that reacts to what is ON SCREEN (the visible video frame),
// and records what the page shows over time. It is not evidence about real people.
(() => {
  const P = window.__persona, CLIPS = window.__clips;
  const t0 = performance.now();
  const S = window.__rec = { samples: [], events: [], beeps: 0, vibrations: 0 };
  const ev = (name, d) => S.events.push({ t: Math.round(performance.now() - t0), name, ...d });
  window.__ev = ev;
  const osc = window.OscillatorNode && OscillatorNode.prototype.start;
  if (osc) OscillatorNode.prototype.start = function (...a) { S.beeps++; ev('beep'); return osc.apply(this, a); };
  navigator.vibrate = p => { S.vibrations++; return true; };

  // What a screen reader is asked to announce: every change inside a visible live region.
  addEventListener('DOMContentLoaded', () => document.querySelectorAll('[role=status],[aria-live]').forEach(n => {
    let last = n.textContent.trim();
    new MutationObserver(() => {
      const now = n.textContent.trim(), same = now === last; last = now;
      if (now && n.offsetWidth) ev('live', { text: now, same });
    }).observe(n, { childList: true, characterData: true, subtree: true });
  }));

  const el = id => document.getElementById(id);
  const seen = [];                      // what the participant saw, by time
  const frameOf = v => {
    if (!v || !v.src) return null;
    const c = CLIPS[decodeURIComponent(v.src.split('/').pop())];
    if (!c) return null;
    const n = v.currentTime * c.fps;
    let lo = 0; while (lo < c.origIdx.length - 1 && c.origIdx[lo] < n) lo++;
    const mirrored = v.style.transform.includes('-1');
    return P.left && !mirrored ? null : c.frames[lo];
  };
  let pose = null, stage = null, stageAt = 0, lastTick = 0, wasPlaying = false, plays = 0, playStart = 0;
  const wrong = f => f.map((p, i) => i % 4 === 0 && i ? [f[0][0] + (p[1] - f[0][1]) * .5, f[0][1] + .1] : i % 4 === 3 ? [f[0][0] - .12, f[0][1] - .02 * i] : p);
  function participant(now) {
    const v = el('refVideo'), trial = el('screenTrial');
    const performing = trial?.classList.contains('active') && trial.dataset.stage === 'perform';
    const palm = CLIPS['custom01.mp4'].frames[0];
    const playing = performing && v && !v.paused && !v.ended;
    if (playing && !wasPlaying) { plays++; playStart = now; ev('motion_start', { n: plays }); }
    if (!playing && wasPlaying) ev('motion_stop', { n: plays });
    wasPlaying = playing;
    seen.push({ t: now, f: performing ? frameOf(v) : palm });
    while (seen.length > 2 && seen[1].t < now - P.lag) seen.shift();
    let target = seen[0].f || palm;
    if (performing && P.still) target = palm;
    if (performing && P.missFirstMotion && plays === 1) target = wrong(target);
    if (performing && P.wrongFrom !== undefined && plays >= P.wrongFrom) target = wrong(target);
    if (P.far) {                       // moves closer only once the page says so
      if (!S.told && /가까이/.test(document.body.innerText)) { S.told = now; ev('told_closer'); }
      if (!S.told || now - S.told < 1000) return palm.map(p => [.5 + (p[0] - .5) * .22, .5 + (p[1] - .5) * .22]);
    }
    const dt = Math.min(100, now - lastTick); lastTick = now;
    const k = 1 - Math.exp(-dt / (P.tau || 110));
    pose = pose ? pose.map((p, i) => [p[0] + (target[i][0] - p[0]) * k, p[1] + (target[i][1] - p[1]) * k]) : target.map(p => [...p]);
    if (P.loseOnMotion && plays === P.loseOnMotion && playing && now - playStart < P.loseMs) { if (!S.lost) { S.lost = 1; ev('hand_lost'); } return null; }
    if (P.loseOnMotion && S.lost === 1 && now - playStart < P.loseMs) return null;
    if (S.lost === 1 && now - playStart >= P.loseMs) { S.lost = 2; ev('hand_back'); }
    return pose.map(p => [p[0] + (Math.random() - .5) * .004, p[1] + (Math.random() - .5) * .004]);
  }
  // Recorded participant: the coordinates come from a real attempt, by stage and time.
  const rec = P.rec, at = (fr, t) => { let i = 0; while (i < fr.length - 1 && fr[i + 1].t <= t) i++; return i === fr.length - 1 && t > fr[i].t ? fr[Math.max(0, i - (Math.floor(t / 40) % Math.min(6, fr.length)))].lm : fr[i].lm; };
  const started = {}; let lastLm = null;
  function recorded(now) {
    const v = el('refVideo'), performing = el('screenTrial')?.dataset.stage === 'perform', playing = performing && v && !v.paused && !v.ended;
    if (playing && !wasPlaying) { plays++; ev('motion_start', { n: plays }); }
    if (!playing && wasPlaying) ev('motion_stop', { n: plays });
    wasPlaying = playing;
    if (!performing) { // before the task: the settled opening pose, with its own tremor
      const open = rec.first.filter(f => f.lm).slice(-12);
      const u = Math.floor(now / 40) % (2 * open.length);
      return lastLm = open[u < open.length ? u : 2 * open.length - 1 - u].lm;
    }
    const key = phase === 'matching' ? 'first' : phase === 'recording' ? kfIdx - 1 : null;
    if (key === null) return lastLm;
    if (!(key in started)) { started[key] = now; ev('stage', { key }); }
    const lm = at(key === 'first' ? rec.first : rec.segments[key], now - started[key]);
    if (lm) lastLm = lm;
    return lm;
  }
  // Recordings are in display coordinates; undo a mirrored preview so the palm faces the camera.
  const turn = rec && (() => { const l = rec.first.find(f => f.lm).lm, z = (l[5][0] - l[0][0]) * (l[17][1] - l[0][1]) - (l[5][1] - l[0][1]) * (l[17][0] - l[0][0]); return (rec.side === 'right' ? -z : z) < 0; })();
  let first = null;
  window.Hands = class {
    setOptions() {} onResults(f) { this.f = f; } async initialize() { if (P.modelMs) await new Promise(r => setTimeout(r, P.modelMs)); ev('model_ready'); }
    async send() {
      await new Promise(r => setTimeout(r, 34));
      const now = performance.now(); first ??= now;
      let lm = now - first < (P.showHandAfter || 600) ? null : rec ? recorded(now) : participant(now);
      const back = lm && P.backMs && now - first < P.backMs + 600;
      if (lm && !S.shown) { S.shown = 1; ev('hand_shown'); }
      if (lm && P.backMs && !back && !S.turned) { S.turned = 1; ev('turned_palm'); }
      // Raw (unmirrored) right hand: the clips show the mirror view, so flip x. A back-of-hand is the other flip.
      const pts = rec ? lm?.map(p => ({ x: turn ? 1 - p[0] : p[0], y: p[1], z: p[2] })) : lm?.map(p => ({ x: !!back !== !!P.left ? p[0] : 1 - p[0], y: p[1], z: 0 }));
      if (pts && P.jump && wasPlaying && plays % 2 === 0) pts.forEach(p => { p.x = p.x * .4 + (p.x > .5 ? 0 : .6); p.y = p.y * .4; }); // the tracker leaps elsewhere, on every try
      const hands = pts ? [pts] : [], labels = pts ? [{ label: P.left ? 'Right' : 'Left', score: .98 }] : [];
      if (pts && P.second) { // a smaller hand of someone else, at the other side
        const q = CLIPS['custom01.mp4'].frames[0];
        hands.unshift(q.map(p => ({ x: .1 + (1 - p[0]) * .3, y: .6 + p[1] * .3, z: 0 }))); labels.unshift({ label: 'Left', score: .98 });
      }
      window.__own = pts;
      this.f({ multiHandLandmarks: hands, multiHandedness: labels });
    }
  };

  // Screen recorder: visible instruction text and where it is.
  const vis = n => { if (!n) return null; const r = n.getBoundingClientRect(), c = getComputedStyle(n); return r.width && r.height && c.visibility !== 'hidden' && +c.opacity > .05 ? r : null; };
  const leafTexts = () => {
    const out = [];
    const screen = document.querySelector('.screen.active,.trial-container.active'); if (!screen) return out;
    const w = document.createTreeWalker(screen, NodeFilter.SHOW_TEXT);
    for (let n; n = w.nextNode();) {
      const s = n.textContent.trim(), p = n.parentElement; if (!s || p.closest('svg,script,style,.lab-sr')) continue;
      const r = vis(p); if (!r) continue;
      out.push({ s, live: !!p.closest('h1,[role=status],[data-cue]'), y: Math.round(r.top), h: Math.round(r.height), size: parseFloat(getComputedStyle(p).fontSize) });
    }
    return out;
  };
  let last = '';
  setInterval(() => {
    const trial = el('screenTrial'), active = document.querySelector('.screen.active,.trial-container.active')?.id;
    const v = el('refVideo');
    const texts = leafTexts();
    const o = { active, stage: trial?.dataset.stage, moving: !!(v && !v.paused && trial?.dataset.stage === 'perform' && active === 'screenTrial'),
      progress: +(el('kfProgress')?.getAttribute('aria-valuenow') || 0), texts,
      actions: [...document.querySelectorAll('button')].filter(b => vis(b) && !b.disabled && !b.closest('header,dialog')).map(b => b.textContent.trim()) };
    const key = JSON.stringify([o.active, o.stage, o.moving, o.progress, texts.map(t => t.s), o.actions]);
    if (key !== last) { last = key; S.samples.push({ t: Math.round(performance.now() - t0), ...o }); }
  }, 40);
})();
