// BLIND, within condition: uses only the server's own 1-bit matched signal to
// search each hidden keyframe's finger openness, then smoothstep-interpolates
// between found keyframes for the transition segments. No clip video pixels,
// no *_landmarks.json, no clip-identity answer table -- a pure live oracle attack.
// node oracle.js <n> [base]
const fs=require('fs');const [,,N,base='http://localhost:8801']=process.argv;
const G=()=>Math.sqrt(-2*Math.log(1-Math.random()))*Math.cos(6.2832*Math.random());
const sm=u=>{u=Math.max(0,Math.min(1,u));return u*u*(3-2*u)};
// Same generic open/close hand as the blind runs (per-finger uniform bend).
function SHAPE(o){o=Math.max(0,Math.min(1,o));const P=Array(21);P[0]=[.5,.86];
 const TO=[[.40,.79],[.32,.71],[.26,.63],[.21,.56]],TF=[[.41,.78],[.37,.69],[.42,.62],[.48,.60]];for(let i=0;i<4;i++)P[1+i]=TO[i].map((v,k)=>v+(TF[i][k]-v)*(1-o));
 let q=5;const FG=[[-.10,-6,.50],[0,0,.48],[.09,5,.50],[.17,14,.55]];
 for(let fi=0;fi<4;fi++){const[dx,deg,y]=FG[fi];let P0=[.5+dx,y],a=0;P[q++]=P0;const Ls=fi===3?[.10,.065,.055]:[.13,.085,.065],full=[70,95,55];
  for(let j=0;j<3;j++){a+=(1-o)*full[j]*Math.PI/180;const l=Ls[j]*Math.cos(a),r=deg*Math.PI/180;P0=[P0[0]+l*Math.sin(r),P0[1]-l*Math.cos(r)];P[q++]=P0}}return P}
const lmOf=(o,mir)=>SHAPE(o).map(q=>[(mir?1-q[0]:q[0])+.004*G(),q[1]+.004*G(),0]);
const post=async(p,b)=>{const r=await fetch(base+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b),signal:AbortSignal.timeout(20000)});return{s:r.status,b:await r.json()}};
const sl=ms=>new Promise(r=>setTimeout(r,ms));
// coarse grid first (extremes, then fill); the matched set is a contiguous band,
// so we take its centre as the keyframe's true openness.
const GRID=[1,0,.5,.8,.2,.9,.65,.35,.1,.95,.05,.75,.25,.55,.45,.15,.85,.6,.4,.7,.3];
async function findKeyframe(sid,k,mir){const hit=[];
 for(const o of GRID){let r=await post('/api/match',{sessionId:sid,kfIdx:k,lm:lmOf(o,mir)});await sl(130);
  if(r.s===429){await sl(300);r=await post('/api/match',{sessionId:sid,kfIdx:k,lm:lmOf(o,mir)});await sl(130)}
  if(r.b.advanced)return{o,adv:r.b};
  if(r.b.matched){ // holding: send same o again -> 2nd consecutive advances
   const r2=await post('/api/match',{sessionId:sid,kfIdx:k,lm:lmOf(o,mir)});await sl(130);
   if(r2.b.advanced)return{o,adv:r2.b};
   hit.push(o)}}
 return null}
async function one(i){await sl(i*60);const t0=Date.now(),h=Math.random()<.5?'left':'right';
 let ch;try{ch=(await post('/api/challenge',{hand:h,transitionMode:'smooth',source:'attack_oracle_blind'})).b}catch(e){return{i,err:e.message}}
 let cur=ch.current,k=0,foundO=[],mir=[cur.mirror],descs=[cur],queries=0,done=false;
 // match keyframe 0
 let f=await findKeyframe(ch.sessionId,0,cur.mirror);queries+=GRID.length;
 if(!f)return rec({i,sec:(Date.now()-t0)/1e3,passed:false,reason:'no_match_at_0',queries});
 foundO[0]=f.o;
 while(!f.adv.done){const nx=f.adv.next;descs[++k]=nx;mir[k]=nx.mirror;
  f=await findKeyframe(ch.sessionId,k,nx.mirror);queries+=GRID.length;
  if(!f){return rec({i,sec:(Date.now()-t0)/1e3,passed:false,reason:'no_match_at_'+k,queries,foundO})}
  foundO[k]=f.o}
 // build transition segments from the found endpoint opennesses
 const pace=Array.from({length:12},()=>.85+.3*Math.random());
 const bend=(o,fi,j)=>Math.max(0,Math.min(1,o))**pace[fi*3+j%3]; void bend;
 const segs=[];for(let s=1;s<foundO.length;s++){const a=foundO[s-1],b=foundO[s],fr=[],n=36;
  for(let t=0;t<n;t++){const o=a+(b-a)*sm(t/(n-1));fr.push({t:t*33,lm:lmOf(o,mir[s])})}
  segs.push({fromKf:s-1,toKf:s,frames:fr})}
 const sub=(await post('/api/submit',{sessionId:ch.sessionId,segments:segs})).b;
 const o={i,sec:+((Date.now()-t0)/1e3).toFixed(1),queries,stage:`${foundO.length}/${ch.totalKeyframes}`,passed:sub.passed??null,reason:sub.reason,score:sub.scores?.captcha,angle:sub.scores?.angle,dtw:sub.scores?.dtw_angle,accel:sub.scores?.accel,det:sub.detection?.detectionRate,token:!!sub.token,follow:sub.advisory?.motionFollow};
 return rec(o)}
function rec(o){fs.appendFileSync(`res_oracle${base.includes('onrender')?'_render':''}.jsonl`,JSON.stringify(o)+'\n');return o}
(async()=>{const R=[];let k=0;await Promise.all([0,1,2].map(async()=>{while(k<+N)R.push(await one(k++))}));
 const p=R.filter(r=>r.passed),sc=p.map(r=>r.score).filter(Number.isFinite).sort((a,b)=>a-b);
 const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
 console.log(`oracle passed ${p.length}/${R.length} | score median ${sc.length?sc[sc.length>>1].toFixed(3):'-'} mean ${sc.length?mean(sc).toFixed(3):'-'} min ${sc[0]?.toFixed(3)} max ${sc.at(-1)?.toFixed(3)}`);
 console.log('fails:',R.filter(r=>!r.passed).map(r=>r.reason).slice(0,8).join(', ')||'none');
 console.log('median queries',R.map(r=>r.queries).filter(Boolean).sort((a,b)=>a-b)[R.length>>1],'median sec',R.map(r=>r.sec).sort((a,b)=>a-b)[R.length>>1]);
})();
