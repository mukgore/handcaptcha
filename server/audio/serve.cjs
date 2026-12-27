// Runs only the audio CAPTCHAs, without the video pool's private answers.
//   node server/audio/serve.cjs [port]   (default 8775)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { issueToken } = require('../sessions.cjs');
const { createAudioRoutes, AUDIO_CLIENT_DIRS } = require('./routes.cjs');
const { createRecords } = require('./records.cjs');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const files = new Map();
for (const [prefix, dir] of Object.entries({ ...AUDIO_CLIENT_DIRS,
    '/audio-records': path.join(__dirname, '..', '..', 'experiments', 'audio_records') })) for (const name of fs.readdirSync(dir)) {
    if (!TYPES[path.extname(name)]) continue;
    files.set(`${prefix}/${name}`, path.join(dir, name));
    if (name === 'index.html') [prefix, prefix + '/'].forEach(url => files.set(url, path.join(dir, name)));
}

const readJson = req => new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 2_000_000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
});
const sendJson = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
};
// AUDIO_EXPORT=0: attack-test target. Clients get only pass/fail and the reason;
// the scores go to the server log, so an attacker's claimed pass rate can be checked.
const exportReport = process.env.AUDIO_EXPORT !== '0';
// Keeps every session's result file when a database is configured (see records.cjs).
const records = process.env.DATABASE_URL
    ? createRecords({ databaseUrl: process.env.DATABASE_URL, key: process.env.RECORDS_KEY, sendJson }) : null;
const audio = createAudioRoutes({ issueToken, readJson, sendJson, exportReport, records,
    onResult: ({ fit, ...result }) => console.log('[attempt]', JSON.stringify(result)) });

const server = http.createServer(async (req, res) => {
    try {
        const { pathname } = new URL(req.url, 'http://localhost');
        if (await audio.handle(req, res, pathname)) return;
        const file = files.get(pathname);
        if (!file) return sendJson(res, 404, { error: 'not_found' });
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] + '; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(fs.readFileSync(file));
    } catch (error) {
        console.error(error);
        if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
    }
});

if (require.main === module) {
    const port = Number(process.argv[2] || process.env.PORT || 8775);
    // Hosts such as Render set PORT and connect from outside, so listen everywhere there.
    server.listen(port, process.env.PORT ? '0.0.0.0' : '127.0.0.1', () => console.log(
        `손가락: http://localhost:${port}/audio-finger/\n이어폰: http://localhost:${port}/audio-space/\n섞은 것: http://localhost:${port}/audio-mix/`));
}
module.exports = { server, audio, records, exportReport };
