"""1라운드 재비교: 큰 동작 60개에서 R0 와 B 를 같은 공격으로 비교한다. 주 채점은 score_tips.py, 기준 0.70.
python round1_big.py <동작 폴더> <공격 원본 폴더> <hand_landmarker.task> <hbig_{none,R0,B}.npz 의 앞부분> <출력.json> [개수]"""
import itertools, json, math, os, pickle, subprocess, sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

ARG = sys.argv[1:]
os.environ["REDBLUE_BIG"] = "1"
sys.argv = ["round1.py", ARG[0], ARG[1], ARG[2], ARG[3], ARG[4], ".", "."]
import cv2
import numpy as np
from scipy.optimize import least_squares

import round1 as r
from masks import CX, CY, H, R, TIPS, W, angle, frame, load_clip, mask, shown, sectors, wrap
import score_tips

CIRCLE, PASS = ((CX, CY), R), .70
CENTER, LIB, FINGERS, NAMES = r.CENTER, r.LIB, r.FINGERS, r.NAMES
MEAN_MOTION = lambda n: np.mean([r.at_phase(c["xy"], np.linspace(0, 1, n)) for c in LIB], axis=0)


def read_cover(img):
    """덮개 구간을 픽셀에서 읽고, 그 안에 평소 손끝 방향이 들어가는 손가락을 덮인 손가락으로 본다."""
    x, y = np.rint(CX + 170 * np.cos(r.RING)).astype(int), np.rint(CY + 170 * np.sin(r.RING)).astype(int)
    ring = np.abs(img[y, x].astype(int) - r.COLOR).max(1) <= 2
    covered = tuple(t for t, a in zip(TIPS, r.TIP_ANGLE) if ring[np.abs(wrap(r.RING - a)).argmin()])
    return ring, covered


# ---------- 시간 맥락: 손끝 반지름(중심까지 거리)의 시간 변화를 잇고, 참조 동작에서 반지름별 평균 손가락 모양을 찾는다 ----------
BINS = np.arange(20, 131, 5)
SHAPE = {}
for _k, _f in enumerate(NAMES):
    _rad = np.hypot(*(r.POOL[:, TIPS[_k]] - CENTER).T)
    _i = np.clip(np.digitize(_rad, BINS) - 1, 0, len(BINS) - 1)
    _have = np.array([b for b in range(len(BINS)) if (_i == b).sum() >= 5])
    _m = np.array([r.POOL[_i == b][:, FINGERS[_f]["chain"]].mean(0) for b in _have])
    SHAPE[_f] = (BINS[_have] + 2.5, _m)
HIDDEN_R = [float(np.median(d[d < R])) if (d < R).any() else R - 5 for d in (np.hypot(*(r.POOL[:, t] - CENTER).T) for t in TIPS)]


def attack_temporal(obs, first, covered, future):
    n = len(obs)
    out = np.repeat(r.LIB_MEAN[None], n, 0).copy()
    for k, f in enumerate(NAMES):
        d = np.hypot(*(obs[:, k] - CENTER).T)
        if first is not None and np.isnan(d[0]):
            d[0] = np.hypot(*(first[TIPS[k]] - CENTER))      # 가리기 전 첫 화면에서는 손끝이 다 보인다
        ok = np.flatnonzero(np.isfinite(d))
        if not len(ok):
            continue
        rad = d.copy()
        for a, b in zip(ok, [*ok[1:], n]):
            if b - a <= 1:
                continue
            v0 = np.clip(d[a] - d[a - 3], -9, 9) / 3 if a >= 3 and np.isfinite(d[a - 3]) else 0.
            t = np.arange(1, b - a)
            if TIPS[k] in covered:
                rad[a + 1:b] = d[a]
            elif future and b < n:                           # 들어갈 때와 나올 때의 속도로 사이를 채움(3차 곡선)
                v1 = np.clip(d[b + 3] - d[b], -9, 9) / 3 if b + 3 < n and np.isfinite(d[b + 3]) else 0.
                L, u = b - a, t / (b - a)
                c = ((2 * u**3 - 3 * u**2 + 1) * d[a] + (u**3 - 2 * u**2 + u) * L * v0 + (-2 * u**3 + 3 * u**2) * d[b] + (u**3 - u**2) * L * v1)
                rad[a + 1:b] = np.clip(c, 25, R + 4)
            else:                                            # 과거만: 보이던 속도로 들어가 숨은 손끝의 흔한 위치에 머묾
                goal = HIDDEN_R[k] if a > 0 or d[a] > R else d[a]
                tau = max(4., abs(goal - d[a]) / max(abs(v0), .8))
                rad[a + 1:b] = goal + (d[a] - goal) * np.exp(-t / tau)
        x, m = SHAPE[f]
        for j, joint in enumerate(FINGERS[f]["chain"]):
            for a in (0, 1):
                out[:, joint, a] = np.interp(rad, x, m[:, j, a])
    return out


# ---------- 전부 아는 공격: gen_big.cjs 의 생성식을 옮겨, 가능한 자세 순서를 모두 견주고 사후 평균을 낸다 ----------
PATTERN = {"index-middle": (1, 2), "index-middle-ring": (1, 2, 3), "middle-ring-pinky": (2, 3, 4)}  # 보류 패턴은 넣지 않음
FLEXION = [np.radians(np.cumsum(x)) for x in ((9, 15, 9), *[(70, 95, 55)] * 4)]
LEVEL = np.array([.15, .575, 1.])


def ease(n, k1, k2):
    """프레임마다 네 키프레임 자세를 섞는 비율 (n, 4)"""
    t, kf = np.arange(n), np.array([0, k1, k2, n - 1.])
    i = np.where(t < k1, 0, np.where(t < k2, 1, 2))
    u = np.clip((t - kf[i]) / (kf[i + 1] - kf[i]), 0, 1)
    e = u**3 * (10 + u * (-15 + 6 * u))
    out = np.zeros((n, 4))
    out[t, i] = 1 - e
    out[t, i + 1] += e
    return out


def proj(X, Y, Z, yaw, pitch):
    p = -.52 + pitch
    zz = np.cos(yaw) * Z - np.sin(yaw) * X
    return np.stack([np.cos(yaw) * X + np.sin(yaw) * Z, -np.cos(p) * (Y - r.PIV) + np.sin(p) * zz], -1)


def finger(f, flex, fan, yaw, pitch):
    """손가락 f 의 뿌리와 관절 3개 (..., 4, 2) px"""
    base, o, L, spread, ff, _ = r.FJ[f]
    mid = r.FJ[2][1]
    palm = (proj(0, r.PIV, 0, yaw, pitch) + proj(*mid, yaw, pitch)) / 2
    X, Y, Z = (np.full(np.broadcast(flex, fan).shape, v, float) for v in o)
    pts = [proj(X, Y, Z, yaw, pitch)]
    for s in range(3):
        d, bend = spread + ff * fan + ((0, .17, .27)[s] if f == 0 else 0), FLEXION[f][s] * flex
        X, Y, Z = X + L[s] * np.sin(d) * np.cos(bend), Y + L[s] * np.cos(d) * np.cos(bend), Z + L[s] * np.sin(bend)
        pts.append(proj(X, Y, Z, yaw, pitch))
    return CENTER + (np.stack(pts, -2) - palm[..., None, :]) * r.SC


def unpack(p):
    return p[:20].reshape(4, 5), np.radians(p[20:24]), np.radians(p[24:28]), np.radians(p[28:32]), p[32], p[33]


def synth(p, n):
    flex, fan, yaw, pitch, k1, k2 = unpack(p)
    e = ease(n, k1, k2)
    fan, yaw, pitch = e @ fan, e @ yaw, e @ pitch
    out = np.zeros((n, 21, 2))
    palm = (proj(0, r.PIV, 0, yaw, pitch) + proj(*r.FJ[2][1], yaw, pitch)) / 2
    out[:, 0] = CENTER + (proj(0, r.PIV, 0, yaw, pitch) - palm) * r.SC
    for f in range(5):
        b = r.FJ[f][0]
        out[:, b:b + 4] = finger(f, e @ flex[:, f], fan, yaw, pitch)
    return out


def tip_cost(tip, obs, seen0, f, covered, ring):
    """손끝 궤적 후보 (..., T, 2) 의 오차(제곱합). 보이면 위치, 안 보이면 원 밖에 있을 수 없다는 조건, 덮이면 덮개 범위."""
    d = np.hypot(tip[..., 0] - CX, tip[..., 1] - CY)
    if TIPS[f] in covered:
        a = np.arctan2(tip[..., 1] - CY, tip[..., 0] - CX)
        rel, me = wrap(a - r.TIP_ANGLE[f]), wrap(r.RING - r.TIP_ANGLE[f])
        near = ring & (np.abs(me) < .6)
        out, m = d > .9 * R, 12 / d
        lo = np.where(out, rel - m, 9).min(-1)
        hi = np.where(out, rel + m, -9).max(-1)
        # 옆 덮개와 붙었을 수 있어 덮개가 예측보다 좁을 때만 크게 벌준다. 넓은 쪽은 약하게
        gap = np.stack([me[near].min() - lo, hi - me[near].max()], -1)
        cost = ((np.clip(np.where(gap > 0, gap, gap * .5), -.4, .4) * 100 / 3) ** 2).sum(-1)
    else:
        miss = np.isnan(obs[:, 0])
        e = np.where(miss, np.clip(d - (R + 4), 0, 20), np.clip(np.hypot(tip[..., 0] - np.nan_to_num(obs[:, 0]), tip[..., 1] - np.nan_to_num(obs[:, 1])), 0, 20))
        cost = (e**2).mean(-1) * 30 / 1.5**2            # 약 30개 독립 관측, 잡음 1.5px 로 봄
    if seen0 is not None:                                   # 공개된 첫 화면(MediaPipe, 잡음 7px)
        cost = cost + ((tip[..., 0, :] - seen0[TIPS[f]]) ** 2).sum(-1) / 7**2
    return cost


COMBOS = np.array(list(itertools.product(range(3), repeat=4)))


def attack_full(obs, first, ring, covered, n):
    step = np.arange(0, n, 3)
    o = obs[step]
    glob = [np.radians(7.), 0., np.radians(4.)]
    best = (np.inf,)
    lo_k, hi_k = 43, 56
    for k1 in range(lo_k, hi_k + 1, 2):
        for k2 in range(k1 + lo_k, k1 + hi_k + 1, 2):
            if not lo_k - 1 <= n - 1 - k2 <= hi_k + 1:
                continue
            e = ease(n, k1, k2)[step]
            table = []
            for f in range(1, 5):
                move = LEVEL[COMBOS] @ e.T                  # (81, T)
                table.append(tip_cost(finger(f, move, *glob)[..., 3, :], o[:, f], first, f, covered, ring))
            rest = [float(tip_cost(finger(f, np.full((1, len(step)), .18), *glob)[..., 3, :], o[:, f], first, f, covered, ring)[0]) for f in range(1, 5)]
            for name, group in PATTERN.items():
                c = sum(table[f - 1].min() if f in group else rest[f - 1] for f in range(1, 5))
                if c < best[0]:
                    best = (c, name, k1, k2, [table[f - 1].argmin() if f in group else -1 for f in range(1, 5)])
    _, name, k1, k2, pick = best
    prior = np.full((4, 5), .18)
    prior[:, 0] = .15
    for f, c in enumerate(pick, 1):
        if c >= 0:
            prior[:, f] = LEVEL[COMBOS[c]]
    p0 = np.r_[prior.ravel(), np.full(4, 7.), np.zeros(4), np.full(4, 4.), k1, k2]
    sigma = np.r_[np.tile([.09, .05, .05, .05, .05], 4), np.full(4, 1.8), np.full(4, 2.3), np.full(4, 1.8), 1.5, 1.5]
    lo = np.r_[np.zeros(20), np.full(4, 4.), np.full(4, -4.), np.full(4, 1.), k1 - 3, k2 - 3]
    hi = np.r_[np.full(20, 1.), np.full(4, 10.), np.full(4, 4.), np.full(4, 7.), k1 + 3, k2 + 3]
    hide = np.array([t in covered for t in TIPS])
    miss = np.isnan(o[..., 0])

    def resid(p):
        tip = synth(p, n)[step][:, TIPS]
        d = np.hypot(tip[..., 0] - CX, tip[..., 1] - CY)
        e = np.where(miss[..., None], 0, np.clip(tip - np.nan_to_num(o), -12, 12))
        h = np.where(miss & ~hide, np.clip(d - (R + 4), 0, 12), 0)
        w = math.sqrt(30 / len(step)) / 1.5
        out = [e.ravel() * w, h.ravel() * w, (p - p0) / sigma]
        if first is not None:
            out.append(((tip[0] - first[TIPS]) / 7).ravel())
        return np.concatenate(out)
    fit = least_squares(resid, np.clip(p0, lo + 1e-6, hi - 1e-6), bounds=(lo, hi), x_scale=sigma, diff_step=1e-3, max_nfev=25)
    p = fit.x
    xy = synth(p, n)
    flex, fan, yaw, pitch, k1, k2 = unpack(p)
    e = ease(n, k1, k2)
    fan, yaw, pitch = e @ fan, e @ yaw, e @ pitch
    for f in PATTERN[name]:                                 # 숨은 동안의 굽힘은 여러 답이 가능하므로 가능도로 평균
        cand = np.array(list(itertools.product(*[(flex[k, f], *LEVEL) for k in range(4)])))
        pts = finger(f, cand @ e.T, fan, yaw, pitch)
        c = tip_cost(pts[..., 3, :][:, step], o[:, f], first, f, covered, ring)
        w = np.exp(-(c - c.min()) / 2)
        xy[:, r.FJ[f][0]:r.FJ[f][0] + 4] = np.tensordot(w / w.sum(), pts, 1)
    return xy, name


def work(args):
    directory, kind = args
    cv2.setNumThreads(1)
    c = load_clip(directory)
    n, out, info = len(c["xy"]), {}, {}
    out["mediapipe"] = r.mediapipe_run(shown(c, kind))
    if kind == "none":
        return c["id"], kind, out, info
    images = [img for t, img in shown(c, kind) if t >= 0]
    ring, covered = read_cover(images[0])
    obs = np.array([r.tips_in(img, covered) for img in images])
    out["accumulate"] = r.mediapipe_run(r.accumulated(c, kind))
    first = r.mediapipe_run([(0, frame(c, 0))])[0]
    first = first if np.isfinite(first).all() else None
    out["residual"] = r.attack_residual(obs, covered, n)
    out["ik"] = r.attack_ik(obs, r.calibration())
    out["mask_only"] = MEAN_MOTION(n)
    if covered:                                             # 덮개 모양이 비슷한 참조 동작 12개의 평균
        d = [(r.ring_of(l, covered) ^ ring).sum() for l in LIB]
        out["mask_only"] = np.mean([r.at_phase(LIB[i]["xy"], np.linspace(0, 1, n)) for i in np.argsort(d)[:12]], axis=0)
    out["temporal_past"] = attack_temporal(obs, first, covered, False)
    out["temporal_future"] = attack_temporal(obs, first, covered, True)
    out["full_knowledge"], info["pattern"] = attack_full(obs, first, ring, covered, n)
    out["full_no_preview"], _ = attack_full(obs, None, ring, covered, n)
    # 진단용(공격에는 쓰지 않음)
    truth = {s["tip"] for s in sectors(c)} if kind == "B" else set()
    d, dist = np.linalg.norm(obs - c["xy"][:, TIPS], axis=2), np.linalg.norm(c["xy"][:, TIPS] - CENTER, axis=2)
    (x, y), rr = r.residual.detect_circle(cv2.cvtColor(images[0], cv2.COLOR_RGB2GRAY))
    info |= {"cover_ok": set(covered) == truth, "first_ok": first is not None, "tip_err_px": float(np.nanmedian(d)),
             "tip_wrong": float((np.isfinite(d) & (d > 15)).mean()), "circle_err_px": float(max(math.hypot(x - CX, y - CY), abs(rr - R)))}
    return c["id"], kind, out, info


def main():
    dirs = sorted(d for d in r.ROOT.iterdir() if d.is_dir())
    clips = {c["id"]: c for c in map(load_clip, dirs)}
    c0 = LIB[0]                                             # 생성식 이식 검산: 참조 동작을 JS 결과와 맞춰 본다
    n0, k0 = len(c0["xy"]), c0["keyframes"]
    best = min((least_squares(lambda p: (synth(np.r_[p, k0[1:3]], n0)[k0] - c0["xy"][k0]).ravel(),
                np.r_[np.full(20, s), np.full(4, 7), np.zeros(4), np.full(4, 4)]) for s in (.2, .5, .8)), key=lambda f: f.cost)
    port = float(np.abs(synth(np.r_[best.x, k0[1:3]], n0) - c0["xy"]).max())
    assert port < .05, f"생성식 이식 오차 {port}px"
    limit = int(ARG[5]) if len(ARG) > 5 else len(dirs)
    dirs = [dirs[i] for i in np.linspace(0, len(dirs) - 1, limit).astype(int)]
    cache, preds, infos = Path(ARG[4]).with_suffix(".pkl"), {}, {}
    if not cache.exists():
        with ProcessPoolExecutor(4) as ex:
            cache.write_bytes(pickle.dumps(list(ex.map(work, [(d, k) for d in dirs for k in ("none", "R0", "B")]))))
    for cid, kind, out, info in pickle.loads(cache.read_bytes()):
        infos[f"{kind}/{cid}"] = info
        for a, xy in out.items():
            preds.setdefault((a, kind), {})[cid] = xy
    for kind in ("none", "R0", "B"):
        file = Path(f"{ARG[3]}_{kind}.npz")
        if file.exists():
            z = np.load(file)
            for cid in list(preds["mediapipe", kind]):
                idx, xy, n = z[f"{kind}/{cid}/idx"], z[f"{kind}/{cid}/xy"], len(clips[cid]["xy"])
                preds.setdefault(("hamer", kind), {})[cid] = np.stack(
                    [np.interp(np.arange(n), idx, v) for v in xy.reshape(len(idx), -1).T], 1).reshape(n, 21, 2)
    for kind in ("R0", "B"):
        preds["baseline", kind] = {cid: MEAN_MOTION(len(clips[cid]["xy"])) for cid in preds["mediapipe", kind]}
        preds["still", kind] = {cid: np.repeat(r.LIB_MEAN[None], len(clips[cid]["xy"]), 0) for cid in preds["mediapipe", kind]}
    report, table = {"port_error_px": port, "rows": [], "info": infos}, {}
    rng = np.random.default_rng(0)
    for (attack, kind), by in sorted(preds.items()):
        payload, score, fail, allerr = [], {}, [], []
        for cid, xy in by.items():
            c = clips[cid]
            ok = np.isfinite(xy).all((1, 2))
            fill = np.where(ok[:, None, None], xy, MEAN_MOTION(len(ok)))
            score[cid] = score_tips.score(fill, c["xy"], CIRCLE)
            fail.append(1 - ok.mean())
            allerr.append((np.linalg.norm(fill - c["xy"], axis=2) / np.linalg.norm(c["xy"][:, 9] - c["xy"][:, 0], axis=1)[:, None]).mean())
            payload.append({"id": cid, "keyframes": c["keyframes"], "truth": (c["xy"] / [W, H]).tolist(), "pred": (fill / [W, H]).tolist()})
        old = json.loads(subprocess.run(["node", str(Path(__file__).parent / "score.cjs")], input=json.dumps(payload), capture_output=True, text=True, check=True).stdout)
        v = np.array(list(score.values()))
        ci = np.percentile(v[rng.integers(0, len(v), (10000, len(v)))].mean(1), [2.5, 97.5])
        table[attack, kind] = score
        report["rows"].append({"attack": attack, "kind": kind, "n": len(v), "passed": int((v >= PASS).sum()), "mean": v.mean(), "ci": ci.tolist(),
                               "max": v.max(), "fail": np.mean(fail), "all_error": np.mean(allerr), "old_passed": sum(o["passed"] for o in old), "scores": score})
    report["B_minus_R0"] = {}
    for a in sorted({a for a, k in table if k == "B"}):
        if (a, "R0") in table:
            d = np.array([table[a, "B"][i] - table[a, "R0"][i] for i in table[a, "B"]])
            report["B_minus_R0"][a] = [d.mean(), *np.percentile(d[rng.integers(0, len(d), (10000, len(d)))].mean(1), [2.5, 97.5])]
    Path(ARG[4]).write_text(json.dumps(report, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf8")
    for x in report["rows"]:
        print(f"결과 {x['attack']:16}{x['kind']:5} {x['passed']:2}/{x['n']} 평균 {x['mean']:6.2f} [{x['ci'][0]:.2f},{x['ci'][1]:.2f}] 최고 {x['max']:.2f} 실패 {x['fail']:.2f} 전체오차 {x['all_error']:.3f} 기존채점 {x['old_passed']}")
    for a, d in report["B_minus_R0"].items():
        print(f"결과 차이 B-R0 {a:16} {d[0]:+.2f} [{d[1]:+.2f},{d[2]:+.2f}]")
    v = {k: i for k, i in infos.items() if "pattern" in i}
    for kind in ("R0", "B"):
        w = {k: i for k, i in v.items() if k.startswith(kind)}
        print("결과 진단", kind, "이식", f"{port:.4f}", {q: round(float(np.mean([i[q] for i in w.values()])), 3) for q in ("cover_ok", "first_ok", "tip_err_px", "tip_wrong", "circle_err_px")},
              "패턴 적중", np.mean([k.split("/")[1].rsplit("-", 1)[0] == i["pattern"] for k, i in w.items()]).round(2))


if __name__ == "__main__":
    main()
