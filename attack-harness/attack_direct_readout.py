"""Attack 1: read the answer key directly.

Against the OLD architecture (hand_captcha_prod.html + a plain static file
server -- experiments/prod_live_motion/server.cjs is exactly that pattern,
and is what this script spins up as the "legacy" target), the ground-truth
per-frame landmarks for every clip in the pool are just public JSON files.
An attacker needs no camera, no hand-pose model, and no interaction with the
challenge UI at all: fetch pool_manifest.json, fetch the referenced
*_landmarks.json, done. This is SEC-01 / the ground-truth-exposure finding
in docs/security_remediation_2026-12-17.md, demonstrated end to end rather
than just inspected statically.

Against the NEW server (server/index.cjs), the same requests 404: the
landmarks never touch an HTTP route (server/clips.cjs reads them straight
off disk). This script proves that negative, not just asserts it.

Usage:
    python attack-harness/attack_direct_readout.py
"""
import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import get

REPO_ROOT = Path(__file__).parent.parent
OLD_PORT, NEW_PORT = 8781, 8782


def start_node(script, port):
    proc = subprocess.Popen(
        ["node", str(script), str(port)], cwd=str(REPO_ROOT),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    time.sleep(0.8)
    return proc


def try_read_answer_key(base_url, label):
    t0 = time.monotonic()
    status, manifest_raw = get(base_url, "/pool_manifest.json")
    if status != 200:
        return {"target": label, "success": False, "reason": f"pool_manifest.json -> HTTP {status}", "elapsed_s": time.monotonic() - t0}
    manifest = json.loads(manifest_raw)
    clip = manifest["clips"][0]
    status, landmarks_raw = get(base_url, "/" + clip["landmarks_file"])
    elapsed = time.monotonic() - t0
    if status != 200:
        return {"target": label, "success": False, "reason": f"{clip['landmarks_file']} -> HTTP {status}", "elapsed_s": elapsed}
    landmarks = json.loads(landmarks_raw)
    n_frames = len(landmarks.get("frames", []))
    return {
        "target": label, "success": True,
        "reason": f"read {n_frames} ground-truth frames for clip {clip['clip_id']} with zero model inference",
        "elapsed_s": elapsed,
    }


def main():
    print("Starting legacy static server (OLD architecture) on", OLD_PORT)
    old = start_node(REPO_ROOT / "experiments" / "prod_live_motion" / "server.cjs", OLD_PORT)
    print("Starting server-verified build (NEW architecture) on", NEW_PORT)
    new = start_node(REPO_ROOT / "server" / "index.cjs", NEW_PORT)
    try:
        results = [
            try_read_answer_key(f"http://127.0.0.1:{OLD_PORT}", "OLD (hand_captcha_prod.html static)"),
            try_read_answer_key(f"http://127.0.0.1:{NEW_PORT}", "NEW (server/index.cjs)"),
        ]
        print()
        for r in results:
            status = "BROKEN (attacker wins)" if r["success"] else "blocked"
            print(f"[{r['target']}] {status} in {r['elapsed_s']*1000:.1f}ms -- {r['reason']}")
        print()
        old_r, new_r = results
        if old_r["success"] and not new_r["success"]:
            print("RESULT: fix confirmed -- the ground-truth-read bypass works against the old")
            print("        build and is closed in the new one.")
        else:
            print("RESULT: UNEXPECTED -- re-check server/index.cjs's static whitelist "
                  "(see docs/security_remediation_2026-12-17.md).")
            sys.exit(1)
    finally:
        old.terminate()
        new.terminate()


if __name__ == "__main__":
    main()
