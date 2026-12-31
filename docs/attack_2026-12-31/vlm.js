// L2-video "agent looks at the clip" attack. Input = only public clips + what the agent saw in 8 still frames per clip.
// node vlm.js <n> <vlm|raw|fill|static> [base]
const fs=require('fs');const [,,N,mode='vlm',base='http://localhost:8801']=process.argv;
// what I read off the contact sheets: finger -> [start,end] of the change, in eighths of the clip. dir: fold / open
const SEEN={custom01:{fold:{T:[3.3,4.8],I:[3.3,4.6],M:[3.3,4.6],R:[3.3,4.6],P:[3.3,4.6]}},
 custom02:{open:{T:[1.8,3],I:[2,3.2],M:[2,3.2],R:[2,3.2],P:[2,3.4]}},
 custom03:{fold:{T:[3,4],I:[3,4]}}, custom04:{fold:{T:[1,2],M:[1.2,2.8],R:[2,3,.45]}}, custom05:{fold:{T:[2,3],R:[2.2,3.3]}},
 custom06:{fold:{I:[2.3,3],M:[3.5,5.3],R:[5,6],P:[6,7]}}, custom07:{fold:{T:[1.5,2.6],P:[1.7,2.8]}}, custom08:{fold:{T:[3.4,5]}}};
const LEN={custom01:119,custom02:119,custom03:108,custom04:113,custom05:116,custom06:110,custom07:106,custom08:111};
const ease=u=>{u=Math.max(0,Math.min(1,u));return u*u*(3-2*u)};
const bend=(c,f,e)=>{const s=SEEN[c];if(s.fold?.[f]){const[a,b,m=1]=s.fold[f];return m*ease((e-a)/(b-a))}if(s.open?.[f]){const[a,b]=s.open[f];return 1-ease((e-a)/(b-a))}return 0};
const F={I:[-.10,.50,-6],M:[0,.48,0],R:[.09,.50,5],P:[.17,.55,14]};
function hand(c,e){const p=Array(21);p[0]=[.5,.86];const b=bend(c,'T',e); // thumb swings in across the palm
 const TO=[[.40,.79],[.32,.71],[.26,.63],[.21,.56]],TF=[[.41,.78],[.37,.69],[.42,.62],[.48,.60]];for(let i=0;i<4;i++)p[1+i]=TO[i].map((v,k)=>v+(TF[i][k]-v)*b);
 let q=5;for(const f of 'IMRP'){const[dx,y,deg]=F[f],k=bend(c,f,e);let P=[.5+dx,y],a=0;p[q++]=P;const L=f==='P'?[.10,.065,.055]:[.13,.085,.065],full=[70,95,55];
  for(let j=0;j<3;j++){a+=k*full[j]*Math.PI/180;const l=L[j]*Math.cos(a),r=deg*Math.PI/180;P=[P[0]+l*Math.sin(r),P[1]-l*Math.cos(r)];p[q++]=P}}return p}
const G=()=>Math.sqrt(-2*Math.log(1-Math.random()))*Math.cos(6.2832*Math.random());

const SHAPE=(o)=>{o=Math.max(0,Math.min(1,o));const P=Array(21);P[0]=[.5,.86];
 const b=o;const TO=[[.40,.79],[.32,.71],[.26,.63],[.21,.56]],TF=[[.41,.78],[.37,.69],[.42,.62],[.48,.60]];for(let i=0;i<4;i++)P[1+i]=TO[i].map((v,k)=>v+(TF[i][k]-v)*(1-b));
 let q=5;for(const f of 'IMRP'){const dx={I:-.10,M:0,R:.09,P:.17}[f],deg={I:-6,M:0,R:5,P:14}[f],y={I:.50,M:.48,R:.50,P:.55}[f];let P0=[.5+dx,y],a=0;P[q++]=P0;const Ls=f==='P'?[.10,.065,.055]:[.13,.085,.065],full=[70,95,55];
  for(let j=0;j<3;j++){a+=(1-o)*full[j]*Math.PI/180;const l=Ls[j]*Math.cos(a),r=deg*Math.PI/180;P0=[P0[0]+l*Math.sin(r),P0[1]-l*Math.cos(r)];P[q++]=P0}}return P};

const b2={};const getB2=c=>b2[c]??=JSON.parse(fs.readFileSync(`b2_${c}.json`));
const SHAPE2=(B,mir)=>{const bins=mir?[...B].reverse():B;const o=i=>Math.max(0,Math.min(1,bins[i]??.5));
 const P=Array(21);P[0]=[.5,.86];const th=o(0);const TO=[[.40,.79],[.32,.71],[.26,.63],[.21,.56]],TF=[[.41,.78],[.37,.69],[.42,.62],[.48,.60]];for(let i=0;i<4;i++)P[1+i]=TO[i].map((v,k)=>v+(TF[i][k]-v)*(1-th));
 let q=5;const FG=[['I',-.10,-6,.50],['M',0,0,.48],['R',.09,5,.50],['P',.17,14,.55]];
 for(let fi=0;fi<4;fi++){const[,dx,deg,y]=FG[fi];const op=o(fi+1);let P0=[.5+dx,y],a=0;P[q++]=P0;const Ls=fi===3?[.10,.065,.055]:[.13,.085,.065],full=[70,95,55];
  for(let j=0;j<3;j++){a+=(1-op)*full[j]*Math.PI/180;const l=Ls[j]*Math.cos(a),r=deg*Math.PI/180;P0=[P0[0]+l*Math.sin(r),P0[1]-l*Math.cos(r)];P[q++]=P0}}return P};
const openOf={};const getOpen=c=>openOf[c]??=JSON.parse(fs.readFileSync(`blind_${c}.json`));
const pre={};const get=c=>pre[c]??=JSON.parse(fs.readFileSync(`pre_${c}.json`));
function pose(kf,time){const c=kf.videoFile.replace('.mp4','');let p;

 if(mode==='blind2'){const O=getB2(c);let i=Math.min(O.length-1,Math.round(time*kf.fps));let bi=-1;for(let z=0;z<O.length;z++)if(O[z]&&(bi<0||Math.abs(z-i)<Math.abs(bi-i)))bi=z;p=SHAPE2(O[bi]||[.5,.5,.5,.5,.5,.5],kf.mirror);return p.map(q=>[(kf.mirror?1-q[0]:q[0])+.0018*G(),q[1]+.0018*G(),0]);}
 if(mode==='blind'){const O=getOpen(c);let i=Math.min(O.length-1,Math.round(time*kf.fps));let b=-1;for(let z=0;z<O.length;z++)if(O[z]!=null&&(b<0||Math.abs(z-i)<Math.abs(b-i)))b=z;p=SHAPE(O[b]??.5);return p.map(q=>[(kf.mirror?1-q[0]:q[0])+.0018*G(),q[1]+.0018*G(),0]);}
 if(mode==='vlm')p=hand(c,time*kf.fps/LEN[c]*8);else if(mode==='static')p=hand('custom08',0);
 else{const L=get(c)[mode];let i=Math.min(L.length-1,Math.round(time*kf.fps));{let b=-1;for(let z=0;z<L.length;z++)if(L[z]&&(b<0||Math.abs(z-i)<Math.abs(b-i)))b=z;p=L[b]}if(!p)return null}
 return p.map(q=>[(kf.mirror?1-q[0]:q[0])+.0015*G(),q[1]+.0015*G(),0])}
const post=async(p,b)=>{const r=await fetch(base+p,{signal:AbortSignal.timeout(20000),method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});return{s:r.status,b:await r.json()}};
const sl=ms=>new Promise(r=>setTimeout(r,ms));
async function one(i){await sl(i*50);const t0=Date.now(),h=Math.random()<.5?'left':'right';const ch=(await post('/api/challenge',{hand:h,transitionMode:'smooth',source:'attack_agent_'+mode})).b;
 let cur=ch.current,prev=null,k=0,segs=[],polls=0;const clips=[cur.videoFile];
 const clear=async(kf,frames,rec)=>{for(let j=0;j<60;j++){await sl(200);polls++;const l=pose(kf,kf.time);if(frames)for(let z=6;z>0;z--)frames.push({t:Date.now()-rec-z*33,lm:l&&pose(kf,kf.time)});const r=await post('/api/match',{sessionId:ch.sessionId,kfIdx:k,lm:l});if(r.b.advanced)return r.b;if(r.s===404)break}return null};
 let r=await clear(cur);
 while(r&&!r.done){prev=cur;cur=r.next;k++;if(cur.videoFile!==prev.videoFile)clips.push(cur.videoFile);const fr=[],rec=Date.now();
  if(cur.videoFile===prev.videoFile){const d=cur.time-prev.time;for(let t=0;t<d;t+=1/30)fr.push({t:t*1000,lm:pose(cur,prev.time+t)});await sl(d*1000)}
  else for(let u=0;u<1;u+=.05){const a=pose(prev,prev.time),b=pose(cur,cur.time);fr.push({t:u*600,lm:a&&b&&a.map((q,z)=>q.map((v,y)=>v+(b[z][y]-v)*ease(u)))})}
  r=await clear(cur,fr,rec);segs.push({fromKf:k-1,toKf:k,frames:fr})}
 const o={i,mode,clips,stage:`${k+(r?1:0)}/${ch.totalKeyframes}`,sec:Math.round((Date.now()-t0)/1000),polls};
 if(!r)Object.assign(o,{passed:false,reason:'pose_not_matched_at_'+k});else{const s=(await post('/api/submit',{sessionId:ch.sessionId,segments:segs})).b;Object.assign(o,{passed:s.passed??null,reason:s.reason,logged:s.logged,score:s.scores?.captcha,angle:s.scores?.angle,dtw:s.scores?.dtw_angle,accel:s.scores?.accel,token:!!s.token,follow:s.advisory?.motionFollow});if(s.token)o.consumed=(await post('/api/consume',{token:s.token})).b.ok}
 fs.appendFileSync(`res_${mode}${base.includes('onrender')?'_render':''}.jsonl`,JSON.stringify(o)+'\n');return o}
(async()=>{const R=await Promise.all([...Array(+N).keys()].map(one));const ok=R.filter(r=>r.passed);
 console.log(mode,`passed ${ok.length}/${R.length}`,'score',R.map(r=>r.score?.toFixed(2)??r.reason).join(' '),'sec',R.map(r=>r.sec).join(' '))})();
