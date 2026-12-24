"""1라운드: 현재 가림(R0)과 B안에 같은 공격을 돌린다.
python round1.py <동작 폴더> <공격 원본 폴더> <hand_landmarker.task> <hamer.npz> <출력.json> <보정 동작 폴더> <hamer_calib.npz>

*_cal: 인식기와 생성기의 관절 위치 정의 차이(관절별 상수)를 참조 동작 시드 101-105에서 재서 뺀 판."""
import json, math, os, pickle, subprocess, sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2
import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.optimize import least_squares

HERE = Path(__file__).parent
ROOT, ORIG, TASK, HAMER, OUT = [Path(p).resolve() for p in sys.argv[1:6]]
CALIB, HAMER_CALIB = [Path(p).resolve() for p in sys.argv[6:8]]
sys.path[:0] = [str(HERE), str(ORIG / "circle_edge_attack"), str(ORIG / "captcha_attack")]
import phase2_attack as residual            # 사용자 원본
import calibrate, ik_reconstruct as ik      # 사용자 원본
from common2 import FINGERS, LANDMARK_NAMES, BASE_JOINTS
from masks import CX, CY, H, R, TIPS, W, COLOR, angle, apply, frame, hidden, load_clip, mask, shown, wrap

NAMES = list(FINGERS)                       # THUMB..PINKY, TIPS 와 같은 순서
CENTER = np.array([CX, CY], float)
BIG = os.environ.get("REDBLUE_BIG")      # round1_big.py 가 큰 동작 참조 목록으로 바꿔 쓴다
LIB = json.loads(subprocess.check_output(["node", str(HERE / "gen_big.cjs"), "101", "140"] if BIG else ["node", str(HERE / "library.cjs")]))
for c in LIB:
    c["xy"] = np.array(c.pop("frames"))
POOL = np.concatenate([c["xy"] for c in LIB])
LIB_MEAN = POOL.mean(0)
OUT_OF = lambda q: q[np.hypot(*(q - CENTER).T) > .9 * R]     # 원 안에 숨은 손끝 위치는 뺀다
TIP_ANGLE = np.array([np.angle(np.exp(1j * angle(OUT_OF(POOL[:, t]))).mean()) for t in TIPS])
GRID = np.linspace(0, 1, 60)


def at_phase(xy, u):
    s = np.asarray(u) * (len(xy) - 1)
    lo = np.floor(s).astype(int)
    hi = np.minimum(lo + 1, len(xy) - 1)
    f = (s - lo)[:, None, None]
    return xy[lo] * (1 - f) + xy[hi] * f


# ---------- 화면에서 읽는 단서 (정답 좌표를 쓰지 않음) ----------
RING = np.arange(-1800, 1800) * np.pi / 1800


def ring_of(lib, pair):
    out = np.zeros(len(RING), bool)
    for t in pair:
        q = OUT_OF(lib["xy"][:, t])
        if not len(q):
            continue
        d, m = wrap(angle(q) - angle(q[0])), 12 / np.hypot(*(q - CENTER).T)
        lo, hi = (d - m).min(), (d + m).max()
        out |= np.abs(wrap(RING - angle(q[0]) - (lo + hi) / 2)) <= (hi - lo) / 2
    return out


PAIRS = [(a, b) for i, a in enumerate(TIPS) for b in TIPS[i + 1:]]
PAIR_RINGS = {p: np.array([ring_of(c, p) for c in LIB]) for p in PAIRS}


def read_cover(img):
    """덮개 각도 범위를 픽셀에서 읽고 어느 두 손가락인지 맞힌다."""
    x, y = np.rint(CX + 170 * np.cos(RING)).astype(int), np.rint(CY + 170 * np.sin(RING)).astype(int)
    ring = np.abs(img[y, x].astype(int) - COLOR).max(1) <= 2
    if not ring.any():
        return ring, ()
    return ring, min(PAIRS, key=lambda p: (PAIR_RINGS[p] ^ ring).sum(1).min())


YY, XX = np.mgrid[0:H, 0:W]
RAD, ANG = np.hypot(XX - CX, YY - CY), np.arctan2(YY - CY, XX - CX)


def skin(img):
    return img[..., 0].astype(int) > img[..., 2].astype(int) + 20


def tips_in(img, covered):
    """원 밖 피부 덩어리마다 중심에서 가장 먼 점을 손끝으로 본다. 안 보이면 NaN."""
    out = np.full((5, 2), np.nan)
    n, lab = cv2.connectedComponents((skin(img) & (RAD > R + 1) & (YY < CY + 40)).astype(np.uint8))
    for i in range(1, n):
        p = np.flatnonzero(lab.ravel() == i)
        if len(p) < 6:
            continue
        r = RAD.ravel()[p]
        far = p[r >= r.max() - 1]
        q = np.array([XX.ravel()[far].mean(), YY.ravel()[far].mean()])
        order = np.argsort(np.abs(wrap(TIP_ANGLE - angle(q))))
        k = next((j for j in order if TIPS[j] not in covered), None)
        if k is None or abs(wrap(TIP_ANGLE[k] - angle(q))) > .35:
            continue
        if np.isnan(out[k, 0]) or np.hypot(*(q - CENTER)) > np.hypot(*(out[k] - CENTER)):
            out[k] = q
    return out


# ---------- 공격 ----------
def attack_residual(obs, covered, n):
    """원본 match_sequence. 수정: 원 위치 고정값 사용, 참조 라이브러리 교체, 덮인 손가락 비트 제외."""
    keep = [k for k in range(5) if TIPS[k] not in covered]
    # 원본의 '반지름 12% 넘게 보이면 1' 기준을 그대로 쓴다
    bits = lambda q: (np.hypot(*np.moveaxis(q - CENTER, -1, 0)) - R > .12 * R).astype(int)
    seqs = [(c["xy"], d) for c in LIB for d in (1, -1)]
    ref = {"sequences": [{"frames": [{"binary_vector": v} for v in bits(xy[::d][:, TIPS])[:, keep].tolist()]}
                         for xy, d in seqs]}
    seen = np.where(np.isnan(obs), CENTER, obs)
    best = residual.match_sequence(bits(seen)[:, keep].tolist(), ref)["hamming"]["best_idx"]
    xy, d = seqs[best]
    return at_phase(xy[::d], np.linspace(0, 1, n))


def calibration():
    """원본 calibrate.py 의 국소 좌표/꺾임각 함수로 참조 동작에서 손 비율을 구한다."""
    base, seg, neutral = {j: [] for j in BASE_JOINTS}, {f: [] for f in NAMES}, {f: [] for f in NAMES}
    for c in LIB:
        for i, lm in enumerate(c["xy"][::3]):
            w, s, u, perp, a = calibrate.local_frame(lm)
            for j in BASE_JOINTS:
                base[j].append(calibrate.to_local(lm[j], w, s, u, perp))
            for f, spec in FINGERS.items():
                p = [lm[spec["base"]], *[lm[k] for k in spec["chain"]]]
                g = np.diff(p, axis=0)
                seg[f].append([*(np.linalg.norm(g, axis=1) / s), calibrate.turn_deg(g[0], g[1]), calibrate.turn_deg(g[1], g[2])])
                if (np.hypot(*(lm[TIPS] - CENTER).T) > R).all() if BIG else i == 0:
                    neutral[f].append(math.degrees(wrap(math.atan2(g[0][1], g[0][0]) - a)))
    out = {"base_joint_fan": {}, "fingers": {}}
    for j in BASE_JOINTS:
        m = np.median(base[j], axis=0)
        out["base_joint_fan"][LANDMARK_NAMES[j]] = {"a_mean": m[0], "b_mean": m[1]}
    for f in NAMES:
        s = np.array(seg[f])
        if BIG:                             # 원본 calibrate.py 처럼 화면 쪽으로 접혀 짧아진 표본은 뺀다
            med = np.median(s, axis=0)
            s = s[(s[:, 1] > .5 * med[1]) & (s[:, 2] > .5 * med[2])]
        bent = np.abs(s[:, 3]) > 10
        lo, hi = np.percentile(s[:, 3], [3, 97])
        out["fingers"][f] = {"L1": np.median(s[:, 0]), "L2": np.median(s[:, 1]), "L3": np.median(s[:, 2]),
                             "phi1_neutral_deg": float(np.mean(neutral[f])), "phi2_rom_deg": [lo - .5, hi + .5],
                             "coupling_k": float(np.median(s[bent, 4] / s[bent, 3])) if bent.sum() > 5 else .7}
    return out


def attack_ik(obs, calib):
    """원본 reconstruct_sequence. 수정: 원이 화면에 고정돼 손목과 크기는 참조 평균값을 쓴다.
    덮인 손가락은 원본의 '안 보임' 처리(직전 값 또는 중립 자세)를 그대로 따른다."""
    base = np.linalg.norm(LIB_MEAN[BASE_JOINTS].mean(0) - LIB_MEAN[0])
    # 원본은 손목->원 중심 방향을 손의 축으로 쓴다. 고정 원에서는 손목->MCP 평균 방향으로 바꾼다.
    axis = LIB_MEAN[0] + (LIB_MEAN[BASE_JOINTS].mean(0) - LIB_MEAN[0])
    frames = [{"wrist_px": LIB_MEAN[0], "center": axis, "radius": base * 1.95 / 2,
               "fingers": {f: {"visible": not np.isnan(o[0]), "tip_px": o} for f, o in zip(NAMES, row)}} for row in obs]
    return ik.reconstruct_sequence(frames, calib)[0]


def attack_mask_only(ring, covered, n):
    """가림 모양과 재생 길이만 사용. 덮개 모양이 비슷한 참조 동작 12개의 평균."""
    use = LIB
    if covered:
        d = (PAIR_RINGS[covered] ^ ring).sum(1)
        use = [LIB[i] for i in np.argsort(d)[:12]]
    return np.mean([at_phase(c["xy"], np.linspace(0, 1, n)) for c in use], axis=0)


def attack_temporal(obs, first, covered, future):
    """가림 전 첫 화면에서 읽은 손(first, MediaPipe)을 출발점으로 손끝 변화를 잇는다.
    future=False: 과거만(직전 값 유지 + 인과 평활). True: 앞뒤 보간 + 양방향 평활."""
    n = len(obs)
    t = np.arange(n)
    shift = np.zeros((n, 5))                # 손끝이 중심 쪽으로 움직인 양 (px)
    known = []
    for k, tip in enumerate(TIPS):
        start = np.hypot(*(first[tip] - CENTER))
        d = np.hypot(*(obs[:, k] - CENTER).T) - start
        ok = ~np.isnan(d)
        if tip in covered or not ok.any():
            continue
        known.append(k)
        if future:
            shift[:, k] = gaussian_filter1d(np.interp(t, t[ok], d[ok]), 2)
        else:
            last = 0.
            for i in range(n):
                last = .5 * last + .5 * d[i] if ok[i] else last
                shift[i, k] = last
    length = np.array([np.hypot(*(first[t] - CENTER)) for t in TIPS])
    for k in range(5):                      # 덮인 손가락은 보이는 손가락의 평균 변화 비율로 채움
        if k not in known and known:
            shift[:, k] = (shift[:, known] / length[known]).mean(1) * length[k]
    out = np.repeat(first[None], n, 0).copy()
    for k, f in enumerate(NAMES):
        chain = FINGERS[f]["chain"]
        unit = (first[TIPS[k]] - CENTER) / length[k]
        for j, share in zip(chain, (1 / 3, 2 / 3, 1)):
            out[:, j] += shift[:, k, None] * unit * share
    return out


# 전부 아는 공격: motion.js 의 생성식을 옮겨 보이는 손끝과 덮개 모양에 매개변수를 맞춘다
SC, PIV = .76, -114
FJ = [(1, (-33, -84, 8), (56, 38, 33), -.94, -.9, (9, 15, 9)), (5, (-48, -7, 2), (48, 27, 24), -.23, -1, (21, 27, 20.8)),
      (9, (-16, 0, 0), (54, 32, 26), -.025, -.1, (22, 28, 21)), (13, (14, -8, -2), (50, 31, 26), .14, .55, (22, 28, 21)),
      (17, (43, -20, -6), (40, 22, 24), .24, 1, (22, 25, 14.25))]
PATTERN = {"soft-curl": ((.16, .76, .88, .86, .47), 1), "index-led": ((.14, .91, .63, .48, .35), .75),
           "outside-led": ((.12, .34, .64, .88, .56), .85)}


def synth(name, p, n):
    """p = 강도, 중간 굽힘, yaw(도), pitch(도), 첫째/둘째 키프레임"""
    strength, mid, yaw, pitch, k1, k2 = p
    flex, fan = PATTERN[name]
    var = np.array([[.16, .85, -.25], [1, .12, 1], [mid, .55, .45], [.24, 1, -.45]])
    kf, t = np.array([0, k1, k2, n - 1.]), np.arange(n)
    i = np.where(t < k1, 0, np.where(t < k2, 1, 2))
    u = np.clip((t - kf[i]) / (kf[i + 1] - kf[i]), 0, 1)
    e = (u ** 3 * (10 + u * (-15 + 6 * u)))[:, None]
    curl, fanv, turn = (var[i] + (var[i + 1] - var[i]) * e).T
    y, pt, fanv = np.radians(yaw) * turn, -.52 + np.radians(pitch) * turn, np.radians(5) * fan * fanv

    def proj(X, Y, Z):
        zz = np.cos(y) * Z - np.sin(y) * X
        return np.stack([np.cos(y) * X + np.sin(y) * Z, -np.cos(pt) * (Y - PIV) + np.sin(pt) * zz], 1)
    out, one = np.zeros((n, 21, 2)), np.ones(n)
    out[:, 0] = proj(0 * one, PIV * one, 0 * one)
    for f, (b, o, L, spread, ff, fl) in enumerate(FJ):
        X, Y, Z = (v * one for v in o)
        bend = 0 * one
        out[:, b] = proj(X, Y, Z)
        for s in range(3):
            d = spread + ff * fanv + ((0, .17, .27)[s] if b == 1 else 0)
            bend = bend + np.radians(fl[s]) * (.12 + flex[f] * strength * .87 * curl)
            X, Y, Z = X + L[s] * np.sin(d) * np.cos(bend), Y + L[s] * np.cos(d) * np.cos(bend), Z + L[s] * np.sin(bend)
            out[:, b + s + 1] = proj(X, Y, Z)
    return CENTER + (out - (out[:, :1] + out[:, 9:10]) / 2) * SC


def attack_full(obs, ring, covered, n, seed):
    rng = np.random.default_rng(seed)
    lo, hi = np.array([.82, .44, -4, 2, 43, 86]), np.array([1, .61, 4, 6, 56, 112])
    best = (np.inf, None)

    def residuals(p, name):
        xy = synth(name, p, n)
        d = xy[:, TIPS] - obs
        r = np.clip(np.where(np.isnan(d), 0, d), -15, 15)[::2].ravel() / math.sqrt(n * 5)
        if covered:                         # 덮개 모양과 예측 덮개 모양의 차이
            r = np.append(r, (ring_of({"xy": xy}, covered) ^ ring).sum() / 30)
        return r
    for name in PATTERN:
        starts = rng.uniform(lo, hi, (40, 6))
        starts[:, 5] = np.maximum(starts[:, 5], starts[:, 4] + 40)
        starts = sorted(starts, key=lambda p: (residuals(p, name) ** 2).sum())[:3]
        for s in starts:
            f = least_squares(residuals, s, args=(name,), bounds=(lo, hi), x_scale=hi - lo, diff_step=1e-3, max_nfev=40)
            if f.cost < best[0]:
                best = (f.cost, synth(name, f.x, n), name)
    return best[1], best[2]


# ---------- MediaPipe ----------
def landmarker(video):
    from mediapipe.tasks.python import BaseOptions, vision
    mode = vision.RunningMode.VIDEO if video else vision.RunningMode.IMAGE
    return vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=str(TASK)), running_mode=mode, num_hands=1,
        min_hand_detection_confidence=.35, min_tracking_confidence=.4))  # attack_mediapipe.py 와 같은 값


def mediapipe_run(images):
    import mediapipe as mp
    out = {}
    with landmarker(True) as lm:
        for t, img in images:
            r = lm.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(img)), (t + 30) * 33)
            if t >= 0:
                out[t] = [[p.x * W, p.y * H] for p in r.hand_landmarks[0]] if r.hand_landmarks else np.full((21, 2), np.nan)
    return np.array([out[t] for t in sorted(out)], float)


def accumulated(clip, kind):
    """가려진 픽셀을 가장 최근에 보였던 화면으로 채운다. 가림이 고정이라 대부분 첫 공개 화면이 남는다."""
    m, memory = mask(clip, kind), frame(clip, 0).copy()
    for t, img in shown(clip, kind):
        if t >= 0:
            memory[~m] = img[~m]
            img = memory
        yield t, img


def mediapipe_bias():
    d = []
    for c in map(load_clip, sorted(CALIB.iterdir())):
        for k in c["keyframes"]:
            d.append(mediapipe_run([(0, frame(c, k))])[0] - c["xy"][k])
    return np.nanmean(d, 0)


def work(args):
    directory, kind, bias = args
    cv2.setNumThreads(1)
    c = load_clip(directory)
    n, out, info = len(c["xy"]), {}, {}
    out["mediapipe"] = mediapipe_run(shown(c, kind))
    out["mediapipe_cal"] = out["mediapipe"] - bias
    if kind == "none":
        return c["id"], kind, out, info
    images = [img for t, img in shown(c, kind) if t >= 0]
    ring, covered = read_cover(images[0])
    obs = np.array([tips_in(img, covered) for img in images])
    out["accumulate"] = mediapipe_run(accumulated(c, kind))
    out["accumulate_cal"] = out["accumulate"] - bias
    first = mediapipe_run([(0, frame(c, 0))])[0]
    info["first_ok"] = bool(np.isfinite(first).all())
    if not info["first_ok"]:
        first = LIB_MEAN
    out["residual"] = attack_residual(obs, covered, n)
    out["ik"] = attack_ik(obs, calibration())
    out["mask_only"] = attack_mask_only(ring, covered, n)
    cal = first - bias if info["first_ok"] else first
    for tag, start in (("", first), ("_cal", cal)):
        out["temporal_past" + tag] = attack_temporal(obs, start, covered, False)
        out["temporal_future" + tag] = attack_temporal(obs, start, covered, True)
    out["full_knowledge"], info["pattern"] = attack_full(obs, ring, covered, n, 1)
    # 진단용(공격에는 쓰지 않음): 덮개 손가락과 손끝을 제대로 읽었는지
    from masks import sectors
    info["cover_ok"] = kind == "R0" or set(covered) == {s["tip"] for s in sectors(c)}
    d = np.linalg.norm(obs - c["xy"][:, TIPS], axis=2)
    info["tip_err_px"], info["tip_seen"] = float(np.nanmedian(d)), float(np.isfinite(d).sum(1).mean())
    (x, y), r = residual.detect_circle(cv2.cvtColor(images[0], cv2.COLOR_RGB2GRAY))
    info["circle_err_px"] = float(max(math.hypot(x - CX, y - CY), abs(r - R)))
    return c["id"], kind, out, info


def main():
    dirs = sorted(d for d in ROOT.iterdir() if d.is_dir())
    clips = {c["id"]: c for c in map(load_clip, dirs)}
    # 생성식 이식 검산: 참조 동작 하나를 JS 결과와 맞춰 본다
    ref = LIB[0]
    fit = least_squares(lambda p: (synth(ref["name"], p, len(ref["xy"])) - ref["xy"]).ravel(),
                        [.9, .5, .5, 4, *ref["keyframes"][1:3]], x_scale=[.1, .1, 4, 2, 5, 5])
    port = float(np.abs(fit.fun).max())
    assert port < .05, f"생성식 이식 오차 {port}px"
    limit = int(sys.argv[8]) if len(sys.argv) > 8 else len(dirs)
    with ProcessPoolExecutor(1) as ex:      # 부모에서 MediaPipe를 쓰면 fork된 작업자가 멈춘다
        bias = ex.submit(mediapipe_bias).result()
    preds, infos = {}, {}
    cache = OUT.with_suffix(".pkl")         # 공격 출력 저장. HaMeR 결과가 늦게 나오면 채점만 다시 한다
    if not cache.exists():
        with ProcessPoolExecutor(4) as ex:
            cache.write_bytes(pickle.dumps(list(ex.map(work, [(d, k, bias) for d in dirs[:limit] for k in ("none", "R0", "B")]))))
    for cid, kind, out, info in pickle.loads(cache.read_bytes()):
        infos[f"{kind}/{cid}"] = info
        for a, xy in out.items():
            preds.setdefault((a, kind), {})[cid] = xy
    if HAMER.exists():
        z, zc = np.load(HAMER), np.load(HAMER_CALIB)
        lib = [load_clip(d) for d in sorted(CALIB.iterdir())]
        hbias = np.mean(np.concatenate([zc[f"none/{c['id']}/xy"] - c["xy"][zc[f"none/{c['id']}/idx"]] for c in lib]), 0)
        for kind in ("none", "R0", "B"):
            for cid in clips:
                if f"{kind}/{cid}/idx" not in z:
                    continue
                idx, xy, n = z[f"{kind}/{cid}/idx"], z[f"{kind}/{cid}/xy"], len(clips[cid]["xy"])
                full = np.stack([np.interp(np.arange(n), idx, v) for v in xy.reshape(len(idx), -1).T], 1).reshape(n, 21, 2)
                if kind == "none":          # 대조는 추론한 키프레임만 비교
                    full[np.setdiff1d(np.arange(n), idx)] = np.nan
                preds.setdefault(("hamer", kind), {})[cid] = full
                preds.setdefault(("hamer_cal", kind), {})[cid] = full - hbias
    means = {cid: c["xy"].mean(0) for cid, c in clips.items()}
    for kind in ("R0", "B"):
        preds["baseline", kind] = {cid: np.repeat(np.mean([m for o, m in means.items() if o != cid], 0)[None], len(c["xy"]), 0)
                                   for cid, c in clips.items()}
    report = {"port_error_px": port, "rows": [], "info": infos, "per_clip": {}}
    for (attack, kind), by in sorted(preds.items()):
        rows, payload = [], []
        for cid, xy in by.items():
            c, base = clips[cid], preds["baseline", "R0"][cid]
            palm = np.linalg.norm(c["xy"][:, 9] - c["xy"][:, 0], axis=1)[:, None]
            ok = np.isfinite(xy).all((1, 2))
            used = c["keyframes"] if attack.startswith("hamer") and kind == "none" else range(len(ok))
            fail = 1 - ok[list(used)].mean()
            err = lambda p: np.linalg.norm(p - c["xy"], axis=2) / palm
            raw = float(np.nanmean(err(xy))) if ok.any() else None
            filled = np.where(ok[:, None, None], xy, base)
            hid = hidden(c, kind)
            e, b = err(filled), err(base)
            rows.append({"id": cid, "fail": float(fail), "raw": raw, "all": float(e.mean()), "base_all": float(b.mean()),
                         "hidden": float(e[hid].mean()) if hid.any() else None, "base_hidden": float(b[hid].mean()) if hid.any() else None,
                         "extra": float(e[hid & ~hidden(c, "R0")].mean()) if kind == "B" else None,
                         "base_extra": float(b[hid & ~hidden(c, "R0")].mean()) if kind == "B" else None})
            payload.append({"id": cid, "keyframes": c["keyframes"], "truth": (c["xy"] / [W, H]).tolist(), "pred": (filled / [W, H]).tolist()})
        row = {"attack": attack, "kind": kind, "n": len(rows), "fail": np.mean([r["fail"] for r in rows]),
               "raw": np.mean([r["raw"] for r in rows if r["raw"] is not None] or [np.nan]), "all": np.mean([r["all"] for r in rows])}
        if kind != "none":
            sc = json.loads(subprocess.run(["node", str(HERE / "score.cjs")], input=json.dumps(payload), capture_output=True, text=True, check=True).stdout)
            row["passed"], row["score"] = sum(s["passed"] for s in sc), np.mean([s["score"] for s in sc])
            rng = np.random.default_rng(0)
            pick = rng.integers(0, len(rows), (10000, len(rows)))
            for key in ("hidden", "all", "extra"):
                if key == "extra" and kind != "B":
                    continue
                a, b = (np.array([r[k] for r in rows]) for k in (key, "base_" + key))
                g = 1 - a[pick].mean(1) / b[pick].mean(1)
                row[key], row["base_" + key] = a.mean(), b.mean()
                row["gain_" + key] = [1 - a.mean() / b.mean(), *np.percentile(g, [2.5, 97.5])]
        report["rows"].append(row)
        report["per_clip"][f"{attack}/{kind}"] = rows
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf8")
    for r in report["rows"]:
        g = r.get("gain_hidden")
        print(f"{r['attack']:16}{r['kind']:5} n={r['n']} 실패={r['fail']:.2f} 원오차={r['raw']:.3f} 전체={r['all']:.3f}", end=" ")
        print(f"통과={r['passed']} 점수={r['score']:.2f} 가린={r['hidden']:.3f}/{r['base_hidden']:.3f} 이득={g[0]:.2f}[{g[1]:.2f},{g[2]:.2f}]"
              + (f" 추가가림이득={r['gain_extra'][0]:.2f}" if r["kind"] == "B" else "") if g else "")
    v = [i for k, i in infos.items() if not k.startswith("none")]
    print("덮개 판독", np.mean([i["cover_ok"] for i in v]), "첫화면 인식", np.mean([i["first_ok"] for i in v]),
          "손끝오차px", np.mean([i["tip_err_px"] for i in v]), "원오차px", max(i["circle_err_px"] for k, i in infos.items() if k.startswith("R0")),
          "패턴 적중", np.mean([k.split("/")[1].rsplit("-", 1)[0] == i["pattern"] for k, i in infos.items() if "pattern" in i]))


if __name__ == "__main__":
    main()
