"""공개된 원 가림 영상 위에 손끝 추가 가림(B안)을 구워 넣는다. 원본 mp4 는 고치지 않는다.
python occlusion_b_make.py <정답 폴더> <출력 폴더> [customNN ...]
가림 계산은 research/occlusion-redblue 브랜치 redblue/recorded1.py 의 cover()/mask() 와 같다."""
import json, math, subprocess, sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
HELD = {"custom03", "custom08"}             # 최종 평가용으로 떼어 둔 동작
IDS = sys.argv[3:] or [f"custom0{i}" for i in range(1, 9) if f"custom0{i}" not in HELD]
TIPS, MCP = [4, 8, 12, 16, 20], [1, 5, 9, 13, 17]
LN = json.loads(subprocess.check_output(["node", "-p", f"JSON.stringify(require('{ROOT}/server/scoring.cjs').LN)"]))
wrap = lambda a: np.arctan2(np.sin(a), np.cos(a))


def circle(xy):
    w, m = xy[0], xy[MCP].mean(0)
    return w + (m - w) * 1.95 / 2, np.linalg.norm(m - w) * 1.95 / 2


def cover(xy, seed):
    out = []
    for t in np.random.default_rng([20261223, 9, seed]).choice(TIPS, 2, replace=False):
        d = xy[:, [t, t - 1]] - np.array([circle(f)[0] for f in xy])[:, None]
        r = np.array([circle(f)[1] for f in xy])[:, None]
        far = np.hypot(d[..., 0], d[..., 1])
        a = np.arctan2(d[..., 1], d[..., 0])[far > .9 * r]
        mid = np.angle(np.exp(1j * a).mean())
        m = 12 / 95 * (r / far)[far > .9 * r]
        out.append((float((wrap(a - mid) - m).min() + mid), float((wrap(a - mid) + m).max() + mid)))
    return out


for i in IDS:
    assert i not in HELD, i
    d = json.loads((Path(sys.argv[1]) / f"{i}_landmarks.json").read_text())
    xy = np.array([[[f["landmarks_px"][n][a] for a in "xy"] for n in LN] for f in d["frames"]])
    cap = cv2.VideoCapture(str(ROOT / f"{i}.mp4"))
    fps, n = cap.get(5), int(cap.get(7))
    assert n == len(xy), (i, n, len(xy))
    w = int(cap.get(3))
    out = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{w}", "-r", str(fps), "-i", "-",
                            "-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(Path(sys.argv[2]) / f"{i}.mp4")], stdin=subprocess.PIPE)
    y, x = np.mgrid[0:w, 0:w]
    cov = cover(xy, int(i[-2:]))
    for f in xy:
        img = cap.read()[1]
        c, r = circle(f)
        dx, dy = x - c[0], y - c[1]
        a = np.arctan2(dy, dx)
        for lo, hi in cov:
            img[(np.abs(wrap(a - (lo + hi) / 2)) <= (hi - lo) / 2) & (dx * dx + dy * dy >= (.98 * r) ** 2)] = 0
        out.stdin.write(img.tobytes())
    out.stdin.close()
    assert out.wait() == 0
    print(i, n, [round(math.degrees(b - a)) for a, b in cov], flush=True)
