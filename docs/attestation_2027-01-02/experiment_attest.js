'use strict';
// Item 4 root layered experiment: does device/camera attestation close the
// real-time-peek ceiling? Three cumulative layers:
//   L0 content  : capture_check (noise + PRNU consistency + live-light)
//   L1 +enrol   : prnu_enroll.verify vs the victim's ENROLLED camera fingerprint
//   L2 +attest  : platform attestation token bound to the genuine device
const cap = require('./capture_check.cjs');
const prnu = require('./prnu_enroll.cjs');
const attest = require('./attest.cjs');
const crypto = require('crypto');

const G=16, NFR=40, STEP=550, NCOL=10, PAL=6, SPAN=STEP*NCOL;   // improved challenge (10 steps x 6 colours)
const COLORS=[[255,120,120],[120,255,120],[120,120,255],[255,255,255],[255,255,120],[120,255,255]].slice(0,PAL);
const rnd=(a=1)=>(Math.random()*2-1)*a, randn=()=>{let s=0;for(let i=0;i<3;i++)s+=rnd();return s/3*1.7;};
const share=c=>{const s=c[0]+c[1]+c[2]||1;return[c[0]/s,c[1]/s,c[2]/s];};
function lightSeq(){const out=[];while(out.length<NCOL){const c=Math.floor(Math.random()*PAL);if(c!==out.at(-1))out.push(c);}return{stepMs:STEP,colors:out.map(i=>COLORS[i])};}
function prnuPattern(){const k=new Array(G*G*3);for(let i=0;i<k.length;i++)k[i]=1+randn()*0.02;return k;}
function makePatch(base,cam,shot,tint){const rgb=new Array(G*G*3);
  for(let y=0;y<G;y++)for(let x=0;x<G;x++){const shade=1-0.12*(y/G);
    for(let c=0;c<3;c++){const idx=(y*G+x)*3+c;let v=base[c]*shade;if(tint)v+=tint[c];if(cam)v*=cam[idx];if(shot)v+=randn()*shot;rgb[idx]=Math.max(0,Math.min(1,v));}}
  return{g:G,rgb};}
function frames(base,cam,lightMode,sessLight){const recLight=lightSeq();const out=[];
  for(let i=0;i<NFR;i++){const t=i/(NFR-1)*SPAN;
    const amb=[randn()*0.012,randn()*0.012,randn()*0.012];
    const tintFrom=cs=>[(cs[0]-1/3)*0.05+amb[0],(cs[1]-1/3)*0.05+amb[1],(cs[2]-1/3)*0.05+amb[2]];
    let tint=null;
    if(lightMode==='live')    tint=tintFrom(share(sessLight.colors[Math.min(NCOL-1,Math.floor(t/STEP))]));
    else if(lightMode==='recorded')tint=tintFrom(share(recLight.colors[Math.min(NCOL-1,Math.floor(t/STEP))]));
    out.push({t,patches:[makePatch(base,cam,0.012,tint)]});}
  return out;}

// ---- enrolment: one victim device/camera, enrolled under attestation ----
const Kcam = prnuPattern();                       // the victim device camera's true PRNU
const VBASE=[0.74,0.55,0.46];
const ENROLL_KEY='victim-device-attestation-key'; // stands in for the platform hardware key
const DEVICE_ID='victim-device-01';
const enrolledK = prnu.enroll(Array.from({length:80},()=> ({patches:[makePatch(VBASE,Kcam,0.012,null)]}) ).map(p=>({patches:p.patches})), 0);

function attestToken(valid){ // genuine device can mint a device-bound token; off-device attacker cannot
  if(!valid) return null;
  const n=attest.issueNonce();
  const sig=crypto.createHmac('sha256',ENROLL_KEY).update(`${n}|${DEVICE_ID}`).digest('hex');
  return {nonce:n, deviceId:DEVICE_ID, sig};
}
const verifier=attest.hmacVerifier(ENROLL_KEY);

// attacker matrix: [cam used, light mode, attestation valid]
const ATTACKERS={
  genuine:        {cam:()=>Kcam,           light:'live',     attest:true },
  injection:      {cam:()=>prnuPattern(),  light:'recorded', attest:false},  // diff cam, pre-recorded light
  rtpeek_own:     {cam:()=>prnuPattern(),  light:'live',     attest:false},  // PREVIOUS CEILING: live light + own consistent PRNU
  rtpeek_copy:    {cam:()=>Kcam,           light:'live',     attest:false},  // + stole victim camera PRNU, but off victim device
  full_compromise:{cam:()=>Kcam,           light:'live',     attest:true },  // + rooted victim device / stolen attestation
};
function run(name,N){
  const a=ATTACKERS[name]; let L0=0,L1=0,L2=0; const m={pce:[]};
  for(let k=0;k<N;k++){
    const base=[VBASE[0]+rnd(.04),VBASE[1]+rnd(.04),VBASE[2]+rnd(.04)];
    const sess=lightSeq(); const fr=frames(base,a.cam(),a.light,sess);
    const content=cap.evaluate(fr,sess);
    const pv=prnu.verify(fr,enrolledK,0); if(pv.pce!=null)m.pce.push(pv.pce);
    const av=attest.verify(attestToken(a.attest),verifier);
    const c0=content.ok, c1=c0&&pv.ok, c2=c1&&av.ok;
    if(c0)L0++; if(c1)L1++; if(c2)L2++;
  }
  m.pce.sort((x,y)=>x-y); const med=m.pce.length?m.pce[m.pce.length>>1]:NaN;
  return {L0,L1,L2,N,pce:med};
}
const N=Number(process.argv[2]||60);
console.log(`PRNU PCE>=${prnu.PCE_MIN} | challenge ${NCOL}x${PAL} | N=${N}`);
console.log('attacker'.padEnd(16),'L0 content','L1 +enrol','L2 +attest','pce(med)');
for(const name of Object.keys(ATTACKERS)){const r=run(name,N);
  const pct=x=>`${String(x).padStart(2)}/${r.N}`;
  console.log(name.padEnd(16), ' '+pct(r.L0).padEnd(10), pct(r.L1).padEnd(9), pct(r.L2).padEnd(10), (r.pce||0).toFixed(3));}
