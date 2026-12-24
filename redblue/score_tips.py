"""추가 채점: 가려지는 손끝의 움직임 재현율. 기존 server/scoring.cjs 는 그대로 두고 함께 쓴다.

1. 손목을 원점, 손목-중지 MCP 를 축과 단위 길이로 두고 손끝 5개의 위치를 구한다(손 크기, 위치, 기울기 제거).
2. 현재 원(R0, q=1.95)에 한 번이라도 가려지는 손끝만 남긴다. 어떤 가림을 시험하든 같은 손끝을 채점한다.
3. 손끝마다 시간 평균을 빼서 움직임만 남긴다. 32개 시점, 앞뒤 3칸까지 어긋남을 허용하는 DTW 로 비교한다.
4. 점수 = 1 - (제출 움직임의 제곱오차 / 움직이지 않은 답의 제곱오차). 1 = 똑같음, 0 = 정지 자세, 음수 = 정지보다 나쁨.

python score_tips.py <촬영 작업 폴더(preds.npz)> <출력.json>"""
import json, sys
from pathlib import Path

import numpy as np

TIPS, MCP = [4, 8, 12, 16, 20], [1, 5, 9, 13, 17]
STEPS, BAND = 32, 3
THRESHOLD = .83     # 임시값. 합성한 사람 모사에서 정했고 실제 사람 기록으로 다시 정해야 한다


def resample(x, n=STEPS):
    s = np.linspace(0, len(x) - 1, n)
    lo = np.floor(s).astype(int)
    hi, f = np.minimum(lo + 1, len(x) - 1), (s - lo)[:, None, None]
    return x[lo] * (1 - f) + x[hi] * f


def tips_in_palm(x):
    d = x - x[:, :1]
    size = np.linalg.norm(d[:, 9], axis=1)[:, None]
    u = d[:, 9] / size
    v = np.stack([-u[:, 1], u[:, 0]], 1)
    t = d[:, TIPS]
    return np.stack([(t * u[:, None]).sum(-1), (t * v[:, None]).sum(-1)], -1) / size[..., None]


def hidden_tips(x, circle=None):
    """현재 원에 한 번이라도 가려지는 손끝. circle=(중심, 반지름)을 주면 화면에 고정된 원을 쓴다."""
    if circle is None:
        half = (x[:, MCP].mean(1) - x[:, 0]) * 1.95 / 2
        center, r = x[:, 0] + half, np.linalg.norm(half, axis=1)
    else:
        center, r = np.repeat(np.array([circle[0]], float), len(x), 0), circle[1]
    return (np.linalg.norm(x[:, TIPS] - center[:, None], axis=2) <= np.reshape(r, (-1, 1))).any(0)


def dtw(a, b):
    cost = ((a[:, None] - b[None]) ** 2).sum(-1)
    d = np.full((STEPS + 1, STEPS + 1), np.inf)
    d[0, 0] = 0
    for i in range(1, STEPS + 1):
        for j in range(max(1, i - BAND), min(STEPS, i + BAND) + 1):
            d[i, j] = cost[i - 1, j - 1] + min(d[i - 1, j], d[i, j - 1], d[i - 1, j - 1])
    return d[-1, -1]


def score(pred, truth, circle=None):
    """좌표는 픽셀 (T, 21, 2). 가려지는 손끝이 없으면 None (채점 불가)."""
    keep = hidden_tips(truth, circle)
    if not keep.any():
        return None
    move = lambda x: (lambda t: (t - t.mean(0)).reshape(STEPS, -1))(tips_in_palm(resample(x))[:, keep])
    p, t = move(pred), move(truth)
    return float(1 - dtw(p, t) / dtw(np.zeros_like(t), t))


if __name__ == "__main__":
    work = Path(sys.argv[1])
    preds, out, truth = np.load(work / "preds.npz"), {}, {}
    for key in preds.files:
        attack, kind, clip = key.split("/")
        if clip not in truth:
            truth[clip] = np.load(work / f"{clip}.npz")["xy"]
        p = preds[key]
        base = preds[f"baseline/R0/{clip}"]     # 인식 실패 프레임은 PROTOCOL 대로 기준선 자세로 채움
        p = np.where(np.isfinite(p).all((1, 2))[:, None, None], p, base)
        out.setdefault(f"{attack}/{kind}", {})[clip] = score(p, truth[clip])
    for t in truth.values():                    # 자체 점검: 정답 1, 정지 0, 크기·위치·기울기에 불변
        r = np.array([[.9, -.3], [.3, .9]]) * 1.7
        assert abs(score(t, t) - 1) < 1e-9 and abs(score(np.repeat(t[:1], len(t), 0), t)) < 1e-9
        assert abs(score(t @ r.T + 40, t) - 1) < 1e-9
    Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf8")
    for k, v in sorted(out.items()):
        s = np.array(list(v.values()))
        print(f"{k:24} 평균 {s.mean():6.2f}  최고 {s.max():.2f}  임시 기준 이상 {(s >= THRESHOLD).sum()}/{len(s)}")
