// Build-time step for hosted deployments (Render, etc.): clones the private
// github.com/mukgore/handcaptcha-answers repo into server/private_answers/
// using a short-lived GitHub PAT supplied as an env var, so ANSWERS_DIR has
// something to read when the server starts. No-ops locally (where the
// files are usually just copied in by hand -- see server/README.md).
//
// Required env vars (set these in the host's dashboard as secrets, never
// committed): ANSWERS_REPO_TOKEN (a GitHub PAT with read access to
// mukgore/handcaptcha-answers; fine-grained, repo-scoped, short expiry).
// Optional: ANSWERS_REPO (defaults to mukgore/handcaptcha-answers).
'use strict';
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const token = process.env.ANSWERS_REPO_TOKEN;
const repo = process.env.ANSWERS_REPO || 'mukgore/handcaptcha-answers';
const dest = path.join(__dirname, 'private_answers');

// Cut the pool videos into the per-stage segments the server hands out (server/media.cjs).
function cutSegments() { execSync(`node "${path.join(__dirname, 'index.cjs')}" --build`, { stdio: 'inherit' }); }

if (!token) {
    console.log('[fetch_answers] ANSWERS_REPO_TOKEN not set -- skipping (expected for local dev; ' +
        'server/clips.cjs will fail to load clips if server/private_answers/ is also empty).');
    process.exit(0);
}
if (fs.existsSync(dest) && fs.readdirSync(dest).some(f => f.endsWith('_landmarks.json'))) {
    console.log('[fetch_answers] server/private_answers/ already has landmark files -- skipping clone.');
    cutSegments();
    process.exit(0);
}

const tmp = path.join(__dirname, '.answers_clone_tmp');
fs.rmSync(tmp, { recursive: true, force: true });
execSync(`git clone --depth 1 https://x-access-token:${token}@github.com/${repo}.git "${tmp}"`,
    { stdio: ['ignore', 'inherit', 'inherit'] });
fs.mkdirSync(dest, { recursive: true });
for (const f of fs.readdirSync(tmp)) {
    if (f.endsWith('_landmarks.json')) fs.copyFileSync(path.join(tmp, f), path.join(dest, f));
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log('[fetch_answers] copied ' + fs.readdirSync(dest).length + ' file(s) into ' + dest);
cutSegments();
