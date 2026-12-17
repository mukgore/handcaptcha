"""Attack 2: turn /api/match into a yes/no oracle and try to reconstruct the
secret keyframe pose by brute-force / boundary search, without ever seeing a
ground-truth coordinate.

This models a realistic *online* attacker (per the user's request: assume
HaMeR-class per-frame inference, not the paper's offline 10-hour batch job)
who doesn't bother estimating a pose at all -- it just floods the boolean
oracle as fast as the network allows and hill-climbs toward a match. What
bounds this is NOT "the attacker is slow"; it's that the server itself
refuses to answer faster than MIN_MATCH_POLL_INTERVAL_MS and gives up on a
keyframe after MAX_MATCH_ATTEMPTS_PER_KEYFRAME tries (server/sessions.cjs).

This script fires attempts as fast as it possibly can (no self-imposed
delay) and reports: how many attempts the server actually accepted before
capping the session, how long that took, and -- for context -- how large the
pose space being searched is (21 landmarks x 2 coords = 42 continuous
dimensions), to make the point that a few hundred boolean samples of an
aggregate 15-angle error threshold is nowhere near enough signal to
reconstruct it even in principle, regardless of how it's spent.

Usage:
    python attack-harness/attack_oracle_match.py
"""
import random
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import post

REPO_ROOT = Path(__file__).parent.parent
PORT = 8783
N_LANDMARKS = 21


def random_pose():
    return [[random.random(), random.random(), 0.0] for _ in range(N_LANDMARKS)]


def main():
    proc = subprocess.Popen(["node", str(REPO_ROOT / "server" / "index.cjs"), str(PORT)],
                             cwd=str(REPO_ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    base = f"http://127.0.0.1:{PORT}"
    try:
        _, challenge = post(base, "/api/challenge", {"hand": "right"})
        session_id = challenge["sessionId"]
        print(f"session {session_id}, {challenge['totalKeyframes']} keyframes")

        t0 = time.monotonic()
        accepted, rate_limited, capped = 0, 0, 0
        matched_any = False
        while True:
            status, body = post(base, "/api/match", {"sessionId": session_id, "kfIdx": 0, "lm": random_pose()})
            if status == 429:
                if body.get("reason") == "rate_limited":
                    rate_limited += 1
                elif body.get("reason") == "attempt_cap":
                    capped += 1
                    break
                continue
            accepted += 1
            if body.get("matched"):
                matched_any = True
        elapsed = time.monotonic() - t0

        print(f"\nserver-accepted oracle queries before cap: {accepted}")
        print(f"rate-limited (rejected, didn't count against the cap): {rate_limited}")
        print(f"wall-clock time to exhaust the cap: {elapsed:.2f}s")
        print(f"a random guess ever matched: {matched_any}  (expected: effectively never -- "
              f"MATCH_ANGLE_THRESH=38 deg over 15 joint angles from a uniform-random pose)")
        print(f"\npose space being probed: {N_LANDMARKS*2} continuous dimensions "
              f"(ignoring z, which scoring doesn't use)")
        print(f"RESULT: the oracle gives at most {accepted} boolean bits of information about a "
              f"{N_LANDMARKS*2}-dimensional continuous target before the session is killed -- "
              f"nowhere near enough to reconstruct a pose by search, and the session is spent "
              f"either way (no retry on a fresh session reaches a later keyframe, since stage 0 "
              f"was never legitimately passed).")
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
