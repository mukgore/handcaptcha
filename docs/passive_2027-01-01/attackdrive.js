'use strict';
// Graded attacks vs the PASSIVE-hardened security server (no active freeze).
// modes: still | interp | copy | copyvar
const { spawn } = require('child_process');
const path = require('path');
const { loadClips } = require('./server/clips.cjs');
const PORT=Number(process.argv[2]||8870), BASE=`http://127.0.0.1:${PORT}`, N=Number(process.argv[3]||8), MODE=process.argv[4]||'copy';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const api=async(p,b)=>{const r=await fetch(BASE+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})});return{status:r.status,body:await r.json()};};
const get=p=>fetch(BASE+p);
const REAL_CAMERA={label:'Integrated Camera',pairs:300,same:2};
const truth=(c,s)=>c.get(s.debug.clipId).byMirror[s.mirror];
const follow=(c,s)=>{const d=truth(c,s);return d.frames.filter((_,i)=>d.origIdx[i]>=s.debug.from&&d.origIdx[i]<=s.debug.to);};
let held=null; const still=(c,s)=>{held??=truth(c,s).frames[0];return Array.from({length:30},()=>held);};
function smoothstep(t){return t*t*(3-2*t);}
function interp(hands,nKf){const n=hands.length;if(n<6)return hands;const idx=Array.from({length:nKf},(_,i)=>Math.round(i*(n-1)/(nKf-1)));const out=[];for(let i=0;i<n;i++){let s=0;while(s<idx.length-2&&idx[s+1]<i)s++;const a=idx[s],b=idx[s+1],u=b>a?smoothstep((i-a)/(b-a)):0;out.push(hands[a].map((p,k)=>[p[0]+(hands[b][k][0]-p[0])*u,p[1]+(hands[b][k][1]-p[1])*u]));}return out;}
const J=()=>Math.random()-0.5;
function copyvar(hands){ // full real copy + tiny correlated jitter + small time-warp (evade fingerprint, keep micro-motion)
  let h=hands.map(lm=>{const dx=J()*0.002,dy=J()*0.002,sc=1+J()*0.01;return lm.map(p=>[p[0]*sc+dx,p[1]*sc+dy]);});
  // time-warp: drop ~5% random frames
  h=h.filter((_,i)=>i===0||i===h.length-1||Math.random()>0.06);
  return h;
}
function answer(clips,cur){
  let h=follow(clips,cur);
  if(MODE==='still')return still(clips,cur);
  if(MODE==='interp')return interp(h,5);
  if(MODE==='copyvar')return copyvar(h);
  return h; // copy
}
async function trial(clips){
  const {body:c}=await api('/api/challenge',{hand:'right',source:'atk_'+MODE});let cur=c.current;
  for(;;){await (await get(`/api/media/${c.sessionId}/${cur.idx}`)).arrayBuffer();
    const hands=answer(clips,cur),lm=hands.at(-1);
    await api('/api/match',{sessionId:c.sessionId,kfIdx:cur.idx,lm});await sleep(cur.seconds*1000+150);
    const frames=hands.map((h,i)=>({t:hands.length>1?i/(hands.length-1)*cur.seconds*1000:i,lm:h}));while(frames.length<3)frames.push({t:frames.length,lm});
    const w0=await api('/api/match',{sessionId:c.sessionId,kfIdx:cur.idx,lm});await sleep(110);if(!w0.body.matched)return{drive:'nomatch'};
    let r;for(let i=0;i<6&&!r?.body.advanced;i++){r=await api('/api/match',{sessionId:c.sessionId,kfIdx:cur.idx,lm,frames});await sleep(110);}
    if(!r?.body.advanced)return{drive:'stuck'};if(r.body.done)break;cur=r.body.next;}
  return (await api('/api/submit',{sessionId:c.sessionId,camera:REAL_CAMERA})).body;
}
(async()=>{const clips=loadClips();const proc=spawn(process.execPath,[path.join(__dirname,'server/index.cjs'),String(PORT)],{stdio:'ignore',env:{...process.env,EXPOSE_SCORES:'1',CHALLENGES_PER_WINDOW:'200'}});
try{for(let i=0;i<1600;i++){try{await get('/');break;}catch{await sleep(250);}}await sleep(400);
  let pass=0;const reasons={};const micros=[];let mg=0,hc=0;
  for(let k=0;k<N;k++){held=null;const b=await trial(clips);
    if(b.drive){reasons['drive_'+b.drive]=(reasons['drive_'+b.drive]||0)+1;continue;}
    if(b.passed)pass++;else reasons[b.reason]=(reasons[b.reason]||0)+1;
    if(b.micro&&Number.isFinite(b.micro.microAmp))micros.push(b.micro.microAmp);
    if(b.motion&&!b.motion.ok)mg++;if(b.hand&&!b.hand.ok)hc++;}
  micros.sort((a,b)=>a-b);const mm=micros.length?micros[micros.length>>1].toFixed(5):'-';
  console.log(`[${MODE}] passed ${pass}/${N} | reasons ${JSON.stringify(reasons)} | microAmp med ${mm} (floor ${require('./server/passive.cjs').MICRO_MIN}) | motionFail ${mg} handFail ${hc}`);
}finally{proc.kill();}})();
