// Ideal legitimate user proxy: performs the TRUE gesture (holds correct poses,
// follows the real in-between motion, with camera-like noise). Used only to
// check the hardened server does not false-reject a correct performance.
// node honest.js <n> [base]
process.env.ANSWERS_DIR = '/home/user/handcaptcha';
const {loadClips} = require('/home/user/handcaptcha/server/clips.cjs');
const clips = loadClips(); const byFile = new Map(); for(const c of clips.values()) byFile.set(c.videoFile,c);
const [,,N,base='http://localhost:8811']=process.argv;
const G=()=>Math.sqrt(-2*Math.log(1-Math.random()))*Math.cos(6.2832*Math.random());
const nz=p=>[p[0]+0.004*G(),p[1]+0.004*G(),0]; const FN=f=>f.map(nz);
const post=async(p,b)=>{const r=await fetch(base+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b),signal:AbortSignal.timeout(20000)});return r.json()};
const sl=ms=>new Promise(r=>setTimeout(r,ms));
function stageInfo(d){ const c=byFile.get(d.videoFile); const data=c.byMirror[d.mirror]; // nearest frame to revealed time
  let fi=0,bd=1e9; for(let i=0;i<data.origIdx.length;i++){ const t=data.origIdx[i]/data.fps, e=Math.abs(t-d.time); if(e<bd){bd=e;fi=i;} } return {c,data,fi}; }
function held(pose,k){ const o=[]; for(let i=0;i<k;i++)o.push(FN(pose)); return o; }
async function one(i){ await sl(i*50);
 const ch=await post('/api/challenge',{hand:Math.random()<.5?'left':'right',transitionMode:'smooth',source:'honest_user'});
 const descs=[ch.current]; let cur=ch.current;
 // walk stages (advances on dwell); send the true held pose while waiting
 while(true){ const si=stageInfo(cur); let r, tries=0;
   do{ r=await post('/api/match',{sessionId:ch.sessionId,kfIdx:cur.idx,lm:FN(si.data.frames[si.fi])}); await sl(140);}while(!r.advanced && ++tries<20);
   if(r.done||!r.next) break; descs.push(r.next); cur=r.next; }
 // build true trajectory segments with holds + real in-between motion
 const info=descs.map(stageInfo); const segs=[];
 for(let s=1;s<descs.length;s++){ const a=info[s-1],b=info[s]; let base_;
   if(a.c.clipId===b.c.clipId){ base_=a.data.frames.slice(a.fi,b.fi+1); }
   else { base_=[...a.data.frames.slice(a.fi), ...b.data.frames.slice(0,b.fi+1)]; }
   if(base_.length<2) base_=[a.data.frames[a.fi],b.data.frames[b.fi]];
   const fr=[...held(a.data.frames[a.fi],4), ...base_.map(FN), ...held(b.data.frames[b.fi],4)];
   segs.push({fromKf:s-1,toKf:s,frames:fr.map((lm,t)=>({t:t*33,lm}))}); }
 const sub=await post('/api/submit',{sessionId:ch.sessionId,segments:segs});
 if(!sub.passed) return {passed:false, err:JSON.stringify(sub).slice(0,160)}; return {passed:true, score:sub.scores?.captcha}; }
(async()=>{const R=[];let k=0;await Promise.all([0,1,2].map(async()=>{while(k<+N)R.push(await one(k++))}));
 const p=R.filter(r=>r.passed); const sc=p.map(r=>r.score).sort((a,b)=>a-b);
 console.log(`honest passed ${p.length}/${R.length} | score median ${sc.length?sc[sc.length>>1].toFixed(3):'-'}`);
 const f=R.filter(r=>!r.passed); if(f.length)console.log('fail sample:',JSON.stringify(f.slice(0,3)));
})();
