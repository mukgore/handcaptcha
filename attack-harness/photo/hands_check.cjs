// Is each attack picture recognised as a hand by the site's own detector? Every picture is sent alone (tracker reset).
//   FRAMES=12 python3 photo_attack.py MODEL PHOTO FRAME_DIR 14 3 100     (once per photo)
//   node hands_check.cjs MP_DIR FRAME_DIR OUT.jsonl [WORKERS=4]
// MP_DIR: unpacked npm package @mediapipe/hands@0.4.1675469240. Settings are those of the deployed page.
'use strict';
const {chromium}=require('playwright'),fs=require('fs'),path=require('path');
const [,,MP,DIR,OUT,W=4]=process.argv;
(async()=>{const files=fs.readdirSync(DIR).sort(),q=[...files],res={};
await Promise.all([...Array(+W)].map(async()=>{
 const b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']}),p=await b.newPage();
 await p.route('http://x.test/**',r=>{const n=new URL(r.request().url()).pathname;if(n==='/')return r.fulfill({body:'<script src="/mp/hands.js"></script>',contentType:'text/html'});
  const f=n.startsWith('/mp/')?path.join(MP,n.slice(4)):path.join(DIR,n.slice(3));if(!fs.existsSync(f))return r.fulfill({status:404});r.fulfill({body:fs.readFileSync(f),contentType:f.endsWith('.js')?'text/javascript':f.endsWith('.wasm')?'application/wasm':f.endsWith('.jpg')?'image/jpeg':f.endsWith('.png')?'image/png':'application/octet-stream'})});
 await p.goto('http://x.test/');
 await p.evaluate(async()=>{window.h=new Hands({locateFile:f=>'/mp/'+f});h.setOptions({maxNumHands:1,modelComplexity:1,minDetectionConfidence:.35,minTrackingConfidence:.4});h.onResults(r=>window.R=r);await h.initialize();window.cv=document.createElement('canvas');cv.width=cv.height=480});
 for(let f;f=q.shift();)res[f]=await p.evaluate(async f=>{const i=new Image;i.src='/f/'+f;await i.decode();cv.getContext('2d').drawImage(i,0,0,480,480);h.reset();R=null;await h.send({image:cv});return R.multiHandLandmarks[0]?R.multiHandedness[0].score:null},f);
 await b.close()}));
const rows=files.map(f=>{const [kind,...m]=f.replace(/\.\w+$/,'').split('_'),k=+m.pop(),seed=+m.pop();return{kind,photo:m.join('_'),seed,k,recognized:!!res[f],score:res[f]?+res[f].toFixed(4):null}});
fs.writeFileSync(OUT,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
const sum={};for(const r of rows){const s=sum[r.kind]??=[0,0];s[0]+=r.recognized;s[1]++}console.log(JSON.stringify(sum))})();
