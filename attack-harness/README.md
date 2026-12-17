# Attack harness

Measures the effect of the `server/` rewrite (see `docs/security_remediation_2026-12-17.md`)
against five distinct attacker classes. Each script starts its own copy of
the server (or, for #1, both the old and new architectures) on a throwaway
local port, attacks it, tears it down, and prints a result. None of this
talks to any deployed/public instance.

Run from the repo root (`g4-handcaptcha-source/`).

## Setup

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

Re-running will reproduce #1, #2, #4 deterministically in substance (exact
timings vary); #3 depends on a random clip draw and may take a different
number of sessions to find a collision (8 clips, 2 drawn per session —
expect a collision within single-digit attempts almost always).
