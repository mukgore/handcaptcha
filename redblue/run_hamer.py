"""HaMeR 공격 추론. 10프레임마다 + 키프레임. 무가림 대조는 동작마다 4장(키프레임).
python run_hamer.py <동작 폴더> <hamer 소스> <_DATA 있는 폴더> <출력.npz> [none|R0|B [간격]]"""
import sys, time
from pathlib import Path
import numpy as np
import torch
from masks import CX, CY, R, apply, frame, load_clip, mask
import hamer_model

STEP = int(sys.argv[6]) if len(sys.argv) > 6 else 10    # 큰 동작은 12, 무가림도 같은 프레임
root, src, run, out = map(lambda p: Path(p).resolve(), sys.argv[1:5])
torch.set_num_threads(4)
# 손을 왼손으로 넣고 원 둘레를 손 크기만큼 잘라 넣는다. 처음 설정(오른손, 화면 전체)보다 오차가 작았다.
BOX = [CX - 2.2 * R, CY - 2.45 * R, CX + 2.2 * R, CY + 1.95 * R]
predict, result, t = hamer_model.load(str(src), str(run)), {}, time.time()
clips = [load_clip(d) for d in sorted(root.iterdir())]
for kind in sys.argv[5:6] or ("none", "R0", "B"):
    for n, c in enumerate(clips):
        idx = sorted(set(c["keyframes"]) | (set() if kind == "none" and STEP == 10 else set(range(0, len(c["xy"]), STEP))))
        m, xy = mask(c, kind), []
        for a in range(0, len(idx), 4):
            xy.append(predict([apply(frame(c, i), m) for i in idx[a:a + 4]], [BOX] * len(idx[a:a + 4]), right=0))
        result[f"{kind}/{c['id']}/idx"], result[f"{kind}/{c['id']}/xy"] = np.array(idx), np.concatenate(xy)
        if n % 10 == 9:
            print(kind, n + 1, round(time.time() - t), "초", flush=True)
    np.savez(out, **result)
print("완료", flush=True)
