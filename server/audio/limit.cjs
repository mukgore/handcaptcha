// How often one address may ask for a challenge and be let through. In memory,
// so it resets on restart and is per process. It slows a bot down; an attacker
// with many addresses is not stopped.
'use strict';
const crypto = require('crypto');
const WINDOW_MS = 10 * 60 * 1000, MAX_KEYS = 20_000;
const number = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback);

// Everybody behind one school or event network shares an address, so raise
// these there: AUDIO_MAX_CHALLENGES, AUDIO_MAX_PASSES (per 10 minutes).
function createLimiter({ challenges = number(process.env.AUDIO_MAX_CHALLENGES, 30),
    passes = number(process.env.AUDIO_MAX_PASSES, 5), now = Date.now } = {}) {
    const max = { challenge: challenges, pass: passes }, seen = new Map();
    const recent = (key, kind) => {
        const times = (seen.get(kind + key) ?? []).filter(t => t > now() - WINDOW_MS);
        if (times.length) seen.set(kind + key, times); else seen.delete(kind + key);
        return times;
    };
    const full = (key, kind) => recent(key, kind).length >= max[kind];
    // Counts one use. False when none is left.
    const take = (key, kind) => {
        if (full(key, kind) || (!seen.has(kind + key) && seen.size >= MAX_KEYS)) return false;
        seen.set(kind + key, [...recent(key, kind), now()]);
        return true;
    };
    setInterval(() => { for (const [k, times] of seen) if (times.at(-1) <= now() - WINDOW_MS) seen.delete(k); }, 60_000).unref();
    return { full, take };
}

// Render puts Cloudflare in front, which overwrites this header. Anywhere else a
// visitor could write it themselves, so it is only read there or with TRUST_PROXY=1.
let warned = false;
function clientKey(req) {
    const trusted = process.env.RENDER || process.env.TRUST_PROXY === '1';
    if (trusted && !req.headers['cf-connecting-ip'] && !warned) {
        warned = true;
        console.warn('[limit] no cf-connecting-ip header: visitors behind the proxy share one limit');
    }
    const ip = String((trusted && req.headers['cf-connecting-ip']) || req.socket.remoteAddress).replace(/^::ffff:/, '');
    if (!ip.includes(':')) return ip;
    // One IPv6 household usually owns a whole /64.
    const [head, tail] = ip.split('::'), left = head.split(':'), right = tail ? tail.split(':') : [];
    const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    return full.slice(0, 4).map(part => parseInt(part || '0', 16).toString(16)).join(':') + '::/64';
}
// For logs: tells addresses apart without writing them down.
const salt = crypto.randomBytes(16);
const nameOf = key => crypto.createHash('sha256').update(salt).update(key).digest('hex').slice(0, 8);
module.exports = { createLimiter, clientKey, nameOf };
