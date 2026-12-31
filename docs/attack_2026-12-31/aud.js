// L2-audio: node aud.js <n> <simple|sloppy|freeze> <tag> [path]
const d=require('./drv.js'),fs=require('fs');const [,,n,variant,tag,url='https://handcaptcha-audio.onrender.com/audio-finger/?p=test']=process.argv;
const inject=variant=>{
 const plays=[];let lo=null,hi=null,ac=null;window.__plays=plays;
 const track=b=>{const x=b.getChannelData(0),r=b.sampleRate,hop=Math.round(.02*r),W=Math.round(.03*r),o=[];
  for(let s=0;s+2*W<x.length;s+=hop){const c=[];let best=0;const a0=Math.floor(r/900),a1=Math.ceil(r/170);let e0=0;for(let i=0;i<W;i+=2)e0+=x[s+i]**2;
   if(e0<1e-5){o.push(null);continue}
   for(let L=a0;L<=a1;L++){let z=0,e=0;for(let i=0;i<W;i+=2){z+=x[s+i]*x[s+i+L];e+=x[s+i+L]**2}c[L]=z/Math.sqrt(e0*e+1e-12);if(c[L]>best)best=c[L]}
   let L=a0;while(!(c[L]>.93*best&&c[L]>=c[L-1]&&c[L]>=(c[L+1]??-1))&&L<a1)L++;
   o.push(Math.log2(r/L))}
  return o.map((_,i)=>{const w=o.slice(Math.max(0,i-2),i+3).filter(v=>v!==null).sort((a,b)=>a-b);return w.length?w[w.length>>1]:null})};
 const st=AudioBufferSourceNode.prototype.start;const memo=new Map();
 AudioBufferSourceNode.prototype.start=function(when=0,off=0,...z){ac=this.context;let t=memo.get(this.buffer);if(!t)memo.set(this.buffer,t=track(this.buffer));
  const v=t.filter(x=>x!==null);const mid=v[v.length>>1];lo=Math.min(lo??mid,...(plays.length<2?[mid]:[]));hi=Math.max(hi??mid,...(plays.length<2?[mid]:[]));
  plays.push({t0:Math.max(when,this.context.currentTime)-off,t,mid});return st.call(this,when,off,...z)};
 const norm=f=>hi-lo<.3?1:(f-lo)/(hi-lo),R=()=>Math.random(),wob=[6.28*R(),.35+.4*R()];
 const lag=variant==='simple'?.15:.35+.25*R(),speed=variant==='simple'?1:.85+.3*R();
 const heard=h=>{const p=plays.filter(p=>p.t0<=h).at(-1);if(!p)return 1;const i=Math.floor((h-p.t0)/.02),T=p.t;let e=T.length-1;while(e>0&&T[e]===null)e--;e-=3;
  if(i<=e){for(let j=i;j>=0;j--)if(T[j]!=null)return norm(T[j]);return norm(p.mid)}
  const v=norm(T[e]),s=(v-norm(T[Math.max(0,e-15)]))/.3,dt=(i-e)*.02;return variant==='freeze'?v:Math.max(0,Math.min(1,v+s*speed*dt))};
 const pace=Array.from({length:12},()=>variant==='simple'?1:.8+.45*R());
 const shape=o=>{o=Math.max(0,Math.min(1,o));const P=Array(21);P[0]=[0,0,0];[[-.03,.025],[-.045,.045],[-.055,.065],[-.06,.085]].forEach((q,i)=>P[i+1]=[...q,0]);
  [-.025,0,.02,.04].forEach((x,f)=>{let p=[x,.09-.004*f,0],b=0,k=5+4*f;P[k]=p;[[.042,80],[.026,95],[.02,55]].forEach(([l,m],j)=>{b+=(1-o**pace[f*3+j])*m*Math.PI/180;p=[p[0],p[1]+l*Math.cos(b),p[2]+l*Math.sin(b)];P[k+1+j]=p})});return P};
 const drift=Array.from({length:21},()=>[0,0,0]),keep=variant==='simple'?0:.88;
 window.Hands=class{setOptions(){}onResults(f){this.f=f}async initialize(){}async send({image:v}){await new Promise(r=>setTimeout(r,30));
  const now=ac?.currentTime??0;let o=plays.length?heard(now-lag):1;if(variant!=='simple')o+=.05*Math.sin(wob[0]+6.28*wob[1]*now);
  const w=shape(o).map((q,i)=>q.map((c,k)=>c+(drift[i][k]=keep*drift[i][k]+(keep?.0019:.001)*(R()+R()+R()-1.5))));
  const asp=v.videoHeight/v.videoWidth;this.f({multiHandLandmarks:[w.map(q=>({x:1-(.5+1.6*q[0]),y:1-(.25+1.6*q[1])/asp,z:q[2]}))],multiHandedness:[],multiHandWorldLandmarks:[w.map(([x,y,z])=>({x,y,z}))]})}};
 window.__res=[];addEventListener('audiocaptcha:result',e=>{const{token,...r}=e.detail;__res.push({...r,token:!!token})});
};
(async()=>{const b=await d.launch(true);const pg=await b.newPage();const ua=(await pg.evaluate(()=>navigator.userAgent)).replace('Headless','')+' HandcaptchaAttackTest/L2-'+variant;
 const R=await Promise.all([...Array(+n).keys()].map(async i=>{const ctx=await b.newContext({userAgent:ua,permissions:['camera'],viewport:{width:1280,height:900}}),p=await ctx.newPage();let rec=0;p.on('response',r=>{if(/audio\/record$/.test(r.url())&&r.ok())rec++});
  await p.addInitScript(inject,variant);await p.goto(url);const t0=Date.now();try{await p.waitForSelector('#consent',{timeout:6000});await p.check('#consent')}catch{}await p.click('#begin');
  let r=[];while(Date.now()-t0<170000){r=await p.evaluate(()=>__res);if(r.some(x=>x.passed)||r.length>=3)break;const s=await p.innerText('#status');if(/다시 시작해 주세요|문제가 생겨/.test(s))break;await p.waitForTimeout(500)}
  const sec=Math.round((Date.now()-t0)/1000);await p.waitForTimeout(6000);const o={i,variant,sec,saved:rec,attempts:r.map(x=>({passed:x.passed,reason:x.reason,token:x.token,heard:x.heardError,gap:x.gapError,mv:x.gapMovement,lag:x.lagMs,sig:x.signals})),status:await p.innerText('#status'),note:await p.innerText('#saved')};
  if(!i)await p.screenshot({path:`shots/${tag}.png`});fs.appendFileSync(tag+'.jsonl',JSON.stringify(o)+'\n');await ctx.close();return o}));
 for(const o of R)console.log(JSON.stringify(o));await b.close()})();
