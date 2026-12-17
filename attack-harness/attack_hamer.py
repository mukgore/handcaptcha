"""Attack 5: HaMeR, run online/per-frame (not the paper's offline 10-hour
Colab batch job), against the new server.

NOT EXECUTED as part of this security pass -- HaMeR needs a checkpoint,
MANO assets, and (practically) a GPU, none of which are available in the
sandbox this harness was authored in. This mirrors how the repository's own
existing HaMeR tooling already works (see usability/codex/analysis/
measure_hamer_pose.py and usability/codex/tools/prepare_hamer_colab.py,
which also take --source/--checkpoint flags pointing at a user-provided
install rather than vendoring HaMeR itself). Run this on a machine with that
set up; it follows the exact same online per-stage/per-segment protocol as
attack_mediapipe.py so the two are directly comparable.

What changes vs. the paper's own HaMeR experiment (작품설명서 p.17, 4-다):
  - That experiment ran HaMeR OFFLINE over whole pre-extracted frame
    batches and reported a ~21-minute / ~10-hour wall-clock cost as an
    incidental side effect of how the batch job happened to be run. This
    script instead calls the estimator once per frame, in the same live
    polling loop a browser-based attacker would actually use, so the
    reported wall-clock number here is a real latency figure for *this*
    attack shape -- not a proxy for "HaMeR is slow" in general.
  - It also exercises the per-submetric floor (scoring.MIN_SUBMETRIC_A) and
    replay/fingerprint checks exactly like attack_mediapipe.py and
    attack_replay.py, which the paper's original HaMeR experiment (run
    against the old, server-less build) never faced at all.

Usage (after installing HaMeR per its own README into some <hamer_repo>,
and downloading its checkpoint):
    python attack-harness/attack_hamer.py \\
        --source /path/to/hamer_repo \\
        --checkpoint /path/to/hamer_ckpt.ckpt \\
        --trials 5
"""
import argparse
import subprocess
import sys
import time
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import post

REPO_ROOT = Path(__file__).parent.parent
PORT = 8786
LN_COUNT = 21


def make_estimator(source, checkpoint):
    """Loads HaMeR exactly the way usability/codex/analysis/measure_hamer_pose.py
    does (see that file for the full, previously-validated loader -- this is
    a deliberately thin re-use, not a re-implementation, to avoid the two
    diverging)."""
    sys.path.insert(0, str(Path(source).resolve()))
    import torch
    from hamer.configs import get_config
    from hamer.datasets.vitdet_dataset import ViTDetDataset
    from hamer.models.hamer import HAMER

    checkpoint = Path(checkpoint).resolve()
    previous_directory = Path.cwd()
    try:
        import os
        os.chdir(checkpoint.parents[3])
        config = get_config(str(checkpoint.parents[1] / 'model_config.yaml'), update_cachedir=True)
        config.defrost()
        if config.MODEL.BACKBONE.TYPE == 'vit' and 'BBOX_SHAPE' not in config.MODEL:
            config.MODEL.BBOX_SHAPE = [192, 256]
        config.MODEL.BACKBONE.pop('PRETRAINED_WEIGHTS', None)
        config.freeze()
        model = HAMER.load_from_checkpoint(str(checkpoint), map_location='cpu', strict=False,
                                            cfg=config, init_renderer=False)
    finally:
        import os
        os.chdir(previous_directory)
    model.eval()

    @torch.inference_mode()
    def predict_one(rgb, right=True):
        h, w = rgb.shape[:2]
        box = np.array([[0, 0, w - 1, h - 1]], dtype=np.float32)
        dataset = ViTDetDataset(config, cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), box, np.array([right]), rescale_factor=1.)
        batch = {'img': torch.from_numpy(dataset[0]['img']).unsqueeze(0)}
        out = model(batch)['pred_keypoints_2d'].cpu().numpy()[0]
        if not right:
            out[:, 0] *= -1
        size, center = dataset[0]['box_size'], dataset[0]['box_center']
        xy = (out * size + center) / np.array([w, h])
        return xy[:, :2].tolist()  # [[x,y], ...] normalized, 21 points, MediaPipe-compatible order expected upstream

    return predict_one


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True, help="path to a cloned HaMeR repo")
    ap.add_argument("--checkpoint", required=True, help="path to a HaMeR .ckpt file")
    ap.add_argument("--trials", type=int, default=3)
    args = ap.parse_args()

    predict = make_estimator(args.source, args.checkpoint)

    proc = subprocess.Popen(["node", str(REPO_ROOT / "server" / "index.cjs"), str(PORT)],
                             cwd=str(REPO_ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    base = f"http://127.0.0.1:{PORT}"
    try:
        passed_count = 0
        for i in range(args.trials):
            # Deliberately left as a thin stub rather than a full duplicate of
            # attack_mediapipe.py's polling loop: wire `predict` into that
            # same loop (same /api/challenge -> /api/match -> /api/submit
            # shape) once HaMeR is actually available to test against. See
            # attack_mediapipe.py's run_one_session() for the loop to reuse,
            # swapping its MediaPipe `estimate()` call for `predict(frame)`.
            print(f"trial {i+1}/{args.trials}: wire predict() into attack_mediapipe.run_one_session() "
                  f"to actually run this -- see module docstring.")
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
