'use strict';
const { loadClips } = require('./server/clips.cjs');
// micro-motion amplitude: median over frames/joints of |lm - movingAvg(lm,5)| / palmSize
function palmSize(lm){return Math.hypot(lm[9][0]-lm[0][0],lm[9][1]-lm[0][1])||1e-6;}
function microAmp(frames){
  const F=frames.filter(f=>f&&f.lm).map(f=>f.lm); if(F.length<8)return null;
  const W=2; const vals=[];
  for(let i=W;i<F.length-W;i++){const sz=palmSize(F[i]);
    for(let k=0;k<F[i].length;k++){let sx=0,sy=0,n=0;
      for(let j=i-W;j<=i+W;j++){sx+=F[j][k][0];sy+=F[j][k][1];n++;}
      const mx=sx/n,my=sy/n; vals.push(Math.hypot(F[i][k][0]-mx,F[i][k][1]-my)/sz);}}
  vals.sort((a,b)=>a-b); return vals[vals.length>>1];
}
// smoothstep interpolation between keyframes (oracle-like): sample poses at keyframe idxs, interpolate
function smoothstep(t){return t*t*(3-2*t);}
function interpVersion(frames,nKf){
  const F=frames.filter(f=>f&&f.lm).map(f=>f.lm); if(F.length<8)return null;
  const idxs=Array.from({length:nKf},(_,i)=>Math.round(i*(F.length-1)/(nKf-1)));
  const out=[];
  for(let i=0;i<F.length;i++){
    let s=0;while(s<idxs.length-2&&idxs[s+1]<i)s++;
    const a=idxs[s],b=idxs[s+1],u=b>a?smoothstep((i-a)/(b-a)):0;
    out.push(F[a].map((p,k)=>[p[0]+(F[b][k][0]-p[0])*u,p[1]+(F[b][k][1]-p[1])*u]));
  }
  return out.map(lm=>({lm}));
}
const clips=loadClips(); const real=[],interp3=[],interp5=[];
for(const [id,c] of clips){ for(const mir of [false,true]){ const fr=c.byMirror[mir]; if(!fr)continue;
  // split into ~keyframe segments using keyframeIdxs
  const ki=c.keyframeIdxs||[0,Math.floor(fr.frames.length/2),fr.frames.length-1];
  for(let s=0;s+1<ki.length;s++){ const seg=fr.frames.slice(ki[s],ki[s+1]+1).map(lm=>({lm}));
    const r=microAmp(seg); if(r!=null)real.push(r);
    const iv3=interpVersion(seg,3); if(iv3){const m=microAmp(iv3);if(m!=null)interp3.push(m);}
    const iv5=interpVersion(seg,5); if(iv5){const m=microAmp(iv5);if(m!=null)interp5.push(m);}
  }}}
const stat=a=>{a.sort((x,y)=>x-y);const p=q=>a[Math.floor(q*(a.length-1))];return `n=${a.length} p10=${p(.1).toFixed(5)} med=${p(.5).toFixed(5)} p90=${p(.9).toFixed(5)}`;};
console.log('REAL clip landmarks    :', stat(real));
console.log('interp(3kf) smoothstep :', stat(interp3));
console.log('interp(5kf) smoothstep :', stat(interp5));
