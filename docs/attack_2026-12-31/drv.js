// tiny persistent browser: node drv.js <port> <mode nocam|fake> ; POST a JS body with page,ctx in scope
const {chromium}=require('playwright'),http=require('http'),fs=require('fs'),path=require('path');
const MP=__dirname+'/mp/';
exports.route=async c=>{ // unpkg blocked here: serve identical npm files
 await c.route('https://unpkg.com/**',r=>{const m=new URL(r.request().url()).pathname.match(/@mediapipe\/(\w+)@([\d.]+)\/(.*)/);
  const f=`${MP}mediapipe-${m[1]}-${m[2]}/package/${m[3]}`;
  const t={js:'text/javascript',wasm:'application/wasm'}[f.split('.').pop()]||'application/octet-stream';
  fs.existsSync(f)?r.fulfill({body:fs.readFileSync(f),contentType:t,headers:{'access-control-allow-origin':'*'}}):r.abort();});
 await c.route(/fonts\.googleapis/,r=>r.abort());};
exports.launch=(cam,extra=[])=>chromium.launch({args:['--autoplay-policy=no-user-gesture-required','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist',...(cam?['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']:[]),...extra]});
if(require.main===module)(async()=>{
 const cam=process.argv[3]!=='nocam',b=await exports.launch(cam);
 const UA=(await (await b.newPage()).evaluate(()=>navigator.userAgent)).replace('Headless','')+' HandcaptchaAttackTest/'+(process.argv[4]||'L1');
 const ctx=await b.newContext({userAgent:UA,viewport:{width:1280,height:800},permissions:cam?['camera']:[]});await exports.route(ctx);
 const page=await ctx.newPage();const log=[];page.on('console',m=>log.push(m.text().slice(0,300)));page.on('pageerror',e=>log.push('ERR '+e.message));
 http.createServer((q,s)=>{let d='';q.on('data',x=>d+=x);q.on('end',async()=>{try{const f=new (Object.getPrototypeOf(async()=>{}).constructor)('page','ctx','log',d);s.end(JSON.stringify(await f(page,ctx,log),null,1)??'ok')}catch(e){s.end('EXC '+e.message)}})}).listen(+process.argv[2]);
})();
