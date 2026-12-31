// Upper bound for a visible-fingertip attack: the attacker reads every visible tip exactly,
// puts hidden tips at a fixed curled position, and knows the palm only as well as `mode` says.
// Only motion_gate is applied (no score, hand or camera check). See docs/occlusion_criteria/README.md
//   ANSWERS_DIR=... node attack-harness/readability/tip_oracle.cjs
const {clips,R0,B,TIPS}=require('./readability.cjs');
const {trajectory,follow,resample,LIMITS}=require('../../server/motion_gate.cjs');
const PALM=[0,5,9,13,17],MCP=[1,5,9,13,17],K=1.95/2;
const T0=[[0,0],[-.25,-.95],[0,-1],[.2,-.93],[.38,-.8]];
function circle(lm){const m=[0,1].map(k=>MCP.reduce((s,j)=>s+lm[j][k]/5,0)),v=[m[0]-lm[0][0],m[1]-lm[0][1]];return{c:[lm[0][0]+v[0]*K,lm[0][1]+v[1]*K],r:Math.hypot(...v)*K}}
const gauss=()=>Math.sqrt(-2*Math.log(1-Math.random()))*Math.cos(6.2832*Math.random());
function attack(F,mode){const n=F.length,C=F.map(circle);const mc=[0,1].map(k=>C.reduce((s,x)=>s+x.c[k]/n,0)),mr=C.reduce((s,x)=>s+x.r/n,0);
 const off=mode.err?[gauss()*mode.err*mr,gauss()*mode.err*mr]:[0,0],sc=mode.err?1+gauss()*mode.err*.5:1;
 const pose=C.map(x=>mode.track?x:{c:[mc[0]+off[0],mc[1]+off[1]],r:mr*sc});
 // fake palm upright below the circle centre
 const palm=pose.map(({c,r})=>{const u=r/K;return T0.map(p=>[c[0]+p[0]*u,c[1]+r+p[1]*u])});
 const occ=mode.b?B(F,mode.b()):R0;const vis=F.map(f=>TIPS.map(t=>!occ(f)(f[t])));
 return F.map((f,i)=>{const lm=Array.from({length:21},()=>[0,0]);PALM.forEach((p,j)=>lm[p]=palm[i][j]);
  TIPS.forEach((t,j)=>{if(vis[i][j])lm[t]=f[t];else{ // curled at the centre, or interpolate
    lm[t]=[pose[i].c[0]+(j-2)*.12*pose[i].r,pose[i].c[1]-.1*pose[i].r]}});return lm})}
const ids=[...clips.keys()];
for(const[name,mode]of Object.entries({'circle tracked every frame':{track:1},'only mean position known':{},'mean guessed, 10% error':{err:.1},'mean guessed, 25% error':{err:.25},'mean guessed, 50% error':{err:.5},'option B, circle tracked':{track:1,rep:40,b:()=>{const a=Math.floor(Math.random()*5);return[a,(a+1+Math.floor(Math.random()*4))%5]}}})){
 let pass=0,N=0;const rs={};for(let rep=0;rep<(mode.rep||(mode.err?40:1));rep++){const R={};for(const id of ids){const F=clips.get(id).byMirror.false.frames;const u=trajectory(attack(F,mode));const own=follow(u,trajectory(F));let o=-1;for(const q of ids)if(q!==id)o=Math.max(o,follow(u,resample(trajectory(clips.get(q).byMirror.false.frames),u.length)).r);R[id]={...own,margin:own.r-o};(rs[id]??=[]).push(own.r)}
 for(let a=0;a<8;a++)for(let b=a+1;b<8;b++){const A=R[ids[a]],B=R[ids[b]],m=k=>(A[k]+B[k])/2;N++;if(m('r')>=LIMITS.r&&m('gain')>=LIMITS.gain&&m('margin')>=LIMITS.margin&&Math.max(A.r,B.r)>=LIMITS.best)pass++}}
 console.log(name.padEnd(28),'pass',(100*pass/N).toFixed(0)+'%',ids.map(i=>(rs[i].reduce((a,b)=>a+b)/rs[i].length).toFixed(2)).join(' '))}
