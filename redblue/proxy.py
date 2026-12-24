"""사람 난이도 대리지표. 사람이 풀 수 있는지는 판단하지 않는다.
python proxy.py <생성 동작 폴더> <촬영 작업 폴더> <출력.json>"""
import json, sys
from pathlib import Path
import cv2
import numpy as np
from masks import CX, CY, TIPS, frame, hidden, load_clip, mask
import recorded1 as rec

cv2.setNumThreads(1)
out = {}
clips = [load_clip(d) for d in sorted(Path(sys.argv[1]).iterdir())]
recs = rec.load(Path(sys.argv[2]))
for kind in ("R0", "B"):
    area, tips, joints, move = [], [], [], []
    for c in clips:
        m, h, k = mask(c, kind), hidden(c, kind), c["keyframes"]
        s = [rec.skin(frame(c, i)) for i in range(0, len(h), 10)]
        area.append(np.mean([(a & ~m).sum() / a.sum() for a in s]))
        tips.append((~h[:, TIPS]).sum(1).mean()); joints.append((~h).mean(0))
        t, v = c["xy"][:, TIPS], ~h[:, TIPS]
        both = v[k[:-1]] & v[k[1:]]
        d = np.linalg.norm(t[k[1:]] - t[k[:-1]], axis=2)
        move += [d[i][both[i]].mean() if both[i].any() else 0 for i in range(len(d))]
    ra, rt, rj = [], [], []
    for c in recs.values():
        ms = rec.masks(c, kind)
        for i in range(0, len(ms), 10):
            s = rec.skin(c["img"][i]); ra.append((s & ~ms[i]).sum() / s.sum())
        p = np.rint(c["xy"]).astype(int).clip(0, rec.S - 1)
        v = ~ms[np.arange(len(ms))[:, None], p[..., 1], p[..., 0]]
        rt.append(v[:, TIPS].sum(1).mean()); rj.append(v.mean(0))
    out[kind] = {"생성": {"손 면적 중 보이는 비율": np.mean(area), "보이는 손끝 수": np.mean(tips),
                          "키프레임 사이 보이는 손끝 이동 px": np.mean(move), "관절별 보이는 시간": np.mean(joints, 0).round(3).tolist()},
                 "촬영(팔 포함)": {"피부 면적 중 보이는 비율": np.mean(ra), "보이는 손끝 수": np.mean(rt),
                                 "관절별 보이는 시간": np.mean(rj, 0).round(3).tolist()}}
Path(sys.argv[3]).write_text(json.dumps(out, ensure_ascii=False, indent=1, default=float) + "\n")
print(json.dumps(out, ensure_ascii=False, default=lambda v: round(float(v), 3)))
