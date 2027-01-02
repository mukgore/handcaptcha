'use strict';
const cap = require('./capture_check.cjs');
const prnu = require('./prnu_enroll.cjs');
const attest = require('./attest.cjs');
const crypto = require('crypto');
const G=16,NFR=40,STEP=550,NCOL=10,PAL=6,SPAN=STEP*NCOL;
const COLORS=[[255,120,120],[120,255,120],[120,120,255],[255,255,255],[255,255,120],[120,255,255]].slice(0,PAL);
const rnd=(a=1)=>(Math.random()*2-1)*a,randn=()=>{let s=0;for(let i=0;i<3;i++)s+=rnd();return s/3*1.7;};
const share=c=>{const s=c[0]+c[1]+c[2]||1;return[c[0]/s,c[1]/s,c[2]/s];};
function lightSeq(){const o=[];while(o.length<NCOL){const c=Math.floor(Math.random()*PAL);if(c!==o.at(-1))o.push(c);}return{stepMs:STEP,colors:o.map(i=>COLORS[i])};}
function camP(){const k=new Array(G*G*3);for(let i=0;i<k.length;i++)k[i]=1+randn()*0.02;return k;}
function mk(base,cam,shot,tint){const rgb=new Array(G*G*3);for(let y=0;y<G;y++)for(let x=0;x<G;x++){const sh=1-0.12*(y/G);for(let c=0;c<3;c++){const i=(y*G+x)*3+c;let v=base[c]*sh;if(tint)v+=tint[c];if(cam)v*=cam[i];if(shot)v+=randn()*shot;rgb[i]=Math.max(0,Math.min(1,v));}}return{g:G,rgb};}
function frames(base,cam,mode,sess){const rec=lightSeq(),out=[];for(let i=0;i<NFR;i++){const t=i/(NFR-1)*SPAN;const amb=[randn()*0.012,randn()*0.012,randn()*0.012];const tf=cs=>[(cs[0]-1/3)*0.05+amb[0],(cs[1]-1/3)*0.05+amb[1],(cs[2]-1/3)*0.05+amb[2]];let tint=null;if(mode==='live')tint=tf(share(sess.colors[Math.min(NCOL-1,Math.floor(t/STEP))]));else if(mode==='recorded')tint=tf(share(rec.colors[Math.min(NCOL-1,Math.floor(t/STEP))]));else if(mode==='none')tint=null;out.push({t,patches:[mk(base,cam,mode==='clean'?0:0.012,tint)]});}return out;}
function runMatrix(N=40){
  const Kcam=camP(),VB=[0.74,0.55,0.46],KEY='staging-device-key',DEV='victim-device-01';
  const enrolledK=prnu.enroll(Array.from({length:80},()=>({patches:[mk(VB,Kcam,0.012,null)]})),0);
  const ver=attest.hmacVerifier(KEY);
  const tok=v=>{if(!v)return null;const n=attest.issueNonce();return{nonce:n,deviceId:DEV,sig:crypto.createHmac('sha256',KEY).update(`${n}|${DEV}`).digest('hex')};};
  const A={
    genuine:{cam:()=>Kcam,light:'live',att:true},
    'fabricate-clean':{cam:()=>null,light:'clean',att:false},
    'fabricate-noise':{cam:()=>camP(),light:'none',att:false,fresh:true},
    injection:{cam:()=>camP(),light:'recorded',att:false},
    'realtime-peek':{cam:()=>camP(),light:'live',att:false},
    'prnu-copy':{cam:()=>Kcam,light:'live',att:false},
    'device-compromise':{cam:()=>Kcam,light:'live',att:true},
  };
  const rows=[];
  for(const[name,a]of Object.entries(A)){let L0=0,L1=0,L2=0;
    for(let k=0;k<N;k++){const base=[VB[0]+rnd(.04),VB[1]+rnd(.04),VB[2]+rnd(.04)];const sess=lightSeq();
      // fabricate-noise: fresh random PRNU each frame (no fixed sensor)
      let fr;
      if(a.fresh){fr=[];for(let i=0;i<NFR;i++){fr.push({t:i/(NFR-1)*SPAN,patches:[mk(base,camP(),0.012,null)]});}}
      else fr=frames(base,a.cam(),a.light,sess);
      const c=cap.evaluate(fr,sess),p=prnu.verify(fr,enrolledK,0),v=attest.verify(tok(a.att),ver);
      const l0=c.ok,l1=l0&&p.ok,l2=l1&&v.ok;if(l0)L0++;if(l1)L1++;if(l2)L2++;}
    rows.push({attack:name,L0:`${L0}/${N}`,L1:`${L1}/${N}`,L2:`${L2}/${N}`});}
  return {N,challenge:`${NCOL} steps x ${PAL} colours`,thresholds:{noise:cap.NOISE_MIN,prnu:prnu.PCE_MIN,light:cap.LIGHT_MIN},rows};
}
module.exports={runMatrix};
