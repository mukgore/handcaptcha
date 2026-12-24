"""1라운드 보조 자료: 가림 전 촬영 원본에 R0(원래 원)과 B안을 씌워 비교한다.
python recorded1.py prep  <원본 폴더(customNN.mp4)> <정답 폴더> <작업 폴더>
python recorded1.py hamer <작업 폴더> <hamer 소스> <_DATA 폴더>
python recorded1.py run   <작업 폴더> <공격 원본 폴더> <hand_landmarker.task> <출력.json>"""
import json, math, subprocess, sys
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from pool import check, motions

IDS = [check(i) for i in motions()["recorded"]]       # 보류 동작은 여기 들어올 수 없다
S = 720                                               # 1440 원본을 절반으로 줄여 처리
TIPS = [4, 8, 12, 16, 20]
MCP = [1, 5, 9, 13, 17]
wrap = lambda a: np.arctan2(np.sin(a), np.cos(a))
YY, XX = np.mgrid[0:S, 0:S]


def circle(xy):
    w, m = xy[0], xy[MCP].mean(0)
    return w + (m - w) * 1.95 / 2, np.linalg.norm(m - w) * 1.95 / 2


def cover(xy, seed):
    """B안: 손끝 2개를 골라 원 밖에서 지나는 각도 범위를 원 기준으로 고정해 덮는다. 원과 함께 움직인다."""
    out = []
    for t in np.random.default_rng([20261223, 9, seed]).choice(TIPS, 2, replace=False):
        q, c = xy[:, [t, t - 1]], np.array([circle(f)[0] for f in xy])[:, None]
        r = np.array([circle(f)[1] for f in xy])[:, None]
        d = q - c
        far = np.hypot(d[..., 0], d[..., 1])
        a = np.arctan2(d[..., 1], d[..., 0])[far > .9 * r]
        mid = np.angle(np.exp(1j * a).mean())
        m = 12 / 95 * (r / far)[far > .9 * r]
        out.append({"tip": int(t), "lo": float((wrap(a - mid) - m).min() + mid), "hi": float((wrap(a - mid) + m).max() + mid)})
    return out


def mask(xy_t, cov):
    c, r = circle(xy_t)
    x, y = XX - c[0], YY - c[1]
    out = x * x + y * y <= r * r
    for s in cov:
        mid, half = (s["lo"] + s["hi"]) / 2, (s["hi"] - s["lo"]) / 2
        out |= np.abs(wrap(np.arctan2(y, x) - mid)) <= half if half >= math.pi else (np.abs(wrap(np.arctan2(y, x) - mid)) <= half) & (x * x + y * y >= r * r)
    return out


def prep(src, ans, work):
    work.mkdir(exist_ok=True)
    for i in IDS:
        if not (src / f"{i}.mp4").exists():
            print("원본 없음", i)
            continue
        d = json.loads((ans / f"{i}_landmarks.json").read_text())
        names = json.loads(subprocess.check_output(["node", "-p", f"JSON.stringify(require('{HERE}/../server/scoring.cjs').LN)"]))
        xy = np.array([[[f["landmarks_px"][n][a] for a in "xy"] for n in names] for f in d["frames"]]) / d["video_info"]["width"] * S
        cap, img = cv2.VideoCapture(str(src / f"{i}.mp4")), []
        while True:
            ok, f = cap.read()
            if not ok:
                break
            img.append(cv2.cvtColor(cv2.resize(f, (S, S), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB))
        assert len(img) == len(xy), (i, len(img), len(xy))
        np.savez(work / f"{i}.npz", img=np.array(img), xy=xy, cov=json.dumps(cover(xy, int(i[-2:]))))
        print(i, len(img), [(s["tip"], round(math.degrees(s["hi"] - s["lo"]))) for s in cover(xy, int(i[-2:]))])


def load(work):
    out = {}
    for i in IDS:
        if (work / f"{i}.npz").exists():
            z = np.load(work / f"{i}.npz")
            out[i] = {"img": z["img"], "xy": z["xy"], "cov": json.loads(str(z["cov"]))}
    return out


def masks(c, kind):
    return np.array([np.zeros((S, S), bool) if kind == "none" else mask(f, c["cov"] if kind == "B" else []) for f in c["xy"]])


def view(c, m):
    out = c["img"].copy()
    out[m] = 0
    return out


def hamer(work, src, run):
    import torch, hamer_model
    torch.set_num_threads(4)
    clips, work = load(work), work.resolve()
    predict, res = hamer_model.load(str(src.resolve()), str(run.resolve())), {}
    for i, c in clips.items():
        idx = np.unique(np.r_[np.arange(0, len(c["xy"]), 10), len(c["xy"]) - 1])
        for kind in ("none", "R0", "B"):
            v = view(c, masks(c, kind))[idx]
            res[f"{kind}/{i}/idx"], res[f"{kind}/{i}/xy"] = idx, np.concatenate([predict(v[a:a + 4], right=0) for a in range(0, len(idx), 4)])
        print(i, flush=True)
    np.savez(work / "hamer.npz", **res)


def skin(img):
    f = img.astype(int)
    return (f[..., 0] > f[..., 2] + 25) & (f.max(-1) > 40)


def at_phase(xy, n):
    s = np.linspace(0, len(xy) - 1, n)
    lo = np.floor(s).astype(int)
    hi = np.minimum(lo + 1, len(xy) - 1)
    f = (s - lo)[:, None, None]
    return xy[lo] * (1 - f) + xy[hi] * f


def run(work, orig, task, outpath):
    sys.path[:0] = [str(orig / "circle_edge_attack"), str(orig / "captcha_attack")]
    import mediapipe as mp
    import calibrate, ik_reconstruct as ik, phase2_attack as residual
    from common2 import BASE_JOINTS, FINGERS, LANDMARK_NAMES
    from mediapipe.tasks.python import BaseOptions, vision
    from scipy.ndimage import gaussian_filter1d
    names, clips = list(FINGERS), load(work)
    js = "const s=require(process.argv[1]);console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(0)).map(s.findKeyframes)))"
    kfs = dict(zip(clips, json.loads(subprocess.run(["node", "-e", js, str(HERE.parent / "server/scoring.cjs")],
               input=json.dumps([(c["xy"] / S).tolist() for c in clips.values()]), capture_output=True, text=True, check=True).stdout)))
    circ = {i: np.array([[*circle(f)[0], circle(f)[1]] for f in c["xy"]]) for i, c in clips.items()}
    vis = lambda i: (np.hypot(*np.moveaxis(clips[i]["xy"][:, TIPS] - circ[i][:, None, :2], -1, 0)) > circ[i][:, 2:3]).astype(int)

    def mpipe(images):
        opt = vision.HandLandmarkerOptions(base_options=BaseOptions(model_asset_path=str(task)), running_mode=vision.RunningMode.VIDEO,
                                           num_hands=1, min_hand_detection_confidence=.35, min_tracking_confidence=.4)
        out = []
        with vision.HandLandmarker.create_from_options(opt) as lm:
            for t, im in enumerate(images):
                r = lm.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(im)), t * 33)
                out.append([[p.x * S, p.y * S] for p in r.hand_landmarks[0]] if r.hand_landmarks else np.full((21, 2), np.nan))
        return np.array(out, float)

    def calib(train):
        base, seg, neu = {j: [] for j in BASE_JOINTS}, {f: [] for f in names}, {f: [] for f in names}
        ang = []
        for i in train:
            v = vis(i)
            for t, lm in enumerate(clips[i]["xy"]):
                w, s, u, perp, a = calibrate.local_frame(lm)
                for j in BASE_JOINTS:
                    base[j].append(calibrate.to_local(lm[j], w, s, u, perp))
                for f, spec in FINGERS.items():
                    g = np.diff([lm[spec["base"]], *[lm[k] for k in spec["chain"]]], axis=0)
                    seg[f].append([*(np.linalg.norm(g, axis=1) / s), calibrate.turn_deg(g[0], g[1]), calibrate.turn_deg(g[1], g[2])])
                    if v[t].all():
                        neu[f].append(math.degrees(wrap(math.atan2(g[0][1], g[0][0]) - a)))
                if v[t].all():
                    d = lm[TIPS] - circ[i][t, :2]
                    ang.append(wrap(np.arctan2(d[:, 1], d[:, 0])))
        out = {"base_joint_fan": {}, "fingers": {}}
        for j in BASE_JOINTS:
            m = np.median(base[j], axis=0)
            out["base_joint_fan"][LANDMARK_NAMES[j]] = {"a_mean": m[0], "b_mean": m[1]}
        for f in names:
            s = np.array(seg[f])
            med = np.median(s[:, :3], axis=0)
            s = s[(s[:, 1] > .5 * med[1]) & (s[:, 2] > .5 * med[2])]     # 원본 calibrate.py 와 같은 선별
            bent = np.abs(s[:, 3]) > 10
            lo, hi = np.percentile(s[:, 3], [3, 97])
            out["fingers"][f] = {"L1": med[0], "L2": med[1], "L3": med[2], "phi1_neutral_deg": float(np.median(neu[f])),
                                 "phi2_rom_deg": [lo - .5, hi + .5], "coupling_k": float(np.median(s[bent, 4] / s[bent, 3])) if bent.sum() > 5 else .7}
        tip = np.angle(np.exp(1j * np.array(ang)).mean(0))
        return out, tip, float(np.angle(np.exp(1j * tip).mean()) + math.pi)

    preds, info = {}, {}
    z = np.load(work / "hamer.npz") if (work / "hamer.npz").exists() else None
    for i, c in clips.items():
        n, train = len(c["xy"]), [j for j in clips if j != i]
        cal, tip_ang, wrist_ang = calib(train)
        base = np.repeat(np.mean([clips[j]["xy"].mean(0) for j in train], 0)[None], n, 0)
        for kind in ("none", "R0", "B"):
            m = masks(c, kind)
            v = view(c, m)
            P = {"mediapipe": mpipe(v)}
            if z is not None:
                idx, xy = z[f"{kind}/{i}/idx"], z[f"{kind}/{i}/xy"]
                P["hamer"] = np.stack([np.interp(np.arange(n), idx, k) for k in xy.reshape(len(idx), -1).T], 1).reshape(n, 21, 2)
            if kind != "none":
                memory, acc = np.zeros_like(v[0]), []
                for a, b in zip(v, m):
                    memory[~b] = a[~b]
                    acc.append(memory.copy())
                P["accumulate"] = mpipe(acc)
                # 원 판독은 정답 원 대신 화면의 검은 영역으로 한다. B안은 원 밑부분 둘레 + 고정 배율이 필요해 공격자에게 원을 준다.
                C = circ[i]
                blocked = [s["tip"] for s in c["cov"]] if kind == "B" else []      # 공격자에게 유리하게 알려줌
                obs = np.full((n, 5, 2), np.nan)
                for t in range(n):
                    r = np.hypot(XX - C[t, 0], YY - C[t, 1])
                    k, lab = cv2.connectedComponents((skin(v[t]) & (r > C[t, 2] + 2)).astype(np.uint8))
                    for q in range(1, k):
                        p = np.flatnonzero(lab.ravel() == q)
                        if len(p) < 30:
                            continue
                        far = p[r.ravel()[p] >= r.ravel()[p].max() - 1.5]
                        e = np.array([XX.ravel()[far].mean(), YY.ravel()[far].mean()])
                        d = np.abs(wrap(tip_ang - np.arctan2(*(e - C[t, :2])[::-1])))
                        f = int(d.argmin())
                        if d[f] < .4 and TIPS[f] not in blocked and np.hypot(*(e - C[t, :2])) > (1.02 * C[t, 2]):
                            if np.isnan(obs[t, f, 0]) or np.hypot(*(e - C[t, :2])) > np.hypot(*(obs[t, f] - C[t, :2])):
                                obs[t, f] = e
                bits = np.zeros((n, 5), int)
                ext = np.hypot(*np.moveaxis(obs - C[:, None, :2], -1, 0)) / C[:, 2:3]
                bits[np.nan_to_num(ext) > 1.12] = 1
                keep = [f for f in range(5) if TIPS[f] not in blocked]
                for name, lib in (("residual_known", list(clips)), ("residual_unseen", train)):
                    seqs = [(j, d) for j in lib for d in (1, -1)]
                    ref = {"sequences": [{"frames": [{"binary_vector": b} for b in vis(j)[::d][:, keep].tolist()]} for j, d in seqs]}
                    j, d = seqs[residual.match_sequence(bits[:, keep].tolist(), ref)["hamming"]["best_idx"]]
                    P[name] = at_phase(clips[j]["xy"][::d], n)
                    info[f"{name}/{kind}/{i}"] = f"{j}{'' if d == 1 else ' 역순'}"
                q = {j: at_phase(circ[j][:, None, :].repeat(2, 1)[..., :2], n)[:, 0] for j in clips}
                rr = {j: np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(circ[j])), circ[j][:, 2]) for j in clips}
                dist = {j: ((q[j] - C[:, :2]) ** 2).sum(1).mean() + ((rr[j] - C[:, 2]) ** 2).mean() for j in clips}
                P["mask_known"], P["mask_unseen"] = (at_phase(clips[min(l, key=dist.get)]["xy"], n) for l in (list(clips), train))
                info[f"mask_known/{kind}/{i}"] = min(clips, key=dist.get)

                def solve(o):
                    fr = [{"wrist_px": C[t, :2] + C[t, 2] * np.array([math.cos(wrist_ang), math.sin(wrist_ang)]), "center": C[t, :2], "radius": C[t, 2],
                           "fingers": {f: {"visible": not np.isnan(o[t, k, 0]), "tip_px": o[t, k]} for k, f in enumerate(names)}} for t in range(n)]
                    return ik.reconstruct_sequence(fr, cal)[0]
                P["ik"] = solve(obs)
                past, fut, tt = obs.copy(), obs.copy(), np.arange(n)
                for f in range(5):
                    ok = np.isfinite(obs[:, f, 0])
                    if ok.sum() < 3:
                        continue
                    last = None
                    for t in range(n):
                        if ok[t]:
                            last = obs[t, f] if last is None else .5 * last + .5 * obs[t, f]
                            past[t, f] = last
                    for a in (0, 1):
                        fut[:, f, a] = gaussian_filter1d(np.interp(tt, tt[ok], obs[ok, f, a]), 2)
                P["temporal_past"], P["temporal_future"] = solve(past), solve(fut)
                P["baseline"] = base
            for a, xy in P.items():
                preds.setdefault((a, kind), {})[i] = (xy, m)
    # 다른 채점으로 다시 계산할 수 있게 공격 좌표를 작업 폴더(저장소 밖)에 남긴다
    np.savez(work / "preds.npz", **{f"{a}/{k}/{i}": v[0] for (a, k), by in preds.items() for i, v in by.items()})
    rep = {"clips": list(clips), "rows": [], "info": info}
    for (a, kind), by in sorted(preds.items()):
        rows, pay = [], []
        for i, (xy, m) in by.items():
            t, n = clips[i]["xy"], len(clips[i]["xy"])
            base = preds["baseline", "R0"][i][0]
            palm = np.linalg.norm(t[:, 9] - t[:, 0], axis=1)[:, None]
            ok = np.isfinite(xy).all((1, 2))
            fill = np.where(ok[:, None, None], xy, base)
            p = np.rint(t).astype(int).clip(0, S - 1)
            hid = m[np.arange(n)[:, None], p[..., 1], p[..., 0]]
            e, b = np.linalg.norm(fill - t, axis=2) / palm, np.linalg.norm(base - t, axis=2) / palm
            rows.append({"id": i, "fail": 1 - ok.mean(), "all": e.mean(), "raw": e[ok].mean() if ok.any() else None,
                         "hidden": e[hid].mean() if hid.any() else None, "base_hidden": b[hid].mean() if hid.any() else None})
            pay.append({"id": i, "keyframes": kfs[i], "truth": (t / S).tolist(), "pred": (fill / S).tolist()})
        sc = json.loads(subprocess.run(["node", str(HERE / "score.cjs")], input=json.dumps(pay), capture_output=True, text=True, check=True).stdout)
        for r, s in zip(rows, sc):
            r.update(passed=s["passed"], score=s["score"], gates=s["gates"])
        rep["rows"].append({"attack": a, "kind": kind, "n": len(rows), "passed": sum(r["passed"] for r in rows), "score": np.mean([r["score"] for r in rows]),
                            "fail": np.mean([r["fail"] for r in rows]), "all": np.mean([r["all"] for r in rows]),
                            **({"gain_hidden": 1 - np.mean([r["hidden"] for r in rows]) / np.mean([r["base_hidden"] for r in rows])} if kind != "none" else {}), "per_clip": rows})
    # 사람 난이도 대리지표: 원 밖/덮개 밖에 남은 손끝 수, 피부 픽셀 비율
    rep["proxy"] = {k: {"tips": float(np.mean([(~preds["baseline", k][i][1][np.arange(len(c["xy"]))[:, None], *np.rint(c["xy"][:, TIPS]).astype(int).clip(0, S - 1).transpose(2, 0, 1)[::-1]]).sum(1).mean() for i, c in clips.items()]))} for k in ("R0", "B")}
    outpath.write_text(json.dumps(rep, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf8")
    for r in rep["rows"]:
        print(f"{r['attack']:16}{r['kind']:5} 통과={r['passed']}/{r['n']} 점수={r['score']:.2f} 실패={r['fail']:.2f} 전체={r['all']:.3f}", f"가린이득={r['gain_hidden']:.2f}" if "gain_hidden" in r else "")
    print(rep["proxy"], info)


if __name__ == "__main__":
    {"prep": prep, "hamer": hamer, "run": run}[sys.argv[1]](*map(Path, sys.argv[2:]))
