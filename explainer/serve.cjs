// Minimal static server for the HandCaptcha attack/defense explainer.
// Different from the other Render services (which are captcha/defense servers):
// this one only teaches, serving a single self-contained explainer page.
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, 'public');
const PORT = process.env.PORT || 10000;
const TYPES = { '.html': 'text/html; charset=utf-8', '.png': 'image/png',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || '/').split('?')[0]);
  if (p === '/' || p === '') p = '/index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'public, max-age=300' });
    res.end(buf);
  });
}).listen(PORT, '0.0.0.0', () => console.log('explainer listening on ' + PORT));
