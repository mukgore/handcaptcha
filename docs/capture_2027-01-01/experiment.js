'use strict';
// Synthetic hand-skin-patch attack/defense experiment for capture_check.cjs.
// Models genuine capture vs injection vs fabrication, to exercise the server-side
// checks the real browser/app would feed. NOT a substitute for real-webcam data;
// it demonstrates the discriminators and their ceiling.
const cap = require('./capture_check.cjs');
const G = 16, NFR = 40, STEP = 550;
const NCOL = Number(process.argv[3]||6);        // challenge light steps
const PAL  = Number(process.argv[4]||4);        // palette size
const SPAN = STEP * NCOL;
const COLORS = [[255,120,120],[120,255,120],[120,120,255],[255,255,255],[255,255,120],[120,255,255]].slice(0,PAL);
const rnd = (a=1) => (Math.random()*2-1)*a, randn = () => { let s=0; for(let i=0;i<3;i++) s+=rnd(); return s/3*1.7; };
function lightSeq(){ const out=[]; while(out.length<NCOL){const c=Math.floor(Math.random()*PAL); if(c!==out.at(-1))out.push(c);} return {stepMs:STEP, colors:out.map(i=>COLORS[i])}; }
const share = c => { const s=c[0]+c[1]+c[2]||1; return [c[0]/s,c[1]/s,c[2]/s]; };

function prnuPattern(){ const k=new Array(G*G*3); for(let i=0;i<k.length;i++) k[i]=1+randn()*0.02; return k; } // fixed per camera
function makePatch(base, prnu, shot, tint){ // tint: per-channel additive (light reflection)
    const rgb=new Array(G*G*3);
    for(let y=0;y<G;y++)for(let x=0;x<G;x++){ const shade=1-0.12*(y/G); // smooth shading
        for(let c=0;c<3;c++){ const idx=(y*G+x)*3+c;
            let v=base[c]*shade; if(tint) v+=tint[c];
            if(prnu) v*=prnu[idx];
            if(shot) v+=randn()*shot;
            rgb[idx]=Math.max(0,Math.min(1,v)); } }
    return {g:G, rgb};
}
// mode: genuine | injection | clean | rndnoise | realtime
function session(mode){
    const light=lightSeq(); const base=[0.74+rnd(.05),0.55+rnd(.05),0.46+rnd(.05)];
    const cam=prnuPattern();                      // this device's sensor fingerprint
    const injCam=prnuPattern();                   // the (different) camera that shot the injected clip -- fixed per recording
    const recLight=lightSeq();                    // injection's DIFFERENT pre-recorded light
    const frames=[];
    for(let i=0;i<NFR;i++){ const t=i/(NFR-1)*SPAN;
        const liveC=share(light.colors[Math.min(NCOL-1,Math.floor(t/STEP))]);
        const recC =share(recLight.colors[Math.min(NCOL-1,Math.floor(t/STEP))]);
        const amb=[randn()*0.012,randn()*0.012,randn()*0.012]; // uncorrelated ambient colour drift
        const tintFrom=cs=>[ (cs[0]-1/3)*0.05+amb[0],(cs[1]-1/3)*0.05+amb[1],(cs[2]-1/3)*0.05+amb[2] ];
        let p;
        if(mode==='genuine')      p=makePatch(base,cam,0.012,tintFrom(liveC));
        else if(mode==='injection')p=makePatch(base,injCam,0.012,tintFrom(recC));          // real (fixed) sensor, WRONG light
        else if(mode==='clean')    p=makePatch(base,null,0,null);                         // flat fill, no noise
        else if(mode==='rndnoise') p=makePatch(base,null,0.012,tintFrom(share(COLORS[Math.floor(Math.random()*PAL)]))); // noise but no fixed PRNU, guessed light
        else /*realtime*/          p=makePatch(base,cam,0.012,tintFrom(liveC));            // ceiling: real sensor + LIVE light
        frames.push({t, patches:[p]});
    }
    return { frames, light };
}
function run(mode,N){ let pass=0; const reasons={}; const m={noiseRms:[],prnuCorr:[],lightR:[]};
    for(let k=0;k<N;k++){ const s=session(mode); const r=cap.evaluate(s.frames,s.light);
        if(r.ok)pass++; else reasons[r.why]=(reasons[r.why]||0)+1;
        if(Number.isFinite(r.noiseRms))m.noiseRms.push(r.noiseRms);
        if(Number.isFinite(r.prnuCorr))m.prnuCorr.push(r.prnuCorr);
        if(r.lightR!=null)m.lightR.push(r.lightR); }
    const med=a=>{a.sort((x,y)=>x-y);return a.length?a[a.length>>1]:NaN;};
    return {pass,N,reasons,noiseRms:med(m.noiseRms),prnuCorr:med(m.prnuCorr),lightR:med(m.lightR)};
}
const N=Number(process.argv[2]||40);
console.log(`thresholds: noise>=${cap.NOISE_MIN} prnu>=${cap.PRNU_MIN} light>=${cap.LIGHT_MIN} | challenge: ${NCOL} steps x ${PAL} colours  (N=${N} each)`);
for(const mode of ['genuine','injection','clean','rndnoise','realtime']){
    const r=run(mode,N);
    console.log(`${mode.padEnd(10)} pass ${String(r.pass).padStart(2)}/${r.N} | noiseRms ${r.noiseRms.toFixed(4)} prnuCorr ${r.prnuCorr.toFixed(3)} lightR ${(r.lightR||0).toFixed(3)} | ${JSON.stringify(r.reasons)}`);
}
