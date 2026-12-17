"""Attack 6: the existing circle-tracking / mask-centroid attack, ported
from the codex repo (hand-captcha-research, branch `main`,
g4_lab/pixel_ablation.py + g4_lab/circle_lookup.py) and run live against
the new server.

This is NOT a hand-pose model. It never tries to reconstruct a finger. It
(1) detects the visible black occlusion circle in actual MP4 pixels via
plain OpenCV contour finding (ported verbatim from pixel_ablation.py's
_detect_circle), (2) builds a reference library of each of the 8 pool
clips' own circle trajectories by reproducing the CAPTCHA's own masking
formula (ported from circle_lookup.py's _legacy_circle, q=1.95), and
(3) nearest-neighbor matches the query circle trajectory against that
library to identify which of the 8 known clips is being shown.

IMPORTANT, and the actual point of this script: building step (2)'s
reference library requires the real ground-truth landmarks for all 8
clips. The original codex script read them from a LOCAL COPY the
researcher already had. THIS SCRIPT ORIGINALLY read the exact same files
straight out of `g4-handcaptcha-source`'s own working tree -- and that
repository was PUBLIC on GitHub (confirmed via
`gh repo view mukgore/handcaptcha --json isPrivate` -> false) with the
*_landmarks.json files sitting in its current tree, so `git clone` (or
even the GitHub web UI) got them with no need to call this script's own
circle-tracking logic at all. That finding is what the 2026-12-17 follow-up
fix addresses: those 8 files were moved to a separate PRIVATE repository
(github.com/mukgore/handcaptcha-answers) and removed from
g4-handcaptcha-source's current tree (server/clips.cjs and this script both
now read ANSWERS_DIR, see attack-harness/common.py). Re-running this script
now demonstrates the fix: step 1 fails unless you have a local clone of that
private repo (or set ANSWERS_DIR yourself) -- a real external attacker no
longer gets this for free. NOTE: the files remain recoverable from
g4-handcaptcha-source's *git history* (old commits on `main` and this
branch's own earlier commits) until that history is separately rewritten --
see docs/security_remediation_2026-12-17.md's residual-risk section.

This makes the script's conclusion sharper than "circle-tracking identifies
the clip" (trivial once you already have the answer key for all 8 clips,
and not really what circle-tracking is *for* here -- see note below): it's
that having the ground truth for all 8 clips lets an attacker submit a
FRESH, perfectly-correct trajectory to server/index.cjs on the FIRST
attempt for any given clip/transition, which is not a literal replay and so
is NOT caught by scoring.fingerprintSegment's replay detection (that only
fires on a SECOND use of the identical trajectory) and needs no guessing so
the rate limiter never engages either. The fix is closing the ground-truth
exposure itself, not another server-side check -- which is exactly what
this follow-up did, at least for the live/current-tree channel.

Usage:
    python attack-harness/attack_circle_lookup.py
    # or, to test as if you DID have the private repo cloned:
    ANSWERS_DIR=/path/to/handcaptcha-answers python attack-harness/attack_circle_lookup.py
"""
import json
import subprocess
import sys
import time
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import post, REPO_ROOT, ANSWERS_DIR

PORT = 8787
LEGACY_Q = 1.95
PHASE_POINTS = 32
MAX_CIRCLE_SAMPLES_PER_CLIP = 30
MCP_INDICES = (1, 5, 9, 13, 17)
LN = ['WRIST','THUMB_CMC','THUMB_MCP','THUMB_IP','THUMB_TIP','INDEX_MCP','INDEX_PIP','INDEX_DIP','INDEX_TIP',
      'MIDDLE_MCP','MIDDLE_PIP','MIDDLE_DIP','MIDDLE_TIP','RING_MCP','RING_PIP','RING_DIP','RING_TIP',
      'PINKY_MCP','PINKY_PIP','PINKY_DIP','PINKY_TIP']


# ---- ported from g4_lab/pixel_ablation.py (query side: pixels only) ----
def detect_circle(frame):
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    _, threshold = cv2.threshold(gray, 15, 255, cv2.THRESH_BINARY_INV)
    contours, _ = cv2.findContours(threshold, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    contour = max(contours, key=cv2.contourArea)
    area = cv2.contourArea(contour)
    if area < 200:
        return None
    (cx, cy), radius = cv2.minEnclosingCircle(contour)
    return {"cx": cx, "cy": cy, "r": radius}


def query_observations(video_path):
    cap = cv2.VideoCapture(str(video_path))
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    w, h = cap.get(cv2.CAP_PROP_FRAME_WIDTH), cap.get(cv2.CAP_PROP_FRAME_HEIGHT)
    idxs = sorted(set(int(i) for i in np.linspace(0, max(0, n - 1), min(MAX_CIRCLE_SAMPLES_PER_CLIP, max(1, n)))))
    phases, values = [], []
    for idx in idxs:
        cap.set(cv2.CAP_PROP_POS_FRAMES, idx)
        ok, frame = cap.read()
        if not ok:
            continue
        det = detect_circle(frame)
        if det is None:
            continue
        phases.append(idx / max(1, n - 1))
        values.append([det["cx"] / w, det["cy"] / h, det["r"] / w, det["r"] / h])
    cap.release()
    return phases, values


# ---- ported from g4_lab/circle_lookup.py (reference side: needs ground truth) ----
def legacy_circle(frame, width, height):
    if not frame.get("detected") or not isinstance(frame.get("landmarks_px"), dict):
        return None
    lm = frame["landmarks_px"]
    try:
        wrist = np.array([lm["WRIST"]["x"], lm["WRIST"]["y"]], dtype=float)
        mcps = np.array([[lm[LN[i]]["x"], lm[LN[i]]["y"]] for i in MCP_INDICES], dtype=float)
    except (KeyError, TypeError):
        return None
    mcp_mean = mcps.mean(axis=0)
    base_distance = float(np.linalg.norm(mcp_mean - wrist))
    radius_px = int(base_distance * LEGACY_Q / 2.0)
    virtual_target = wrist + (mcp_mean - wrist) * LEGACY_Q
    center_px = ((wrist + virtual_target) / 2.0)
    return [center_px[0] / width, center_px[1] / height, radius_px / width, radius_px / height]


def phase32(phases, values):
    grid = np.linspace(0.0, 1.0, PHASE_POINTS)
    out = np.full((PHASE_POINTS, 4), np.nan)
    if len(phases) < 2:
        return out
    p, v = np.asarray(phases), np.asarray(values)
    order = np.argsort(p)
    p, v = p[order], v[order]
    valid = (grid >= p[0]) & (grid <= p[-1])
    for col in range(4):
        out[valid, col] = np.interp(grid[valid], p, v[:, col])
    return out


def distance(query, reference):
    common = np.isfinite(query).all(axis=1) & np.isfinite(reference).all(axis=1)
    if common.sum() == 0:
        return None
    delta = query[common] - reference[common]
    return float(np.mean(np.sum(delta * delta, axis=1)))


def build_reference_library():
    """Reads *_landmarks.json from ANSWERS_DIR. Before the 2026-12-17
    follow-up fix, ANSWERS_DIR didn't need to exist at all -- these files
    sat right in REPO_ROOT, the same bytes anyone got from
    `git clone https://github.com/mukgore/handcaptcha.git` (public repo) or
    the GitHub web UI. Now this only succeeds for whoever has (legitimate)
    access to the private github.com/mukgore/handcaptcha-answers repo."""
    if not ANSWERS_DIR.is_dir():
        raise FileNotFoundError(
            f"{ANSWERS_DIR} does not exist -- this is the fix working as intended. "
            f"Clone github.com/mukgore/handcaptcha-answers (private) next to this repo, "
            f"or set ANSWERS_DIR, to run this script as a white-box test."
        )
    manifest = json.loads((REPO_ROOT / "pool_manifest.json").read_text(encoding="utf8"))
    refs = {}
    for clip in manifest["clips"]:
        d = json.loads((ANSWERS_DIR / clip["landmarks_file"]).read_text(encoding="utf8"))
        info = d["video_info"]
        w, h = info["width"], info["height"]
        phases, values = [], []
        for i, f in enumerate(d["frames"]):
            c = legacy_circle(f, w, h)
            if c is not None:
                idx = f.get("frame_idx", i)
                phases.append(idx / max(1, len(d["frames"]) - 1))
                values.append(c)
        refs[clip["clip_id"]] = {"phase32": phase32(phases, values), "video_file": clip["video_file"]}
    return refs


def main():
    print("Step 1: build the circle-trajectory reference library from *_landmarks.json")
    print("        (public-repo-sourced ground truth, NOT read through server/index.cjs's HTTP API)")
    refs = build_reference_library()
    print(f"        {len(refs)} reference clips loaded")

    print("\nStep 2: identify each clip purely from occlusion-circle pixels (no ground truth used here)")
    correct = 0
    for clip_id, ref in refs.items():
        phases, values = query_observations(REPO_ROOT / ref["video_file"])
        query = phase32(phases, values)
        scored = [(cid, distance(query, r["phase32"])) for cid, r in refs.items()]
        scored = [(c, d) for c, d in scored if d is not None]
        scored.sort(key=lambda x: x[1])
        predicted = scored[0][0] if scored else None
        ok = predicted == clip_id
        correct += ok
        print(f"  true={clip_id:10s} predicted={predicted or '?':10s} {'OK' if ok else 'WRONG'}")
    print(f"  circle-only identification accuracy: {correct}/{len(refs)} "
          f"(closed-set over exactly these 8 clips, per the original script's own caveat)")

    print("\nStep 3: the actual question -- does having ground truth for all 8 clips via the")
    print("        public repo let an attacker pass the LIVE server on a fresh first attempt?")
    proc = subprocess.Popen(["node", str(REPO_ROOT / "server" / "index.cjs"), str(PORT)],
                             cwd=str(REPO_ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    base = f"http://127.0.0.1:{PORT}"
    try:
        from attack_replay import load_clips, run_session  # reuse the true ground-truth session driver
        clips = load_clips()
        bank = {}  # left shared across sessions deliberately -- see note below
        passed_count, trials = 0, 8
        for i in range(trials):
            r, _ = run_session(base, clips, bank)
            passed_count += int(r.get("passed", False))
            score = r.get("scores", {}).get("captcha")
            score_str = f"{score:.3f}" if isinstance(score, (int, float)) else "n/a"
            print(f"  session {i+1}/{trials}: passed={r.get('passed')} score={score_str} "
                  f"reason={r.get('reason')} token_issued={'token' in r}")
        print(f"\nRESULT: {passed_count}/{trials} fresh sessions passed using public-repo ground truth, "
              f"with valid one-time tokens issued. Note: the bank is shared across these {trials} "
              f"sessions (realistic -- a real attacker would reuse the same ground truth across many "
              f"attempts too), so later sessions CAN start hitting replay_detected once a transition "
              f"repeats; that's scoring.fingerprintSegment doing its job -- it just doesn't help on each "
              f"transition's first, perfectly-legitimate-looking use, which is the actual gap this "
              f"attack exposes. The exposure is the public repository, not server/index.cjs.")
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
