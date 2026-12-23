# Server-side verification backend

Closes the vulnerabilities documented in
`../docs/security_remediation_2026-12-17.md`: the client no longer ever
receives per-frame ground-truth coordinates, the scoring inputs are private,
and pass/fail + one-time-token issuance happen here, not in the browser.

## Run

```
node server/index.cjs [port]       # default 8773
node server/smoke_test.cjs [port]  # white-box end-to-end check (spawns its own server)
```

## Deploying (public URL)

This is a Node server with in-memory state, not a static site -- GitHub
Pages can't host it. To get a real public link (e.g. on Render's free
tier):

1. Create a GitHub fine-grained PAT scoped to **read-only, contents**
   access on `mukgore/handcaptcha-answers` only (Settings → Developer
   settings → Personal access tokens → Fine-grained tokens). Short expiry
   is fine -- `server/fetch_answers.cjs` only runs once per deploy.
2. New Web Service on Render, connect this GitHub repo, branch
   `security/server-side-verification`.
   - Build Command: `node server/fetch_answers.cjs`
   - Start Command: `node server/index.cjs`
   - Environment variables (set as secrets): `ANSWERS_REPO_TOKEN` (the PAT
     from step 1), `CAPTCHA_TOKEN_SECRET` (any random string you generate).
3. Deploy. Render assigns the port via its own `PORT` env var, which
   `index.cjs` already reads.

Free-tier instances spin down after inactivity -- the first request after
a while can take ~30-60s to cold-start.

Serves the production client at `/` -- unified on the "smooth" (Motion
Graphs-style pose-matched splice, `server/transitions.cjs`) build 2026-12-19,
since it never scores worse than the arbitrary-cut splice at the single
cross-clip junction and sometimes meaningfully better, at no cost to any
security property. `/smooth/` is the same build at an explicit path (kept so
old links don't break). `/crossfade/` is still mounted but **not a second
public link** -- it exists only so `attack-harness/` can still run an
ablation comparison against the old splice behavior. Also serves the pool's
`.mp4` files at `/video/<file>`, a pool-filename-only prefetch hint at
`/api/pool-videos` (client warms the HTTP cache for the whole pool on page
load -- see its doc comment in `index.cjs` for why that's safe), the shared
onboarding image at `/assets/intro-illustration.png`, and the API below.

The client UI/UX is ported from `experiments/first-use/` (the
richest/most-current build at the time — prod isn't; see its own
`index.html`'s 제작 정보 timeline), not the plainer `hand_captcha_prod.html`-
style layout this file used to have: onboarding illustration, palm-facing
auto-detection (`handOrientation()`), two-hand closer-hand selection
(inlined from `experiments/prod_usability_v5/selector.js`), a progress bar,
camera reconnect/error handling, a credits dialog, and a result-JSON
download button. What's swapped out is only the data/scoring layer -- local
`pool_manifest.json`/`*_landmarks.json` fetch, local `findKeyframes`/
`angleErr`/`computeScores`, and `first-use`'s own `study.js` A/B
instrumentation are gone, replaced by this server's `/api/challenge`,
`/api/match` polling, and `/api/submit`.
`pool_manifest.json` is read straight off disk (clip metadata only, not
secret). Every `*_landmarks.json` (the actual ground truth) is read from
`ANSWERS_DIR` — **not** this repo — and is not reachable over HTTP; don't add
it back to the static whitelist in `index.cjs`, and don't copy landmark
files back into this repo's tracked tree (see "Ground truth location" below
for why).

### Ground truth location

`ANSWERS_DIR` (env var, default `server/private_answers/`, gitignored) must
point at a local copy of the 8 `*_landmarks.json` files. These used to live
at this repo's root and were publicly committed there — see
`../docs/security_remediation_2026-12-17.md`'s public-repository-exposure
finding for why that defeated this whole server regardless of what it
serves over HTTP. They now live in the separate private repo
`github.com/mukgore/handcaptcha-answers`; clone it and point `ANSWERS_DIR`
at it, or copy its files into `server/private_answers/` for local dev
(`node server/smoke_test.cjs` and the attack-harness both already expect one
of those two locations to have the files — see `attack-harness/common.py`'s
`ANSWERS_DIR`).

## Audio CAPTCHAs

Three separate audio-only CAPTCHAs are mounted at `/audio-finger/`,
`/audio-space/` and `/audio-mix/`, with their own API under
`/api/audio/{finger,space,mix}/`. They
need no clips or private answers. See `audio/README.md`.

## API

- `POST /api/challenge {hand, transitionMode?, source?}` → `{sessionId, totalKeyframes, current}` —
  picks 2 of the pool's clips server-side and reveals only stage 0's public
  descriptor (video file / mirror / time), never a coordinate.
  `transitionMode`: `'crossfade'` or `'smooth'` (server-side fallback when
  omitted is `'crossfade'`, for backward compatibility with callers that
  predate the smooth build -- the production client always sends `'smooth'`
  explicitly now). Only affects where the single cross-clip splice lands
  (`buildKeyframes()`/`transitions.cjs`). `source`: free-text label (e.g. `"human"`,
  `"attack_mediapipe"`) for `COLLECT_ONLY` logging only — never trusted for
  any security decision.
- `POST /api/match {sessionId, kfIdx, lm}` → `{matched, advanced?, next?, done?}` —
  boolean-only oracle, rate-limited to one accepted query per
  `MIN_MATCH_POLL_INTERVAL_MS` (120ms) and capped at
  `MAX_MATCH_ATTEMPTS_PER_KEYFRAME` (150) per stage (`sessions.cjs`). The
  *next* stage's descriptor is only revealed once the current one is
  confirmed matched (serial reveal, see docs for the multi-step-CAPTCHA
  prior art this follows).
- `POST /api/submit {sessionId, segments, vitalSamples?}` → score breakdown +
  `token` if passed. Refuses to score anything unless the server's own stage
  tracker shows every stage was actually matched first (`stages_not_cleared`),
  and rejects any segment whose trajectory fingerprint matches a previously
  accepted one for that exact clip/frame-range (`replay_detected`) --
  **unless `COLLECT_ONLY=1`** (see below), where a repeat is logged (not
  rejected) and the whole pass/fail path is skipped entirely.
  `vitalSamples` (optional): `[{t, meanR, meanG, meanB, texture}]`, one per
  tracked camera frame, sampled client-side from a small skin patch near the
  wrist landmark across the whole session -- exploring whether the feed is a
  genuine live camera vs. an injected/virtual-camera synthetic one (frame-
  timing jitter, patch noise texture, rPPG pulse signature; see
  `server/vitals.cjs`'s doc comment and `docs/security_remediation_2026-12-17.md`).
  Surfaced at `result.advisory.vitals`; **never gates pass/fail** -- same
  advisory-only posture as `segmentRamps`, logged to build an attacker-vs-
  human corpus before any of it is considered for promotion to a real check.
- `POST /api/consume {token}` → one-time use; stands in for whatever a real
  deployment gates behind the CAPTCHA.

## Environment

- `CAPTCHA_TOKEN_SECRET` — HMAC key for token signing. Set this explicitly
  before running more than one server instance (e.g. behind a load
  balancer) — without it, each process generates its own random secret and
  tokens won't verify across instances.
- `ANSWERS_DIR` — directory holding the 8 `*_landmarks.json` files. Default
  `server/private_answers/`. See "Ground truth location" above.
- `COLLECT_ONLY=1` — 2차 확장 계획 §C. `/api/submit` never computes pass/fail
  or issues a token; it just writes the full raw record (segments, computed
  metrics, per-stage timing, `source`, `transitionMode`, replay flag) to
  `server/data/collected/<sessionId>.json` (gitignored) and responds with
  `{logged, scores, detection, anyReplay}`. For building a labeled human +
  multi-attack-type corpus ahead of a later ML-based metric-selection pass
  -- not a security mode, and the two are mutually exclusive in intent (a
  real deployment runs with `COLLECT_ONLY` unset).
- `PORT` — alternative to the CLI arg.

## Out of scope (do not deploy as-is)

- No TLS termination — put this behind a reverse proxy.
- No per-IP rate limiting / DDoS protection.
- In-memory, single-process session/token/fingerprint store
  (`sessions.cjs`) — a restart loses all state, and it does not
  horizontally scale. Swap in Redis/a real DB before running more than one
  instance.
- No defense against a replay performed by pointing a real camera at a
  screen playing a recording (a "presentation attack" in the liveness-
  detection literature — materially harder than the in-browser replay this
  closes; see the sources cited in the docs).
- An attacker who already has ground truth for a given clip/transition from
  *any* source (not just the old public-repo exposure this follow-up
  closed) still gets exactly one free, undetectable pass per
  (clip, frame-range) before `scoring.fingerprintSegment` starts catching
  repeats — see `attack-harness/attack_circle_lookup.py`'s result.
- `hand_captcha_prod.html` at this repo's root no longer works standalone
  on *this branch* (its `fetch()` calls for `*_landmarks.json` now 404,
  same as everything else) — it was never modified, but the ground-truth
  files it depends on were moved off this branch's tree. `main` is
  untouched and the live/paper demo there is unaffected. `g4-handcaptcha-
  source`'s **git history** (reachable from `main` and from commits before
  this branch's deletion commit) still contains every `*_landmarks.json`
  byte-for-byte; purging that is a separate, destructive (history-
  rewriting, force-push) decision, not done as part of this fix — see the
  docs' residual-risk section.
