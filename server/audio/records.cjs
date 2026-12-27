// Keeps the result file of every session in Postgres, so that participants do
// not have to download and send it. On only when DATABASE_URL is set; the pages
// ask /api/audio/config and tell the visitor before anything is stored.
//
//   POST   /api/audio/record        from the pages (JSON, optionally gzipped)
//   GET    /api/audio/records       list            } Authorization:
//   GET    /api/audio/records/<id>  one result file } Bearer RECORDS_KEY
//   DELETE /api/audio/records/<id>  withdrawal      }
'use strict';
const crypto = require('crypto');
const { promisify } = require('util');
const gunzip = promisify(require('zlib').gunzip);
const { createLimiter, clientKey } = require('./limit.cjs');

const MAX_BODY = 4_000_000, MAX_JSON = 16_000_000; // three long attempts are about 3 MB of JSON
const MAX_DB_BYTES = 900_000_000;                  // the free database holds 1 GB
const REMEMBER_MS = 30 * 60 * 1000;
const ID = /^[0-9a-f-]{36}$/;
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : null);

function readBody(req) {
    return new Promise((resolve, reject) => {
        const parts = [];
        let size = 0;
        req.on('data', part => {
            size += part.length;
            if (size <= MAX_BODY) parts.push(part);
        });
        req.on('end', () => size > MAX_BODY ? reject(new Error('too_large')) : resolve(Buffer.concat(parts)));
        req.on('error', reject);
    });
}

function createRecords({ databaseUrl, key, sendJson, limiter = createLimiter({ challenges: 600 }) }) {
    const sql = require('postgres')(databaseUrl, { max: 3, onnotice: () => {} });
    let ready = null;
    const prepare = () => ready ??= sql`
        create table if not exists audio_records (
            id uuid primary key, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
            captcha text, participant text, outcome text, server_results jsonb not null, data jsonb not null)`
        .catch(error => { ready = null; throw error; });

    // What this server decided, by session. The file itself is written by the
    // browser, so a made-up one can be told apart by its missing entries here.
    const decided = new Map();
    const note = (sessionId, { passed, reason }) => {
        for (const [id, d] of decided) if (d.at < Date.now() - REMEMBER_MS) decided.delete(id); else break;
        decided.set(sessionId, { at: Date.now(), passed, reason });
    };

    async function save(req, res) {
        if (!limiter.take(clientKey(req), 'challenge')) return sendJson(res, 429, { error: 'too_many' });
        let data;
        try {
            let body = await readBody(req);
            if (body[0] === 0x1f && body[1] === 0x8b) body = await gunzip(body, { maxOutputLength: MAX_JSON });
            data = JSON.parse(body.toString('utf8').replaceAll('\\u0000', '')); // jsonb cannot hold NUL
        } catch { return sendJson(res, 400, { error: 'bad_record' }); }
        if (data?.format !== 'handcaptcha-audio' || !ID.test(data.id) || !data.consent) return sendJson(res, 400, { error: 'bad_record' });
        await prepare();
        const [{ size }] = await sql`select pg_database_size(current_database())::float8 as size`;
        if (size > MAX_DB_BYTES) { console.error('[record] database is full'); return sendJson(res, 507, { error: 'full' }); }
        const { id, ...rest } = data;
        const results = (Array.isArray(rest.attempts) ? rest.attempts : []).slice(0, 20).map(a => {
            const d = decided.get(a?.sessionId);
            return d ? { passed: d.passed, reason: d.reason } : null;
        });
        // A page that is closing sends a short version without attempts. Merging
        // keeps the attempts that were already stored.
        const closing = !Array.isArray(rest.attempts);
        await sql`insert into audio_records (id, captcha, participant, outcome, server_results, data)
            values (${id}, ${text(rest.captcha, 20)}, ${text(rest.participant, 20)}, ${text(rest.outcome, 20)}, ${sql.json(results)}, ${sql.json(rest)})
            on conflict (id) do update set updated_at = now(), outcome = excluded.outcome,
                server_results = case when ${closing} then audio_records.server_results else excluded.server_results end,
                data = case when ${closing} then audio_records.data || excluded.data else excluded.data end`;
        sendJson(res, 200, { saved: true });
    }

    const digest = value => crypto.createHash('sha256').update(value).digest();
    const allowed = req => Boolean(key) &&
        crypto.timingSafeEqual(digest(req.headers.authorization ?? ''), digest('Bearer ' + key));

    async function handle(req, res, pathname) {
        if (pathname === '/api/audio/record' && req.method === 'POST') { await save(req, res); return true; }
        const [, , id] = /^\/api\/audio\/records(\/([0-9a-f-]{36}))?$/.exec(pathname) || [];
        if (!pathname.startsWith('/api/audio/records')) return false;
        if (!allowed(req)) { sendJson(res, 401, { error: 'wrong_key' }); return true; }
        await prepare();
        if (id && req.method === 'GET') {
            const [row] = await sql`select data, server_results from audio_records where id = ${id}`;
            sendJson(res, row ? 200 : 404, row ? { ...row.data, id, serverResults: row.server_results } : { error: 'not_found' });
        } else if (id && req.method === 'DELETE') {
            const { count } = await sql`delete from audio_records where id = ${id}`;
            sendJson(res, count ? 200 : 404, { deleted: count });
        } else if (!id && req.method === 'GET') {
            sendJson(res, 200, { records: await sql`
                select id, created_at as "createdAt", captcha, participant, outcome, server_results as "serverResults",
                    data->'options' as options, (data->>'durationMs')::float8 as "durationMs", data->>'message' as message,
                    data->'device'->>'userAgent' as "userAgent",
                    jsonb_path_query_array(data, '$.attempts[*].result') as results,
                    jsonb_array_length(coalesce(data->'attempts', '[]')) as attempts
                from audio_records order by created_at desc limit 5000` });
        } else sendJson(res, 404, { error: 'not_found' });
        return true;
    }
    return { handle, note, close: () => sql.end({ timeout: 1 }) };
}
module.exports = { createRecords };
