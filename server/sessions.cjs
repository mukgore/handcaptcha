// In-memory session + one-time-token store. Single-process only -- fine for
// a research/exhibition demo, not for a multi-instance production deployment
// (see server/README.md "out of scope" list).
'use strict';
const crypto = require('crypto');

const SESSION_TTL_MS = 10 * 60 * 1000; // 10 min: generous for a ~13s-median human session
const TOKEN_TTL_MS = 2 * 60 * 1000;
// Caps the number of yes/no guesses an attacker can extract out of /api/match
// per keyframe before the session is killed. A real attempt needs only a
// handful of polls (MATCH_HOLD_MS-spaced) to settle once a hand is actually
// in roughly the right pose; this is sized for generous human retries, not
// for a boundary-search oracle attack (see attack-harness/attack_oracle_match.py).
const MAX_MATCH_ATTEMPTS_PER_KEYFRAME = 150;
// A realistic attacker is assumed to run its hand-pose model online, one
// camera frame at a time (HaMeR-class per-frame inference, not the paper's
// offline 10-hour Colab batch job) -- so the defense cannot rely on the
// attacker being slow overall. What the server CAN enforce directly is how
// often it will answer the yes/no oracle at /api/match, independent of how
// fast the attacker's own model runs. 120ms is below the original client's
// own MATCH_HOLD_MS (200ms) debounce, so it never slows down a real human.
const MIN_MATCH_POLL_INTERVAL_MS = 120;

const MAX_STAGE_MS = 60 * 1000; // slowest recorded participant needed 14 s for one stage

// Challenges per address: every challenge shows a little of the pool and is one more
// try at the pose oracle. Generous for a demo table where people share one address.
const CHALLENGE_WINDOW_MS = 10 * 60 * 1000;
const CHALLENGES_PER_WINDOW = Number(process.env.CHALLENGES_PER_WINDOW || 40);
const challenges = new Map(); // address -> [time,...]
// A neighbourhood (IPv4 /24, IPv6 /48) shares a limit three times as large, because
// changing address inside one is free for many hosts.
function network(address) {
    const a = String(address).replace(/^::ffff:/, '');
    return a.includes(':') ? a.split(':').slice(0, 3).join(':') + '::/48' : a.split('.').slice(0, 3).join('.') + '.0/24';
}
function allowChallenge(address) {
    const now = Date.now(), counts = [[address, CHALLENGES_PER_WINDOW], [network(address), CHALLENGES_PER_WINDOW*3]]
        .map(([key, limit]) => ({ key, limit, times: (challenges.get(key) || []).filter(t => now - t < CHALLENGE_WINDOW_MS) }));
    const ok = counts.every(c => c.times.length < c.limit);
    for (const { key, times } of counts) { if (ok) times.push(now); challenges.set(key, times); }
    return ok;
}

const sessions = new Map(); // sessionId -> session record
const tokens = new Map();   // token -> {sessionId, expiresAt, consumed}
// Rolling per-(clipId,fromKf,toKf) fingerprint cache for replay detection
// (see scoring.cjs fingerprintSegment + docs/security_remediation_2026-12-17.md
// §"단순 공격": an attacker who records one real human's successful
// trajectory once can otherwise replay that exact recording forever, since
// the masked video for a given clip_id never changes. Bounded size so it
// can't grow without end.
const FINGERPRINT_CACHE_MAX_PER_KEY = 200;
const fingerprints = new Map(); // "clipId:fromKf:toKf" -> [fingerprint,...]

function sweep() {
    const now = Date.now();
    for (const [id, s] of sessions) if (s.expiresAt < now) sessions.delete(id);
    for (const [a, times] of challenges) if (now - times.at(-1) > CHALLENGE_WINDOW_MS || !times.length) challenges.delete(a);
    for (const [t, rec] of tokens) if (rec.expiresAt < now) tokens.delete(t);
}
setInterval(sweep, 60 * 1000).unref();

function createSession(keyframes) {
    const sessionId = crypto.randomBytes(16).toString('hex');
    sessions.set(sessionId, {
        sessionId,
        keyframes, // [{clipId, frameIdx, allBaseLm}] -- never serialized back to the client
        matchAttempts: new Array(keyframes.length).fill(0),
        createdAt: Date.now(),
        expiresAt: Date.now() + SESSION_TTL_MS,
        submitted: false,
    });
    return sessionId;
}

function getSession(sessionId) {
    const s = sessions.get(sessionId);
    if (!s || s.expiresAt < Date.now()) return null;
    return s;
}

// Returns {ok:true} or {ok:false, reason:'rate_limited'|'attempt_cap'}.
function noteMatchAttempt(session, kfIdx) {
    if (kfIdx < 0 || kfIdx >= session.matchAttempts.length) return { ok: false, reason: 'bad_keyframe' };
    const now = Date.now();
    session.lastMatchPollAt = session.lastMatchPollAt || new Array(session.matchAttempts.length).fill(0);
    if (now - session.lastMatchPollAt[kfIdx] < MIN_MATCH_POLL_INTERVAL_MS) {
        return { ok: false, reason: 'rate_limited' };
    }
    session.lastMatchPollAt[kfIdx] = now;
    session.matchAttempts[kfIdx]++;
    if (session.matchAttempts[kfIdx] > MAX_MATCH_ATTEMPTS_PER_KEYFRAME) return { ok: false, reason: 'attempt_cap' };
    return { ok: true };
}

// `fp` is a short string/number digest from scoring.fingerprintSegment().
// `fromFrameIdx`/`toFrameIdx` must be the clip's own intrinsic frame indices
// (stable across sessions), NOT a session-local stage index -- the caller
// (server/index.cjs handleSubmit) is responsible for that distinction.
// Returns true if `fp` is a near-duplicate of one already recorded for this
// exact (clipId, fromFrameIdx, toFrameIdx) triple -- i.e. "this looks like
// the same recording played back again", not merely "another passing attempt".
function isReplay(clipId, fromFrameIdx, toFrameIdx, fp) {
    const key = `${clipId}:${fromFrameIdx}:${toFrameIdx}`;
    const bucket = fingerprints.get(key);
    return !!(bucket && bucket.includes(fp));
}
function rememberFingerprint(clipId, fromFrameIdx, toFrameIdx, fp) {
    const key = `${clipId}:${fromFrameIdx}:${toFrameIdx}`;
    let bucket = fingerprints.get(key);
    if (!bucket) { bucket = []; fingerprints.set(key, bucket); }
    bucket.push(fp);
    if (bucket.length > FINGERPRINT_CACHE_MAX_PER_KEY) bucket.shift();
}

const TOKEN_SECRET = process.env.CAPTCHA_TOKEN_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.CAPTCHA_TOKEN_SECRET) {
    console.warn('[sessions] CAPTCHA_TOKEN_SECRET not set -- using a random secret for this process '
        + '(fine for local/demo runs; set the env var explicitly before running multiple server '
        + 'instances behind a load balancer, or tokens signed by one instance will fail verification on another).');
}

function issueToken(sessionId) {
    const id = crypto.randomBytes(16).toString('hex');
    const expiresAt = Date.now() + TOKEN_TTL_MS;
    const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(`${id}.${sessionId}.${expiresAt}`).digest('hex');
    const token = `${id}.${expiresAt}.${sig}`;
    tokens.set(token, { sessionId, expiresAt, consumed: false });
    return token;
}

// Returns {ok:true} once, then {ok:false, reason:'already_consumed'|'expired'|'invalid'}.
function consumeToken(token) {
    const parts = typeof token === 'string' ? token.split('.') : null;
    if (!parts || parts.length !== 3) return { ok: false, reason: 'invalid' };
    const rec = tokens.get(token);
    if (!rec) return { ok: false, reason: 'invalid' };
    if (rec.consumed) return { ok: false, reason: 'already_consumed' };
    if (rec.expiresAt < Date.now()) return { ok: false, reason: 'expired' };
    rec.consumed = true;
    return { ok: true };
}

module.exports = {
    createSession, getSession, noteMatchAttempt, issueToken, consumeToken,
    isReplay, rememberFingerprint, allowChallenge, MAX_STAGE_MS,
    MAX_MATCH_ATTEMPTS_PER_KEYFRAME, MIN_MATCH_POLL_INTERVAL_MS,
};
