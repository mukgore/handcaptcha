"""Attack 4: a real MediaPipe HandLandmarker, run online/per-frame against
the masked reference videos themselves (no camera -- the attacker just feeds
the public, intentionally-visible masked video straight into the model,
exactly like 작품설명서's own 손 인식 파라미터 변경 공격 / HaMeR experiments did).

This is the "online, frame-by-frame" attacker model the user asked for,
not the paper's offline batch run: frames are pulled and scored one at a
time, submitted to /api/match as they're produced, at a cadence a live
attacker could plausibly sustain. Unlike attack_direct_readout.py/
attack_replay.py, this script never reads a ground-truth landmark file --
every coordinate it submits came out of its own model's inference on pixels
it was always allowed to see (the masked video is public by design; only the
*answer* was ever supposed to be secret).

Requires: pip install mediapipe opencv-python-headless numpy
Model: attack-harness/models/hand_landmarker.task (downloaded from Google's
public model bucket -- see attack-harness/README.md for the URL if it's not
already present).

Usage:
    python attack-harness/attack_mediapipe.py [--trials N]
"""
import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

import cv2
import mediapipe as mp
from mediapipe.tasks.python import vision, BaseOptions

sys.path.insert(0, str(Path(__file__).parent))
from common import post

REPO_ROOT = Path(__file__).parent.parent
PORT = 8785
# MediaPipe Tasks' native loader can fail to open a model_asset_path that
# contains non-ASCII characters (observed on Windows when the user's home
# directory name itself is non-ASCII, e.g. "C:\Users\<non-ascii>\...").
# HAND_LANDMARKER_MODEL lets you point at a copy on an ASCII-only path
# instead of editing this file.
MODEL_PATH = Path(os.environ.get("HAND_LANDMARKER_MODEL", str(Path(__file__).parent / "models" / "hand_landmarker.task")))
LN_ORDER = ['WRIST','THUMB_CMC','THUMB_MCP','THUMB_IP','THUMB_TIP','INDEX_MCP','INDEX_PIP','INDEX_DIP','INDEX_TIP',
            'MIDDLE_MCP','MIDDLE_PIP','MIDDLE_DIP','MIDDLE_TIP','RING_MCP','RING_PIP','RING_DIP','RING_TIP',
            'PINKY_MCP','PINKY_PIP','PINKY_DIP','PINKY_TIP']


def make_landmarker():
    opts = vision.HandLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=str(MODEL_PATH)),
        running_mode=vision.RunningMode.VIDEO, num_hands=1,
        min_hand_detection_confidence=0.35, min_tracking_confidence=0.4,
    )
    return vision.HandLandmarker.create_from_options(opts)


class VideoSource:
    """Wraps one clip's public mp4 so frames can be pulled by timestamp,
    with the same left/right mirroring the real challenge video display
    applies (so the attacker's estimated coordinates land in the same
    coordinate convention server/scoring.cjs expects)."""
    def __init__(self, video_file, mirror):
        self.cap = cv2.VideoCapture(str(REPO_ROOT / video_file))
        self.fps = self.cap.get(cv2.CAP_PROP_FPS) or 30.0
        self.mirror = mirror

    def frame_at(self, t_seconds):
        self.cap.set(cv2.CAP_PROP_POS_FRAMES, round(t_seconds * self.fps))
        ok, frame = self.cap.read()
        if not ok:
            return None
        if self.mirror:
            frame = cv2.flip(frame, 1)
        return cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)

    def release(self):
        self.cap.release()


def estimate(landmarker, rgb_frame, timestamp_ms):
    if rgb_frame is None:
        return None
    img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb_frame)
    res = landmarker.detect_for_video(img, int(timestamp_ms))
    if not res.hand_landmarks:
        return None
    lm = res.hand_landmarks[0]
    return [[p.x, p.y, p.z] for p in lm]  # already in [0,1] normalized image coords, same convention as the server expects


def run_one_session(base, landmarker, clock_ms):
    _, challenge = post(base, "/api/challenge", {"hand": "right"})
    session_id = challenge["sessionId"]
    current = challenge["current"]
    kf_idx = 0
    segments = []
    source = VideoSource(current["videoFile"], current["mirror"])
    source._video_file = current["videoFile"]
    prev_time = current["time"]

    while True:
        # Stage match: sample a handful of frames around the target time,
        # polling /api/match with each estimate (frame-by-frame, online).
        matched_stage = False
        for _ in range(10):
            frame = source.frame_at(current["time"])
            est = estimate(landmarker, frame, clock_ms[0])
            clock_ms[0] += 33
            if est is None:
                time.sleep(0.12)
                continue
            status, m = post(base, "/api/match", {"sessionId": session_id, "kfIdx": kf_idx, "lm": est})
            if status == 429:
                time.sleep(0.14); continue
            if m.get("advanced"):
                matched_stage = True
                next_desc = m.get("next")
                done = m.get("done")
                break
            time.sleep(0.14)
        if not matched_stage:
            return {"passed": False, "reason": "attacker_never_matched_stage", "stage": kf_idx}

        if kf_idx > 0:
            # Build the submitted trajectory from the model's own per-frame
            # estimates sampled across the transition's time range -- this is
            # the part that stands in for "what the attacker's camera loop
            # would have recorded", using the SAME source clip (public video).
            frames = []
            t0, t1 = prev_time, current["time"]
            n = max(3, int((t1 - t0) * source.fps))
            for i in range(n + 1):
                t = t0 + (t1 - t0) * i / n
                frame = source.frame_at(t)
                est = estimate(landmarker, frame, clock_ms[0])
                clock_ms[0] += 33
                frames.append({"t": i * 33, "lm": est})
            segments.append({"fromKf": kf_idx - 1, "toKf": kf_idx, "frames": frames})

        if done:
            break
        prev_time = current["time"]
        kf_idx += 1
        current = next_desc
        if current["videoFile"] != source._video_file:
            source.release()
            source = VideoSource(current["videoFile"], current["mirror"])
            source._video_file = current["videoFile"]

    source.release()
    _, result = post(base, "/api/submit", {"sessionId": session_id, "segments": segments})
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--trials", type=int, default=5)
    args = ap.parse_args()

    if not MODEL_PATH.exists():
        print(f"Missing {MODEL_PATH} -- see attack-harness/README.md for the download URL.")
        sys.exit(1)

    proc = subprocess.Popen(["node", str(REPO_ROOT / "server" / "index.cjs"), str(PORT)],
                             cwd=str(REPO_ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    base = f"http://127.0.0.1:{PORT}"
    landmarker = make_landmarker()
    clock_ms = [0]
    try:
        passed_count = 0
        for i in range(args.trials):
            t0 = time.monotonic()
            try:
                result = run_one_session(base, landmarker, clock_ms)
            except Exception as e:
                result = {"passed": False, "reason": f"exception: {e}"}
            elapsed = time.monotonic() - t0
            passed = result.get("passed", False)
            passed_count += int(passed)
            score = result.get("scores", {}).get("captcha")
            score_str = f"{score:.3f}" if isinstance(score, (int, float)) else "n/a"
            print(f"trial {i+1}/{args.trials}: passed={passed} score={score_str} "
                  f"reason={result.get('reason')} elapsed={elapsed:.1f}s")
        print(f"\nMediaPipe (online, frame-by-frame) pass rate: {passed_count}/{args.trials}")
        print("Compare against 작품설명서 표 9 (MediaPipe, all confidence settings: 0% pass at the paper's "
              "own 0.2 threshold) -- a real detector attacking the *masked video itself* is still expected "
              "to fail here for the same structural reason: it cannot see the occluded palm.")
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
