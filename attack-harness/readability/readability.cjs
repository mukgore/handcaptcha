// How much of the hand movement a person can still see under a given occluder.
// Criteria and sources: docs/occlusion_criteria/README.md
//   ANSWERS_DIR=... [HUMAN_DIR=...] node attack-harness/readability/readability.cjs
//  share   part of the finger skeleton (by length) not covered
//  tips    mean number of visible fingertips; min: fewest; lt2: share of frames with fewer than 2
//  motion  share of all fingertip movement (palm frame) that happens in view
//  moving  of the 0.3 s windows with finger movement, share with a visibly moving tip
//  gap     longest time one fingertip stays hidden (s)
//  extra   longest time a tip that R0 shows stays hidden by the new cover (s)
//  ideal_r / ideal_gain  motion_gate score of a viewer who copies visible tips exactly
//          and draws a straight line across hidden stretches
const R=__dirname+'/../../server/';
const log=console.log;console.log=()=>{};const {loadClips}=require(R+'clips.cjs');const clips=loadClips();console.log=log;
const {trajectory,follow,resample,evaluate}=require(R+'motion_gate.cjs');
const TIPS=[4,8,12,16,20],MCP=[1,5,9,13,17],BONES=[];for(let f=0;f<5;f++){const b=1+4*f;BONES.push([0,b],[b,b+1],[b+1,b+2],[b+2,b+3])}
const K=1.95/2;
function R0(lm){const m=[0,1].map(k=>MCP.reduce((s,j)=>s+lm[j][k]/5,0)),v=[m[0]-lm[0][0],m[1]-lm[0][1]];const c=[lm[0][0]+v[0]*K,lm[0][1]+v[1]*K],r=Math.hypot(...v)*K;return p=>Math.hypot(p[0]-c[0],p[1]-c[1])<r}
// Option B: the circle plus two fixed sectors, each covering the whole range of angles
// one fingertip passes through outside the circle (redblue/masks.py), padded by PAD.
const PAD=.06,wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const centre=lm=>[0,1].map(k=>lm[0][k]+(MCP.reduce((s,j)=>s+lm[j][k]/5,0)-lm[0][k])*K);
function B(F,pair){const cone=pair.map(t=>{const A=F.filter(f=>!R0(f)(f[TIPS[t]])).map(f=>{const c=centre(f);return Math.atan2(f[TIPS[t]][1]-c[1],f[TIPS[t]][0]-c[0])});if(!A.length)return null;
  const m=Math.atan2(A.reduce((s,x)=>s+Math.sin(x),0),A.reduce((s,x)=>s+Math.cos(x),0)),d=A.map(x=>wrap(x-m));return[m,Math.min(...d)-PAD,Math.max(...d)+PAD]});
 return lm=>{const h=R0(lm),c=centre(lm);return p=>h(p)||cone.some(k=>{if(!k)return false;const d=wrap(Math.atan2(p[1]-c[1],p[0]-c[0])-k[0]);return d>=k[1]&&d<=k[2]})}}
function metrics(F,occ){const base=F.map(f=>{const h=R0(f);return TIPS.map(t=>!h(f[t]))});const n=F.length,T=trajectory(F);const vis=F.map(f=>{const h=occ(f);return TIPS.map(t=>!h(f[t]))});
 // share of finger skeleton visible
 let len=0,see=0;F.forEach((f,i)=>{const h=occ(f);for(const[a,b]of BONES){const d=Math.hypot(f[a][0]-f[b][0],f[a][1]-f[b][1]);for(let s=0;s<10;s++){const q=(s+.5)/10,p=[f[a][0]+(f[b][0]-f[a][0])*q,f[a][1]+(f[b][1]-f[a][1])*q];len+=d;if(!h(p))see+=d}}});
 const cnt=vis.map(v=>v.filter(Boolean).length);
 // movement per tip per frame, palm units
 const mv=(i,t)=>i?Math.hypot(T[i][2*t]-T[i-1][2*t],T[i][2*t+1]-T[i-1][2*t+1]):0;let m=0,mvis=0,gap=0,extra=0;
 for(let t=0;t<5;t++){let run=0,ex=0;for(let i=1;i<n;i++){const d=mv(i,t);m+=d;if(vis[i][t]||vis[i-1][t]){mvis+=d}if(!vis[i][t]){run++;gap=Math.max(gap,run)}else run=0;if(base[i][t]&&!vis[i][t]){ex++;extra=Math.max(extra,ex)}else ex=0}}
 // movement onsets: frame where total speed rises; share of 0.3s windows with >=1 moving tip visible
 let mw=0,mwv=0;for(let i=9;i<n;i+=3){let any=0,v=0;for(let t=0;t<5;t++){let d=0,dv=0;for(let j=i-8;j<=i;j++){const x=mv(j,t);d+=x;if(vis[j][t])dv+=x}if(d>.12){any=1;if(dv>.06)v=1}}mw+=any;mwv+=v}
 // ideal viewer: sees visible tips exactly, interpolates across hidden time, copies
 const U=T.map(r=>[...r]);for(let t=0;t<5;t++){const s=vis.map((v,i)=>v[t]?i:-1).filter(i=>i>=0);for(let i=0;i<n;i++)if(!vis[i][t]){let a=-1,b=-1;for(const q of s){if(q<i)a=q;else{b=q;break}}for(const k of[0,1]){const c=2*t+k;U[i][c]=a<0&&b<0?T.reduce((z,r)=>z+r[c]/n,0):a<0?T[b][c]:b<0?T[a][c]:T[a][c]+(T[b][c]-T[a][c])*(i-a)/(b-a)}}}
 const f=follow(U,T);
 return{share:see/len,tips:cnt.reduce((a,b)=>a+b)/n,min:Math.min(...cnt),lt2:cnt.filter(c=>c<2).length/n,motion:mvis/m,moving:mw?mwv/mw:1,gap:gap/30,extra:extra/30,ideal_r:f.r,ideal_gain:f.gain}}
module.exports={clips,metrics,R0,B,TIPS,BONES};
if(require.main===module){const pr=(id,m)=>log(id,Object.entries(m).map(([k,v])=>k+' '+v.toFixed(2)).join('  '));
 for(const[id,c]of clips){const F=c.byMirror.false.frames;pr(id+' R0',metrics(F,R0));}
 const all=[];for(const[id,c]of clips){const F=c.byMirror.false.frames,L=[];for(let a=0;a<5;a++)for(let b=a+1;b<5;b++)L.push(metrics(F,B(F,[a,b])));all.push(...L);const av={};for(const k in L[0])av[k]=L.reduce((s,x)=>s+x[k],0)/10;pr(id+' B avg10',av);}
 // humans on R0
 const fs=require('fs'),HUMAN=process.env.HUMAN_DIR;if(!HUMAN)return;const rows={};for(const f of fs.readdirSync(HUMAN)){const d=JSON.parse(fs.readFileSync(HUMAN+'/'+f));const kf=d.keyframes.map(x=>({clipId:x.clip,frameIdx:x.frameIdx,allBaseLm:clips.get(x.clip).byMirror.false.frames}));const g=evaluate(d.segments,kf,clips);[...new Set(kf.map(k=>k.clipId))].forEach((id,i)=>{(rows[id]??=[]).push(g.perClip[i])})}
 for(const id of Object.keys(rows).sort()){const v=rows[id].map(x=>x.r).sort((a,b)=>a-b),m=v.length>>1;log('human',id,'n='+v.length,'median r',(v.length%2?v[m]:(v[m-1]+v[m])/2).toFixed(2),'at max lag',rows[id].filter(x=>x.lag===20).length)}}
