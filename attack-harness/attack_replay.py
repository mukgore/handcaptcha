"""Attack 3: record one real completed trajectory for a clip, then replay it
verbatim the next time the pool deals that same clip to a fresh session.

This is the sharpest version of the "simple hint" attack class the user
asked about: it needs no hand-pose model at all (not even MediaPipe), just a
single human (or, here, a ground-truth-fed stand-in for one -- see the
white-box note below) completing the CAPTCHA once per clip in the pool.
Because the pool is only 8 clips (POOL-01 in the prior codex audit, and
작품설명서 §6-나-3's own "동작 수 확장 가능성" acknowledges the pool needs to grow
for exactly this reason), an attacker who does this 8 times has a
reusable answer for every future challenge, forever, with no modeling effort
at all. server/sessions.cjs's fingerprint-based replay detection
(scoring.fingerprintSegment) exists specifically to close this.

White-box note: this script reads pool_manifest.json and each clip's
*_landmarks.json straight off disk (not through the server's HTTP API, which
correctly 404s them -- see attack_direct_readout.py) to construct the "one
real recording" being replayed, exactly like server/smoke_test.cjs does. A
real attacker would instead capture one real human's camera trace; using the
true trajectory here only makes the *replayed* segment a perfect copy of
itself, which is the strongest case for the attack, not a shortcut around
the defense being tested.

Usage:
    python attack-harness/attack_replay.py
"""
import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import post

REPO_ROOT = Path(__file__).parent.parent
PORT = 8784


def find_keyframes(base_lm):
    """Port of findKeyframes() in server/scoring.cjs / hand_captcha_prod.html."""
    if len(base_lm) < 10:
        return [0, len(base_lm)//2, len(base_lm)-1]
    vel = []
    for i in range(1, len(base_lm)):
        s = sum(((base_lm[i][j][0]-base_lm[i-1][j][0])**2 + (base_lm[i][j][1]-base_lm[i-1][j][1])**2) ** 0.5 for j in range(21))
        vel.append(s/21)
    w = 5
    sm = []
    for i in range(len(vel)):
        lo, hi = max(0, i-w), min(len(vel)-1, i+w)
        sm.append(sum(vel[lo:hi+1]) / (hi-lo+1))
    mins = [0]
    for i in range(5, len(sm)-5):
        if sm[i] < sm[i-1] and sm[i] < sm[i+1] and sm[i] < 0.005 and (not mins or i - mins[-1] > 15):
            mins.append(i)
    mins.append(len(base_lm)-1)
    if len(mins) <= 4:
        return mins
    step = len(mins) // 3
    return [mins[0], mins[step], mins[step*2], mins[-1]]


LN = ['WRIST','THUMB_CMC','THUMB_MCP','THUMB_IP','THUMB_TIP','INDEX_MCP','INDEX_PIP','INDEX_DIP','INDEX_TIP',
      'MIDDLE_MCP','MIDDLE_PIP','MIDDLE_DIP','MIDDLE_TIP','RING_MCP','RING_PIP','RING_DIP','RING_TIP',
      'PINKY_MCP','PINKY_PIP','PINKY_DIP','PINKY_TIP']


class Clip:
    def __init__(self, clip_id, manifest_entry):
        self.clip_id = clip_id
        self.video_file = manifest_entry["video_file"]
        self.handedness = manifest_entry["handedness"]
        d = json.loads((REPO_ROOT / manifest_entry["landmarks_file"]).read_text(encoding="utf8"))
        info = d.get("video_info", {})
        w, h = info.get("width", 720), info.get("height", 720)
        frames = []
        for f in d["frames"]:
            if not f.get("detected") or not f.get("landmarks_px"):
                continue
            lm = f["landmarks_px"]
            frames.append([[lm[n]["x"]/w, lm[n]["y"]/h] for n in LN])
        self.frames = frames  # unmirrored, matches handedness == 'Right' sessions
        self.keyframe_idxs = find_keyframes(frames)


def load_clips():
    manifest = json.loads((REPO_ROOT / "pool_manifest.json").read_text(encoding="utf8"))
    return {c["clip_id"]: Clip(c["clip_id"], c) for c in manifest["clips"]}


def run_session(base, clips, replay_bank):
    """Completes one session. For any transition whose (clip, from_idx,
    to_idx) is already in replay_bank, submits the BANKED frames instead of
    a fresh ground-truth trajectory (the actual attack). Otherwise submits
    fresh ground truth and banks it for future reuse. Returns the submit
    result and whether a replay was attempted this run.
    """
    _, challenge = post(base, "/api/challenge", {"hand": "right"})
    session_id = challenge["sessionId"]
    current = challenge["current"]
    kf_idx = 0
    segments = []
    last_clip_id, pos_in_clip = None, -1
    prev = None
    replay_attempted = False

    while True:
        clip_id = current["videoFile"].replace(".mp4", "")
        pos_in_clip = pos_in_clip + 1 if clip_id == last_clip_id else 0
        last_clip_id = clip_id
        clip = clips[clip_id]
        frame_idx = clip.keyframe_idxs[pos_in_clip]
        target = clip.frames[frame_idx]

        while True:
            status, m = post(base, "/api/match", {"sessionId": session_id, "kfIdx": kf_idx,
                                                   "lm": [[x, y, 0.0] for x, y in target]})
            if status == 429:
                time.sleep(0.14); continue
            if not m.get("matched"):
                raise RuntimeError("ground-truth submission did not match -- clip/keyframe index bug")
            if m.get("advanced"):
                break
            time.sleep(0.14)

        if prev is not None:
            p_clip_id, p_mirror_frame_idx = prev
            # Fully specific (both clips + both frame indices): a cross-clip
            # transition A->B must never be treated as "the same transition"
            # as A->C just because they share the same starting point.
            key = (p_clip_id, p_mirror_frame_idx, clip_id, frame_idx)
            if key in replay_bank:
                frames = replay_bank[key]
                replay_attempted = True
            else:
                p_clip = clips[p_clip_id]
                base_seg = clip.frames[p_mirror_frame_idx:frame_idx+1] if p_clip_id == clip_id else (
                    p_clip.frames[p_mirror_frame_idx:] + clip.frames[:frame_idx+1])
                frames = [{"t": i*33, "lm": [[x, y, 0.0] for x, y in lm]} for i, lm in enumerate(base_seg)]
                replay_bank[key] = frames
            segments.append({"fromKf": kf_idx-1, "toKf": kf_idx, "frames": frames})
        prev = (clip_id, frame_idx)

        if m.get("done"):
            break
        kf_idx += 1
        current = m["next"]

    _, result = post(base, "/api/submit", {"sessionId": session_id, "segments": segments})
    return result, replay_attempted


def main():
    clips = load_clips()
    proc = subprocess.Popen(["node", str(REPO_ROOT / "server" / "index.cjs"), str(PORT)],
                             cwd=str(REPO_ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    base = f"http://127.0.0.1:{PORT}"
    replay_bank = {}
    try:
        print("Session 1 (recording a fresh ground-truth trajectory for whichever clips it draws)...")
        r1, replayed1 = run_session(base, clips, replay_bank)
        print(f"  passed={r1['passed']} score={r1['scores']['captcha']:.3f} replay_attempted={replayed1}")

        print("\nSearching for a session that re-deals an already-recorded transition...")
        for attempt in range(1, 41):
            r, replayed = run_session(base, clips, replay_bank)
            tag = "REPLAY ATTEMPTED" if replayed else "fresh (no overlap yet)"
            print(f"  session {attempt+1}: passed={r['passed']} reason={r.get('reason')} ({tag})")
            if replayed:
                print()
                if r["passed"]:
                    print("RESULT: replay was NOT caught -- the fingerprint check in server/index.cjs "
                          "handleSubmit needs attention.")
                    sys.exit(1)
                else:
                    print(f"RESULT: replay correctly rejected (reason={r['reason']}) after recording only "
                          f"{len(replay_bank)} distinct transitions -- confirms the 'record each clip once, "
                          f"replay forever' attack is closed.")
                return
        print("\nNo overlapping session found in 40 tries (unlucky draw) -- rerun the script.")
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
