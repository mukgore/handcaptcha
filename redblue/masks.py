"""가림 R0(현재 원)와 B(원 + 손끝 2개를 덮는 고정 부채꼴)."""
import json
from pathlib import Path

import cv2
import numpy as np

W, H, CX, CY, R = 512, 420, 256, 210, 95
COLOR = (7, 11, 16)  # RGB, motion.js 의 #070b10
TIPS = [4, 8, 12, 16, 20]
MARGIN = 12


def load_clip(directory):
    c = json.loads((Path(directory) / "clip.json").read_text())
    c["id"] = Path(directory).name
    c["xy"] = np.array(c.pop("frames"))[:, :, :2]
    c["dir"] = Path(directory)
    return c


def frame(clip, i):
    return cv2.cvtColor(cv2.imread(str(clip["dir"] / f"{i:03d}.png")), cv2.COLOR_BGR2RGB)


def angle(p):
    return np.arctan2(p[..., 1] - CY, p[..., 0] - CX)


def wrap(a):
    return np.arctan2(np.sin(a), np.cos(a))


def sectors(clip):
    """문제마다 비밀 난수로 손끝 2개를 고르고, 지나는 각도 범위 + 12px 를 덮는다."""
    order = ["soft-curl", "index-led", "outside-led", "open-and-close",
             "index-middle", "ring-pinky", "index-middle-ring", "middle-ring-pinky"].index(clip["name"])
    rng = np.random.default_rng([20261223, order, clip["seed"]])
    out = []
    for t in rng.choice(TIPS, 2, replace=False):
        q = clip["xy"][:, t]
        q = q[np.hypot(q[:, 0] - CX, q[:, 1] - CY) > .9 * R]    # 원 안에 숨은 동안은 덮을 필요가 없다
        if not len(q):
            continue
        base = angle(q[0])
        d, m = wrap(angle(q) - base), MARGIN / np.hypot(q[:, 0] - CX, q[:, 1] - CY)
        out.append({"tip": int(t), "lo": float(base + (d - m).min()), "hi": float(base + (d + m).max())})
    return out


def mask(clip, kind):
    """가려진 픽셀 bool 배열 (H, W). kind: none, R0, B"""
    y, x = np.mgrid[0:H, 0:W]
    out = np.zeros((H, W), bool)
    if kind == "none":
        return out
    out |= (x - CX) ** 2 + (y - CY) ** 2 <= R ** 2
    if kind == "B":
        a = np.arctan2(y - CY, x - CX)
        for s in sectors(clip):
            mid, half = (s["lo"] + s["hi"]) / 2, (s["hi"] - s["lo"]) / 2
            out |= (np.abs(wrap(a - mid)) <= half) & ((x - CX) ** 2 + (y - CY) ** 2 >= R ** 2)
    return out


def hidden(clip, kind):
    m = mask(clip, kind)
    p = np.rint(clip["xy"]).astype(int)
    return m[p[..., 1].clip(0, H - 1), p[..., 0].clip(0, W - 1)]


def apply(img, m, opacity=1.0):
    out = img.astype(np.float32)
    out[m] = out[m] * (1 - opacity) + np.array(COLOR, np.float32) * opacity
    return np.rint(out).astype(np.uint8)


def shown(clip, kind, preview=True):
    """화면에 나오는 순서: 첫 자세 공개 15프레임, 서서히 가리기 15프레임, 본 영상."""
    m = mask(clip, kind)
    if preview:
        f0 = frame(clip, 0)
        for i in range(30):
            yield -30 + i, apply(f0, m, max(0, (i - 14) / 16))
    for i in range(len(clip["xy"])):
        yield i, apply(frame(clip, i), m)
