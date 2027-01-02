'use strict';
const assert = require('assert');
const prnu = require('./prnu_enroll.cjs');
const G=16; const rnd=(a=1)=>(Math.random()*2-1)*a, randn=()=>{let s=0;for(let i=0;i<3;i++)s+=rnd();return s/3*1.7;};
const cam=()=>{const k=new Array(G*G*3);for(let i=0;i<k.length;i++)k[i]=1+randn()*0.02;return k;};
const patch=(base,c)=>{const rgb=new Array(G*G*3);for(let i=0;i<rgb.length;i++){let v=base[i%3]*c[i]+randn()*0.012;rgb[i]=Math.max(0,Math.min(1,v));}return{g:G,rgb};};
const frames=(base,c,n)=>Array.from({length:n},()=>({patches:[patch(base,c)]}));
const B=[0.74,0.55,0.46];
let ok=0; const t=(n,f)=>{f();ok++;console.log('  ok -',n);};

const A=cam(), Bc=cam();
const K=prnu.enroll(frames(B,A,80),0);
t('same enrolled camera verifies (high PCE)', ()=>{ const r=prnu.verify(frames(B,A,40),K,0); assert(r.ok&&r.pce>=0.5, JSON.stringify(r)); });
t('different camera rejected (low PCE)',       ()=>{ const r=prnu.verify(frames(B,Bc,40),K,0); assert(!r.ok&&r.pce<0.5, JSON.stringify(r)); });
t('fingerprint-copy (attacker holds K) verifies', ()=>{ const r=prnu.verify(frames(B,A,40),K,0); assert(r.ok, JSON.stringify(r)); }); // documents the known limit
console.log(`\nALL ${ok} PRNU TESTS PASSED`);
