"""HaMeR 공식 모델 로더. 실행 폴더에 _DATA 가 있어야 한다. (codex measure_hamer_pose.py 의 설정과 crop 을 따름)"""
import contextlib, io, os, sys
import cv2
import numpy as np
import torch

os.environ.setdefault("PYOPENGL_PLATFORM", "egl")


def load(source, run_dir):
    sys.path.insert(0, source)
    os.chdir(run_dir)
    from hamer.configs import get_config
    from hamer.datasets.vitdet_dataset import ViTDetDataset
    from hamer.models.hamer import HAMER
    cfg = get_config("_DATA/hamer_ckpts/model_config.yaml", update_cachedir=True)
    cfg.defrost()
    cfg.MODEL.BBOX_SHAPE = [192, 256]
    cfg.MODEL.BACKBONE.pop("PRETRAINED_WEIGHTS", None)
    cfg.freeze()
    model = HAMER.load_from_checkpoint("_DATA/hamer_ckpts/checkpoints/hamer.ckpt", map_location="cpu",
                                       strict=False, cfg=cfg, init_renderer=False, weights_only=False).eval()

    @torch.inference_mode()
    def predict(images, boxes=None, right=1):
        """boxes: 이미지마다 [x0,y0,x1,y1] (없으면 전체 화면). right=0 이면 왼손(모델 입력을 좌우 반전)"""
        crops = []
        with contextlib.redirect_stdout(io.StringIO()):
            for i, rgb in enumerate(images):
                h, w = rgb.shape[:2]
                ds = ViTDetDataset(cfg, cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR),
                                   np.array([[0, 0, w - 1, h - 1] if boxes is None else boxes[i]], np.float32), np.array([right]), rescale_factor=1.)
                crops.append(ds[0])
        xy = model({"img": torch.from_numpy(np.stack([c["img"] for c in crops]))})["pred_keypoints_2d"].numpy()
        xy[..., 0] *= 2 * right - 1
        size = np.array([c["box_size"] for c in crops])[:, None, None]
        return xy * size + np.stack([c["box_center"] for c in crops])[:, None]
    return predict
