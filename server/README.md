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
old links don't break). Whole clips are never served (`/video/`,
`/api/pool-videos`, `/lab` and `/crossfade` were removed on 2026-12-31; run them
from commit 7b9ed74). The build cuts the clips into per-stage segments
(`media.cjs`, needs ffmpeg; `ffmpeg-static` is installed if it is missing).
What was changed and measured: `../docs/static_photo_defense/README.md` (Korean).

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

## API

- `POST /api/challenge {hand, source?, camera?}` → `{sessionId, totalKeyframes, light, current}`.
  `current` = `{idx, mirror, kind, seconds, key}`: no clip name, frame number or coordinate.
  `camera` is the device name (403 `virtual_camera`), `light` the colours to show.
  429 above `CHALLENGES_PER_WINDOW` per address in 10 minutes.
- `GET /api/media/<sessionId>/<idx>` → the stage's video, AES-256-GCM: iv(12), ciphertext, tag(16);
  plaintext = length(4), mp4, padding. Only the current stage and the next one, six reads each;
  the next one's key comes with the reply that clears the current stage.
- `POST /api/match {sessionId, kfIdx, lm, frames?}` → `{matched, advanced?, next?, done?}`.
  Two matches in a row clear a stage; from stage 1 on the second must carry `frames`
  (`[{t, lm}]`, the recording of that stage, in real time). 60 s per stage.
- `POST /api/submit {sessionId, vitalSamples?, camera?}` → `{passed, reason?, token?}`. Uses the
  recordings already handed in. Passing needs the score, `motion_gate.cjs`, `hand_check.cjs`,
  `camera_check.cjs` and no replay. Details go to the log (`[verdict]`) or, with
  `EXPOSE_SCORES=1`, into the reply. `COLLECT_ONLY=1` stores the attempt instead of judging it.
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
  metrics, per-stage timing, `source`, replay flag) to
  `server/data/collected/<sessionId>.json` (gitignored) and responds with
  `{logged, scores, detection, anyReplay}`. For building a labeled human +
  multi-attack-type corpus ahead of a later ML-based metric-selection pass
  -- not a security mode, and the two are mutually exclusive in intent (a
  real deployment runs with `COLLECT_ONLY` unset).
- `EXPOSE_SCORES=1` — tests only: replies include scores and clip names. Never in production.
- `CHALLENGES_PER_WINDOW` — sessions one address may start in 10 minutes (default 40);
  its /24 (IPv6: /48) gets three times that.
- `CAMERA_LIGHT=enforce` — require the hand to reflect the page's colours. Off: the threshold has not been
  checked on real webcams.
- `PORT` — alternative to the CLI arg.

## Out of scope (do not deploy as-is)

- No TLS termination — put this behind a reverse proxy.
- No DDoS protection beyond the per-address session limit.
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
