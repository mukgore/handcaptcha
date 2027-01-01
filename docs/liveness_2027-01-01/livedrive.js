'use strict';
const { spawn } = require('child_process');
const path = require('path');
const { loadClips } = require('./server/clips.cjs');
const liveness = require('./server/liveness.cjs');

const PORT = Number(process.argv[2] || 8833), BASE = `http://127.0.0.1:${PORT}`;
const N = Number(process.argv[3] || 12);
const MODE = process.argv[4] || 'both';
const J=()=> (Math.random()-0.5);
const jit=(lm,amp)=>{const dx=J()*amp,dy=J()*amp;return lm.map(p=>[p[0]+dx,p[1]+dy]);};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = async (p, b) => { const r = await fetch(BASE+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})}); return {status:r.status, body:await r.json()}; };
const get = p => fetch(BASE+p);
const REAL_CAMERA = { label:'Integrated Camera', pairs:300, same:2 };
const truth = (clips,s)=>clips.get(s.debug.clipId).byMirror[s.mirror];
const follow = (clips,s)=>{const d=truth(clips,s);return d.frames.filter((_,i)=>d.origIdx[i]>=s.debug.from && d.origIdx[i]<=s.debug.to);};

function withFreeze(hands, seconds, startFrac){
  const n=hands.length; if(n<8) return hands;
  const durFrac = liveness.FREEZE_DUR_MS/(seconds*1000);
  const a=Math.max(2,Math.floor(startFrac*n));
  const b=Math.min(n-3, a+Math.max(4,Math.ceil(durFrac*n)));
  if(b<=a) return hands;
  const held=hands[a], out=hands.map(h=>jit(h,0.0015));
  for(let i=a;i<b;i++) out[i]=jit(held,0.0002);
  return out;
}

async function trial(clips, mode){
  const { body:c } = await api('/api/challenge',{hand:'right',source:'live_'+mode});
  const fz=c.freeze; let cur=c.current;
  for(;;){
    const sealedR = await get(`/api/media/${c.sessionId}/${cur.idx}`); await sealedR.arrayBuffer();
    let hands = follow(clips,cur);
    if(mode==='live' && fz && cur.idx===fz.segIdx+1) hands=withFreeze(hands,cur.seconds,fz.startFrac);
    else hands=hands.map(h=>jit(h,0.0015));
    const lm=hands.at(-1);
    await api('/api/match',{sessionId:c.sessionId,kfIdx:cur.idx,lm});
    await sleep(cur.seconds*1000+150);
    const frames=hands.map((h,i)=>({t:hands.length>1?i/(hands.length-1)*cur.seconds*1000:i, lm:h}));
    while(frames.length<3) frames.push({t:frames.length,lm});
    const without=await api('/api/match',{sessionId:c.sessionId,kfIdx:cur.idx,lm}); await sleep(120);
    if(!without.body.matched) return {pose_not_matched:true};
    let r; for(let i=0;i<6 && !r?.body.advanced;i++){ r=await api('/api/match',{sessionId:c.sessionId,kfIdx:cur.idx,lm,frames}); await sleep(120);} 
    if(!r?.body.advanced) return {stuck:true, idx:cur.idx};
    if(r.body.done) break; cur=r.body.next;
  }
  return (await api('/api/submit',{sessionId:c.sessionId,camera:REAL_CAMERA})).body;
}

(async()=>{
  const clips=loadClips();
  const proc=spawn(process.execPath,[path.join(__dirname,'server/index.cjs'),String(PORT)],
    {stdio:'ignore', env:{...process.env, EXPOSE_SCORES:'1', LIVENESS_FREEZE:'enforce', CHALLENGES_PER_WINDOW:'200'}});
  try{
    for(let i=0;i<1600;i++){ try{ await get('/'); break; }catch{ await sleep(250);} }
    await sleep(500);
    for(const mode of (MODE==='both'?['replay','live']:[MODE])){
      let pass=0; const reasons={}; const ratios=[]; let motionFail=0, handFail=0, scoreFail=0;
      for(let k=0;k<N;k++){
        const b=await trial(clips,mode);
        if(b.pose_not_matched||b.stuck){ reasons['drive_'+(b.stuck?'stuck':'nomatch')]=(reasons['drive_'+(b.stuck?'stuck':'nomatch')]||0)+1; continue; }
        if(b.passed) pass++; else reasons[b.reason]=(reasons[b.reason]||0)+1;
        if(b.live&&Number.isFinite(b.live.ratio)) ratios.push(b.live.ratio);
        if(b.motion&&!b.motion.ok) motionFail++; if(b.hand&&!b.hand.ok) handFail++; if(b.scoreOk===false) scoreFail++;
      }
      ratios.sort((a,b)=>a-b);
      const med=ratios.length?ratios[ratios.length>>1].toFixed(2):'-';
      console.log(`[${mode}] passed ${pass}/${N} | reasons ${JSON.stringify(reasons)} | live.ratio med ${med} | motionFail ${motionFail} handFail ${handFail} scoreFail ${scoreFail}`);
    }
  } finally { proc.kill(); }
})();
