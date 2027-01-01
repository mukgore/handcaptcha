'use strict';
const { spawn } = require('child_process');
const path = require('path');
const { loadClips } = require('./server/clips.cjs');
const liveness = require('./server/liveness.cjs');
const PORT = Number(process.argv[2]||8850), BASE=`http://127.0.0.1:${PORT}`;
const MODE=process.argv[3]||'live';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const api=async(p,b)=>{const r=await fetch(BASE+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})});return{status:r.status,body:await r.json()};};
const get=p=>fetch(BASE+p);
const REAL_CAMERA={label:'Integrated Camera',pairs:300,same:2};
const truth=(c,s)=>c.get(s.debug.clipId).byMirror[s.mirror];
const follow=(c,s)=>{const d=truth(c,s);return d.frames.filter((_,i)=>d.origIdx[i]>=s.debug.from&&d.origIdx[i]<=s.debug.to);};
const J=()=>(Math.random()-0.5);const jit=(lm,a)=>{const dx=J()*a,dy=J()*a;return lm.map(p=>[p[0]+dx,p[1]+dy]);};
function withFreeze(hands,seconds,sf){const n=hands.length;if(n<8)return{hands,info:'n<8'};const df=liveness.FREEZE_DUR_MS/(seconds*1000);const a=Math.max(2,Math.floor(sf*n));const b=Math.min(n-3,a+Math.max(4,Math.ceil(df*n)));if(b<=a)return{hands:hands.map(h=>jit(h,0.0015)),info:`b<=a n=${n}`};const held=hands[a],out=hands.map(h=>jit(h,0.0015));for(let i=a;i<b;i++)out[i]=jit(held,0.0002);return{hands:out,info:`n=${n} win=[${a},${b}]`};}
async function one(clips){
  const {body:c}=await api('/api/challenge',{hand:'right',source:'diag'});const fz=c.freeze;let cur=c.current;let fzInfo='';
  for(;;){await (await get(`/api/media/${c.sessionId}/${cur.idx}`)).arrayBuffer();
    let hands=follow(clips,cur);
    if(MODE==='live'&&fz&&cur.idx===fz.segIdx+1){const w=withFreeze(hands,cur.seconds,fz.startFrac);hands=w.hands;fzInfo=`seg${fz.segIdx} sf=${fz.startFrac.toFixed(2)} sec=${cur.seconds.toFixed(2)} ${w.info}`;}
    else hands=hands.map(h=>jit(h,0.0015));
    const lm=hands.at(-1);await api('/api/match',{sessionId:c.sessionId,kfIdx:cur.idx,lm});await sleep(cur.seconds*1000+150);
    const frames=hands.map((h,i)=>({t:hands.length>1?i/(hands.length-1)*cur.seconds*1000:i,lm:h}));while(frames.length<3)frames.push({t:frames.length,lm});
    const w0=await api('/api/match',{sessionId:c.sessionId,kfIdx:cur.idx,lm});await sleep(110);if(!w0.body.matched)return{drive:'nomatch'};
    let r;for(let i=0;i<6&&!r?.body.advanced;i++){r=await api('/api/match',{sessionId:c.sessionId,kfIdx:cur.idx,lm,frames});await sleep(110);}
    if(!r?.body.advanced)return{drive:'stuck'};if(r.body.done)break;cur=r.body.next;}
  const b=(await api('/api/submit',{sessionId:c.sessionId,camera:REAL_CAMERA})).body;
  return {passed:b.passed,reason:b.reason,ratio:b.live&&b.live.ratio,why:b.live&&b.live.why,fzInfo};
}
(async()=>{const clips=loadClips();const proc=spawn(process.execPath,[path.join(__dirname,'server/index.cjs'),String(PORT)],{stdio:'ignore',env:{...process.env,EXPOSE_SCORES:'1',LIVENESS_FREEZE:(process.env.LIVENESS_FREEZE||'enforce'),CHALLENGES_PER_WINDOW:'50'}});
try{for(let i=0;i<1600;i++){try{await get('/');break;}catch{await sleep(250);}}await sleep(300);
  const r=await one(clips);console.log(JSON.stringify(r));}finally{proc.kill();}})();
