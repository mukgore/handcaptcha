// The pool videos as short, exactly cut segments, one per stage transition.
//
// Whole clips are never served. At build time (server/fetch_answers.cjs) every
// segment any session can need is cut from the source clips; at run time a
// session gets segment k encrypted with its own one-time key, and the key only
// after stage k-1 was matched (server/index.cjs). See
// docs/static_photo_defense/README.md section 3.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');

const DIR = path.join(__dirname, 'private_media'); // gitignored
const SIZE = 720, STILL_FRAMES = 3, PAD = 128 * 1024;

const name = s => `${s.clipId}_${s.from}_${s.to}.mp4`;

function ffmpegPath() {
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return 'ffmpeg'; } catch {}
    const tools = path.join(__dirname, '.tools'), bin = path.join(tools, 'node_modules', 'ffmpeg-static', 'ffmpeg');
    if (!fs.existsSync(bin)) {
        console.log('[media] ffmpeg not found, installing ffmpeg-static');
        fs.mkdirSync(tools, { recursive: true });
        execFileSync('npm', ['install', '--prefix', tools, '--no-save', '--no-audit', '--no-fund', 'ffmpeg-static@5.2.0'], { stdio: 'inherit' });
    }
    return bin;
}

// segments: [{clipId, videoPath, from, to}] in source-video frame numbers; from===to is a still.
async function build(segments) {
    fs.mkdirSync(DIR, { recursive: true });
    const todo = segments.filter(s => !fs.existsSync(path.join(DIR, name(s))));
    if (!todo.length) return;
    const ffmpeg = ffmpegPath(), t0 = Date.now(), queue = [...todo];
    await Promise.all(Array.from({ length: Math.min(4, os.cpus().length) }, async () => {
        for (let s; (s = queue.shift());) {
            const out = path.join(DIR, name(s)), tmp = out + '.tmp.mp4';
            const vf = `select=between(n\\,${s.from}\\,${s.to}),setpts=N/30/TB,scale=${SIZE}:${SIZE}` +
                (s.from === s.to ? `,tpad=stop_mode=clone:stop=${STILL_FRAMES - 1}` : '');
            await new Promise((resolve, reject) => execFile(ffmpeg, ['-v', 'error', '-y', '-i', s.videoPath, '-vf', vf, '-r', '30',
                '-an', '-map_metadata', '-1', '-c:v', 'libx264', '-preset', 'fast', '-crf', '23', '-pix_fmt', 'yuv420p',
                '-movflags', '+faststart', tmp], error => error ? reject(error) : resolve()));
            fs.renameSync(tmp, out);
        }
    }));
    console.log(`[media] cut ${todo.length} segments in ${Math.round((Date.now() - t0)/1000)}s`);
}

const cache = new Map();
function read(segment) {
    const file = name(segment);
    if (!cache.has(file)) cache.set(file, fs.readFileSync(path.join(DIR, file)));
    return cache.get(file);
}

// iv(12) | ciphertext | tag(16). Plaintext: length(4) | mp4 | zero padding. Every
// segment fits one 128 KiB block, so the size does not tell which clip comes next.
function seal(segment, key) {
    const data = read(segment), plain = Buffer.alloc(Math.ceil((data.length + 4)/PAD)*PAD);
    plain.writeUInt32BE(data.length, 0); data.copy(plain, 4);
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
    return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
}

module.exports = { build, seal };
