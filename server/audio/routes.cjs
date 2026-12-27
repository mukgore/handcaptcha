// HTTP routes for the audio CAPTCHAs. They are separate products with
// separate pages and endpoints (/api/audio/{finger,space,mix}/*); a
// session made by one is not accepted by the other.
//
// An attempt is cut into parts at the silent gaps:
//
//   part 0: sound ----gap----|commit|  part 1: sound ----gap----|commit|  part 2: sound
//
// The sound after a gap is only sent once the client has handed in the frames
// recorded during that gap. So nobody can listen to what comes next and
// interpolate backwards, and committed frames cannot be rewritten.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { motionFor } = require('./motion.cjs');
const { render, cue } = require('./synth.cjs');
const { createLimiter, clientKey, nameOf } = require('./limit.cjs');
const { calibrate, score, report, validHand } = require('./score.cjs');

const EARLY_COMMIT = .55; // the rest of the gap is time to fetch the next part
const END_MARGIN = .7;    // keep recording after the last sound: people lag
const SLACK_MS = 4000;    // network + start delay allowed in total
const TTL_MS = 2 * 60 * 1000, MAX_SESSIONS = 500, MAX_FRAMES = 1500;

// The instant, per part, up to which frames must be handed in to continue.
const commitTimes = motion => [...motion.gaps.map(([, end]) => end - EARLY_COMMIT), motion.duration + END_MARGIN];

function createAudioRoutes({ issueToken, readJson, sendJson, collectDir = null, exportReport = false, onResult = null, records = null, limiter = createLimiter() }) {
    const sessions = new Map();
    const sweep = () => { for (const [id, s] of sessions) if (s.expires < Date.now()) sessions.delete(id); };
    setInterval(sweep, 30_000).unref();

    function renderPart(s, k) {
        const { motion } = s, { gaps } = motion;
        return render(s.mode, motion.at, k ? gaps[k - 1][1] : 0, k === gaps.length ? motion.duration : gaps[k][0],
            { noiseUntil: s.gap === 'noise' && k < gaps.length ? gaps[k][1] : 0, quiet: s.gap === 'noise' }).toString('base64');
    }
    function issuePart(s) {
        const { motion, part: k } = s, { gaps } = motion, last = k === gaps.length;
        const start = k ? gaps[k - 1][1] : 0;
        const audio = s.ready ?? renderPart(s, k);
        s.ready = null;
        // Have the next sound waiting: rendering it on request took so long on a
        // small server that the sound came back late after the gap.
        if (!last) setTimeout(() => { s.ready = renderPart(s, k + 1); }, 300).unref();
        const commitAt = commitTimes(motion)[k];
        s.startedAt ??= Date.now();
        s.commitAt = commitAt;
        return { index: k, parts: gaps.length + 1, last, startAt: start, commitAt,
            audio };
    }

    async function challenge(req, res, mode) {
        const body = await readJson(req);
        const dims = mode === 'finger' ? 1 : mode === 'space' && body.dims === 3 ? 3 : 2;
        const { reader, error } = calibrate(mode, dims, body.calibration);
        if (error) return sendJson(res, 400, { error });
        const client = clientKey(req);
        if (limiter.full(client, 'pass') || !limiter.take(client, 'challenge')) {
            console.log('[limit] refused', nameOf(client));
            return sendJson(res, 429, { error: 'too_many' });
        }
        sweep();
        if (sessions.size >= MAX_SESSIONS) return sendJson(res, 503, { error: 'busy' });
        const sessionId = crypto.randomBytes(16).toString('hex');
        // Comparison condition for CAPTCHA 1: cover the gaps with noise.
        const gap = mode === 'finger' && body.gap === 'noise' ? 'noise' : 'silence';
        const s = { mode, gap, client, reader, motion: motionFor(mode, dims), part: 0, committed: 0, frames: [],
            source: typeof body.source === 'string' ? body.source.slice(0, 64) : 'unknown',
            expires: Date.now() + TTL_MS };
        sessions.set(sessionId, s);
        sendJson(res, 200, { sessionId, part: issuePart(s) });
    }

    async function next(req, res, mode) {
        const body = await readJson(req);
        const s = sessions.get(body.sessionId);
        if (!s || s.mode !== mode || s.expires < Date.now()) return sendJson(res, 404, { error: 'no_such_session' });
        const reject = error => { sessions.delete(body.sessionId); return sendJson(res, 409, { error }); };
        if (body.index !== s.part) return reject('wrong_part');
        // Holds the attempt to real time in both directions.
        const elapsed = Date.now() - s.startedAt;
        if (elapsed < s.commitAt * 1000 - 100) return reject('too_early');
        if (elapsed > s.commitAt * 1000 + SLACK_MS) return reject('too_late');

        let at = s.committed;
        for (const f of (Array.isArray(body.frames) ? body.frames : []).slice(0, MAX_FRAMES)) {
            if (!f || !Number.isFinite(f.t) || f.t <= at || f.t > s.commitAt + .05) continue;
            at = f.t;
            s.frames.push({ t: f.t, hand: validHand(s.mode, f.hand) ? f.hand : null, part: s.part });
        }
        s.committed = s.commitAt;
        s.part++;
        if (s.part <= s.motion.gaps.length) return sendJson(res, 200, { part: issuePart(s) });

        sessions.delete(body.sessionId);
        let result = score(s.mode, s.motion, s.reader, s.frames);
        // Checked again here: attempts started side by side all got a challenge.
        if (result.passed && !collectDir && !limiter.take(s.client, 'pass')) result = { ...result, passed: false, reason: 'too_many' };
        records?.note(body.sessionId, result);
        onResult?.({ client: nameOf(s.client), mode: s.mode, gap: s.gap, ...result });
        // The motion is never used again, so revealing it cannot help pass a later
        // attempt. It is still labelled data for training a bot: demo/study only.
        const extra = exportReport ? { report: report(s.mode, s.motion, s.reader, s.frames, result) } : {};
        if (collectDir) { // same contract as /api/submit: log, never decide
            const target = [];
            for (let t = 0; t <= s.motion.duration; t += .05) target.push(s.motion.at(t));
            fs.writeFileSync(path.join(collectDir, `audio-${body.sessionId}.json`), JSON.stringify({
                source: s.source, mode: s.mode, gap: s.gap, dims: s.motion.dims, loggedAt: Date.now(), result,
                gaps: s.motion.gaps, targetStepSec: .05, target, frames: s.frames }));
            const { passed, reason, ...scores } = result;
            return sendJson(res, 200, { done: true, logged: true, scores, ...extra });
        }
        const token = result.passed ? { token: issueToken(body.sessionId) } : {};
        // Scores and the fit are hints for tuning a bot, so without the export only
        // the outcome goes out. The reason stays: people need it to do better.
        const shown = exportReport ? result : { passed: result.passed, reason: result.reason };
        sendJson(res, 200, { done: true, ...shown, ...token, ...extra });
    }

    // Returns true when the request was one of ours.
    async function handle(req, res, pathname) {
        if (!pathname.startsWith('/api/audio/')) return false;
        if (pathname === '/api/audio/config' && req.method === 'GET') { sendJson(res, 200, { records: Boolean(records) }); return true; }
        if (await records?.handle(req, res, pathname)) return true;
        const cueName = /^\/api\/audio\/cue\/(\w+)\.wav$/.exec(pathname)?.[1];
        const wav = req.method === 'GET' && cueName && cue(cueName);
        if (wav) {
            res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Cache-Control': 'public, max-age=3600' });
            res.end(wav);
            return true;
        }
        const [, mode, action] = /^\/api\/audio\/(finger|space|mix)\/(challenge|next)$/.exec(pathname) || [];
        if (mode && req.method === 'POST') await (action === 'next' ? next : challenge)(req, res, mode);
        else sendJson(res, 404, { error: 'not_found' });
        return true;
    }
    return { handle, sessions }; // sessions: for tests only
}

// Pages and their files, as URL prefix -> directory.
const CLIENTS = path.join(__dirname, '..', '..', 'experiments');
const AUDIO_CLIENT_DIRS = {
    '/audio-finger': path.join(CLIENTS, 'audio_finger'),
    '/audio-space': path.join(CLIENTS, 'audio_space'),
    '/audio-mix': path.join(CLIENTS, 'audio_mix'),
    '/audio-common': path.join(CLIENTS, 'audio_common'),
};

module.exports = { createAudioRoutes, commitTimes, AUDIO_CLIENT_DIRS };
