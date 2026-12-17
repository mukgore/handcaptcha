# Attack harness

Measures the effect of the `server/` rewrite (see `docs/security_remediation_2026-12-17.md`)
against five distinct attacker classes. Each script starts its own copy of
the server (or, for #1, both the old and new architectures) on a throwaway
local port, attacks it, tears it down, and prints a result. None of this
talks to any deployed/public instance.

Run from the repo root (`g4-handcaptcha-source/`).

## Setup

**Ground truth for white-box scripts (1, 3, 6):** `attack_direct_readout.py`,
`attack_replay.py`, and `attack_circle_lookup.py` need the real
`*_landmarks.json` files to act as a legitimate human/attacker who already
has them (that's the scenario they're testing). These no longer live in
this repo (see `docs/security_remediation_2026-12-17.md`) — clone the
private `github.com/mukgore/handcaptcha-answers` repo as a sibling of this
one (`../handcaptcha-answers`), or set `ANSWERS_DIR` to wherever you put the
8 files. `attack_oracle_match.py` and `attack_mediapipe.py` don't need this
at all (by design — they never touch ground truth).

```
# pure-HTTP attacks (1-3): nothing beyond Python 3 stdlib + Node.js
python attack-harness/attack_direct_readout.py
python attack-harness/attack_oracle_match.py
python attack-harness/attack_replay.py

# MediaPipe attack (4): needs the packages below + the model file
pip install mediapipe opencv-python-headless numpy
# download the public hand_landmarker model bundle:
#   https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
# save it to attack-harness/models/hand_landmarker.task
python attack-harness/attack_mediapipe.py --trials 5

# HaMeR attack (5): needs a working HaMeR install + checkpoint (see that
# script's docstring) -- not runnable in a bare environment, same as the
# repo's own existing usability/codex/tools/prepare_hamer_colab.py
python attack-harness/attack_hamer.py --source <hamer_repo> --checkpoint <ckpt> --trials 5

# circle-tracking attack (6): ported from codex repo's g4_lab/pixel_ablation.py
# + circle_lookup.py; needs the ground truth above to build its reference library
python attack-harness/attack_circle_lookup.py
```

**Windows + non-ASCII username note:** MediaPipe Tasks' native loader can
fail to open a `model_asset_path` containing non-ASCII characters (seen when
the Windows user profile directory itself is non-ASCII). If
`attack_mediapipe.py` raises `FileNotFoundError` even though the file
exists, copy `hand_landmarker.task` to an ASCII-only path (e.g.
`C:\mp_model\hand_landmarker.task`) and set
`HAND_LANDMARKER_MODEL=C:\mp_model\hand_landmarker.task` before running.

## What each script measured, last run 2026-12-17

| # | Script | Attacker | Result against `server/index.cjs` |
|---|--------|----------|------------------------------------|
| 1 | `attack_direct_readout.py` | Reads `pool_manifest.json` + `*_landmarks.json` straight off the HTTP server, zero inference | **Blocked** (404) — confirmed still **succeeds in ~0.2s** against the OLD static-file architecture (`experiments/prod_live_motion/server.cjs`, the same exposure as the repo-root `hand_captcha_prod.html`) |
| 2 | `attack_oracle_match.py` | Floods `/api/match` with random poses as fast as possible, no self-throttling | Server accepted **150** queries in **19.0s** before killing the session (1654 more were rate-limited); 150 boolean samples of a 42-dimensional continuous target is not enough signal to reconstruct a pose by search |
| 3 | `attack_replay.py` | Records one real (here, ground-truth-fed) completed transition per clip, replays it when the same clip/frame-range recurs in a later session | Found a collision on the **2nd** subsequent session; replay was **rejected** (`reason: replay_detected`) |
| 4 | `attack_mediapipe.py` | Real `mediapipe` `HandLandmarker`, run frame-by-frame online against the public masked video itself | **0/2** trials passed (failed to even clear the stage-0 pose match — consistent with 작품설명서 표 9's own MediaPipe results against occlusion) |
| 5 | `attack_hamer.py` | Real HaMeR, same online protocol | Not executed here (needs an external HaMeR install); wired to reuse `attack_mediapipe.py`'s loop once available |
| 6 | `attack_circle_lookup.py` | Tracks only the visible occlusion circle (OpenCV contour, zero hand-pose modeling), matches it against a ground-truth-derived reference library to identify the clip, then drives the real API with that clip's known trajectory | Circle-only clip identification: **8/8**. Live API pass rate using that identification **3/8** fresh sessions (others caught by `replay_detected` once a transition repeated within the run) — see "Critical finding" below |

Re-running will reproduce #1, #2, #4 deterministically in substance (exact
timings vary); #3 and #6 depend on a random clip draw and may take a
different number of sessions to find a collision (8 clips, 2 drawn per
session — expect a collision within single-digit attempts almost always).

## Critical finding from #6 (now fixed for the live-HTTP channel)

Building #6's reference library originally just meant reading
`*_landmarks.json` straight out of `g4-handcaptcha-source`'s own working
tree — and that repository was **public** on GitHub, so `git clone` (or the
GitHub web UI) handed over the exact same bytes #1 blocks over HTTP, with no
need for any of #6's circle-tracking logic at all. That made "patch
`server/index.cjs`'s static whitelist" an incomplete fix: it closed one
leak channel while the same secret sat in a second one.

As a 2026-12-17 follow-up, the 8 `*_landmarks.json` files were moved to a
separate **private** repo (`github.com/mukgore/handcaptcha-answers`) and
removed from `g4-handcaptcha-source`'s current tree; `server/clips.cjs` and
these scripts now read `ANSWERS_DIR` instead (see `common.py`). Re-running
`attack_circle_lookup.py` without a clone of that private repo now fails at
its own step 1 (`FileNotFoundError`) — confirmed by removing `ANSWERS_DIR`
and re-running it.

**What is still NOT closed, by design decision (not an oversight) — see
`docs/security_remediation_2026-12-17.md`:**

1. **Git history.** The files are only gone from the *current* tree of this
   one branch. Every commit on `main` (and every commit on this branch
   before the deletion commit) still contains them byte-for-byte, and
   `main` is a public branch of a public repo — rewriting that history is a
   separate, destructive (force-push, breaks existing clones/forks/PRs)
   decision that was deliberately not bundled into this fix.
2. **One free pass per (clip, frame-range).** `attack_circle_lookup.py`'s
   own step 3 shows that *whoever* has ground truth (from the now-closed
   public-repo channel, or any other source) still gets exactly one
   undetected pass per transition before `scoring.fingerprintSegment`
   starts flagging repeats as `replay_detected`. That is a structural
   property of fingerprinting *submitted content after the fact* — it is
   not something any amount of server-side cleverness closes if the ground
   truth is available at all. The only real fix is making sure it isn't.
