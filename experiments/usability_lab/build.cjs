// Builds run.html = the deployed client, byte for byte, plus two extra tags.
// The deployed file itself is never edited. Run: node experiments/usability_lab/build.cjs
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const base = path.join(__dirname, '..', 'secure_server_smooth', 'index.html');
const html = fs.readFileSync(base, 'utf8').replace(/\r\n/g, '\n');
const css = '<link rel="stylesheet" href="/lab/lab.css">\n</head>', js = '<script src="/lab/lab.js"></script>\n</body>';
if (html.split('</head>').length !== 2 || html.split('</body>').length !== 2) throw new Error('base layout changed');
fs.writeFileSync(path.join(__dirname, 'run.html'), html.replace('</head>', () => css).replace('</body>', () => js));
console.log('built from', crypto.createHash('sha256').update(html).digest('hex').slice(0, 12));
