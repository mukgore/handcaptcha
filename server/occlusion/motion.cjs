// 손동작을 매번 새로 만들고 가림을 씌운다. 좌표(정답)는 이 프로세스 밖으로 나가지 않는다.
// AI 공격 시험에 쓴 생성기와 같은 규격이다: 80x80, 15fps, 56프레임(3.7초).
'use strict';
const crypto = require('crypto');
const N = 80, FPS = 15;
// 손가락별 [시작 관절 번호, 뿌리 위치, 마디 길이, 벌림각, 벌림 계수, 굽힘 단위(도), 굵기]
const FINGERS = [
    [1, [-33, -84, 8], [56, 38, 33], -.94, -.9, [9, 15, 9], 14],
    [5, [-48, -7, 2], [48, 27, 24], -.23, -1, [21, 27, 20.8], 14],
    [9, [-16, 0, 0], [54, 32, 26], -.025, -.1, [22, 28, 21], 14],
    [13, [14, -8, -2], [50, 31, 26], .14, .55, [22, 28, 21], 13],
    [17, [43, -20, -6], [40, 22, 24], .24, 1, [22, 25, 14.25], 12],
];
const TIPS = [4, 8, 12, 16, 20];

// 예측할 수 없는 난수(암호학적). 점 무늬에 많이 쓰이므로 덩어리로 받아 둔다.
const pool = new Uint32Array(16384); let at = pool.length;
function rnd() {
    if (at >= pool.length) { crypto.randomFillSync(pool); at = 0; }
    return pool[at++] / 4294967296;
}
const uni = (a, b) => a + (b - a) * rnd();
const int = (a, b) => Math.floor(uni(a, b)); // [a, b)
const gauss = s => s * Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const rad = d => d * Math.PI / 180;
const ease = u => u ** 3 * (10 - 15 * u + 6 * u * u);

// 자세를 뽑아 부드럽게 잇는다. 굽힘 0(폄)~3.6(주먹). easy: 자세를 4개로 고정하고 자세마다 분명히 멈춘다.
function flexion(T, easy) {
    const K = easy ? 4 : int(3, 6), base = rnd() < .5 ? (rnd() < .5 ? .3 : 3) : uni(.1, 3.4);
    const poses = [[0, 1, 2, 3, 4].map(() => base + gauss(.2))];
    while (poses.length < K) {
        const prev = poses[poses.length - 1]; let next;
        if (rnd() < .35) { const c = uni(.1, 3.4); next = prev.map(() => c + gauss(.25)); }
        else {
            const move = prev.map(() => rnd() < .4); move[int(0, 5)] = true;
            next = prev.map((v, i) => move[i] ? (v > 1.6 ? uni(0, 1) : uni(1.6, 3.5)) : v + gauss(.15));
            for (let i = 2; i < 5; i++) for (const j of [i - 1, i + 1]) {
                if (j > 1 && j < 5 && move[i] && !move[j]) next[j] += .2 * (next[i] - prev[i]);
            }
        }
        poses.push(next.map(v => clamp(v, 0, 3.6)));
    }
    const seg = Array.from({ length: K - 1 }, () => easy ? uni(1, 1.3) : uni(.6, 1.4)), hold = Array.from({ length: K }, () => easy ? uni(.5, .8) : uni(0, .5));
    const total = [...seg, ...hold].reduce((a, b) => a + b);
    return Array.from({ length: T }, (_, f) => {
        let t = f / (T - 1) * total, k = 0;
        while (k < K - 1 && t > hold[k] + seg[k]) { t -= hold[k] + seg[k]; k++; }
        const e = k < K - 1 ? ease(clamp((t - hold[k]) / seg[k], 0, 1)) : 0;
        return poses[k].map((v, i) => (k < K - 1 ? v + (poses[k + 1][i] - v) * e : v) * (i ? 1 : .8));
    });
}

// 굽힘 → 화면 좌표. 부를 때마다 손 비율, 시점, 크기, 기울기를 새로 뽑는다.
function project(flex, n, thumbRight) {
    const T = flex.length;
    const L = FINGERS.map(() => 1 + gauss(.05)), yaw = rad(uni(-8, 8)), pitch = -.3 + rad(uni(-10, 10));
    const fan = rad(uni(-2, 8)), twist = uni(-.1, .15), sc = n / 300 * uni(.75, 1.1), rot = rad(uni(-15, 15));
    const u = n / 80, ox = n * uni(.45, .55), oy = n * uni(.78, .88);
    const drift = [gauss(2 * u), gauss(2 * u)], sway = [gauss(u), gauss(u)], freq = uni(.3, 1);
    const frames = flex.map((fl, f) => {
        const p = new Array(21); p[0] = [0, -114, 0];
        FINGERS.forEach(([b, o, len, spread, fa, unit], i) => {
            let [x, y, z] = o, bend = 0; p[b] = [x, y, z];
            for (let s = 0; s < 3; s++) {
                const d = spread + fa * fan + (i ? 0 : [0, .17, .27][s] + twist + (s ? .22 * fl[0] : 0));
                bend += rad(unit[s]) * fl[i];
                x += len[s] * L[i] * Math.sin(d) * Math.cos(bend);
                y += len[s] * L[i] * Math.cos(d) * Math.cos(bend);
                z += len[s] * L[i] * Math.sin(bend);
                p[b + s + 1] = [x, y, z];
            }
        });
        const t = T > 1 ? f / (T - 1) : 0, w = Math.sin(2 * Math.PI * t * freq);
        const dx = ox + drift[0] * t + sway[0] * w, dy = oy + drift[1] * t + sway[1] * w;
        return p.map(([x, y0, z]) => {
            const y = y0 + 114, xx = Math.cos(yaw) * x + Math.sin(yaw) * z, zz = Math.cos(yaw) * z - Math.sin(yaw) * x;
            const yy = -Math.cos(pitch) * y + Math.sin(pitch) * zz, depth = Math.sin(pitch) * y + Math.cos(pitch) * zz;
            const X = dx + sc * (Math.cos(rot) * xx - Math.sin(rot) * yy), Y = dy + sc * (Math.sin(rot) * xx + Math.cos(rot) * yy);
            return [thumbRight ? n - X : X, Y, depth];
        });
    });
    return { frames, sc };
}

// ===== 그리기: 캡슐과 다각형을 직접 채운다(외부 패키지 없음) =====
function shapes(P, sc) {
    const out = [], back = [P[0][0] - (P[9][0] + P[13][0]) / 2, P[0][1] - (P[9][1] + P[13][1]) / 2];
    const l = Math.hypot(...back) || 1, up = [back[0] / l, back[1] / l], s = Math.sign(P[17][0] - P[5][0]) || 1;
    const cap = (a, b, w, tone) => out.push({ a, b, r: Math.max(.5, w * sc), tone });
    cap(P[0], [P[0][0] + up[0] * 90 * sc, P[0][1] + up[1] * 90 * sc], 30, -6);
    out.push({ poly: [[P[0][0] - 28 * sc * s, P[0][1]], P[1], P[2], [P[5][0] - 12 * sc * s, P[5][1] - 4 * sc],
        [P[9][0], P[9][1] - 8 * sc], [P[13][0], P[13][1] - 6 * sc], [P[17][0] + 12 * sc * s, P[17][1]], [P[0][0] + 30 * sc * s, P[0][1]]], tone: 0 });
    [...FINGERS].sort((a, b) => P[a[0] + 3][2] - P[b[0] + 3][2]).forEach(([b, , , , , , w]) => {
        for (let k = 0; k < 3; k++) cap(P[b + k], P[b + k + 1], w - k + 1.5, -28);
        for (let k = 0; k < 3; k++) cap(P[b + k], P[b + k + 1], w - k - 1, P[b + k + 1][2] * .12);
    });
    return out;
}
function paint(P, sc, n, put) { // put(픽셀 번호, 덮인 비율 0~1, 밝기 차)
    for (const { a, b, r, poly, tone } of shapes(P, sc)) {
        const xs = poly ? poly.map(p => p[0]) : [a[0] - r, a[0] + r, b[0] - r, b[0] + r];
        const ys = poly ? poly.map(p => p[1]) : [a[1] - r, a[1] + r, b[1] - r, b[1] + r];
        const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1), x1 = Math.min(n - 1, Math.ceil(Math.max(...xs)) + 1);
        const y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1), y1 = Math.min(n - 1, Math.ceil(Math.max(...ys)) + 1);
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
            let cover;
            if (poly) {
                let inside = false;
                for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
                    const [xi, yi] = poly[i], [xj, yj] = poly[j];
                    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
                }
                cover = inside ? 1 : 0;
            } else {
                const dx = b[0] - a[0], dy = b[1] - a[1], t = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
                cover = clamp(r + .5 - Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy), 0, 1);
            }
            if (cover > 0) put(y * n + x, cover, tone);
        }
    }
}
function silhouette(P, sc, n) {
    const m = new Uint8Array(n * n);
    paint(P, sc, n, (i, c) => { if (c >= .5) m[i] = 1; });
    return m;
}
function gray(P, sc, n, skin = 205, bg = 95) {
    const im = new Float32Array(n * n).fill(bg);
    paint(P, sc, n, (i, c, tone) => { im[i] += (skin + tone - im[i]) * c; });
    return Uint8Array.from(im, v => clamp(v, 0, 255));
}

// ===== 가림 =====
const mean = (P, ids) => ids.reduce((a, i) => [a[0] + P[i][0] / ids.length, a[1] + P[i][1] / ids.length], [0, 0]);
const wave = (lo, T) => { const w = lo + 1.2 * rnd(), h = rnd(); return f => Math.sin(2 * Math.PI * (f / (T - 1) * w + h)); };
// 원 두 개. 위치와 크기는 동작 전체의 평균에서만 정하고 그 뒤로는 손과 무관하게 움직인다.
function twoCircles(frames, small, large) {
    const T = frames.length;
    const base = frames.map(P => {
        const M = mean(P, [1, 5, 9, 13, 17]), W = P[0], k = .975;
        return [W[0] + k * (M[0] - W[0]), W[1] + k * (M[1] - W[1]), k * Math.hypot(M[0] - W[0], M[1] - W[1])];
    });
    const avg = g => frames.reduce((s, _, f) => s + g(f), 0) / T;
    const big = Math.max(...base.map(c => c[2])) * large, cx = avg(f => base[f][0]), cy = avg(f => base[f][1]), r = avg(f => base[f][2]);
    const wx = avg(f => frames[f][0][0]), wy = avg(f => frames[f][0][1]), mx = avg(f => frames[f][9][0]), my = avg(f => frames[f][9][1]);
    const [a, b, s, c, d] = [.4, .4, .6, .5, .5].map(lo => wave(lo, T));
    const all = frames.map((_, f) => [
        [cx + 3.5 * a(f), cy + 3.5 * b(f), big * (1 + .06 * s(f))],
        [wx + (mx - wx) * 1.75 + c(f) * .9 * r, wy + (my - wy) * 1.75 + d(f) * .32 * r, r * small],
    ]);
    return small ? all : all.map(c => c.slice(0, 1));
}
// 완전 가림 0.8초: 손끝이 가장 빠르게 움직이는 구간 부근. 처음과 끝은 피한다.
function blackout(frames, len) {
    const T = frames.length;
    const p = frames.map(normalize), v = p.map((q, f) => f + 1 < T ? TIPS.reduce((s, i) => s + Math.hypot(p[f + 1][i][0] - q[i][0], p[f + 1][i][1] - q[i][1]), 0) : 0);
    const sums = []; for (let s = 0; s + len <= T; s++) sums.push(v.slice(s, s + len).reduce((a, b) => a + b));
    const top = Math.max(...sums); let best = 5, bv = -1;
    for (let s = 5; s < T - len - 4; s++) { const x = sums[s] + rnd() * top * .15; if (x > bv) { bv = x; best = s; } }
    return [best, best + len];
}

// 점 영상: 손 안의 점과 배경의 점이 서로 다른 방향으로 흐른다. 정지 화면 한 장에는 손이 보이지 않는다.
// 방향은 프레임마다 바뀌고, 점은 life 확률로 새 점이 되며, flip 비율만큼은 아무 정보가 없다.
function dotVideo(sils, circles, black, { flip, life }) {
    const n = N, size = n * n, coin = () => rnd() < .5 ? 1 : 0;
    let hand = Uint8Array.from({ length: size }, coin), back = Uint8Array.from({ length: size }, coin);
    const roll = (src, dy, dx) => {
        const out = new Uint8Array(size);
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) out[((y + dy + n) % n) * n + (x + dx + n) % n] = src[y * n + x];
        return out;
    };
    const step = () => [int(-2, 3), int(-2, 3)];
    return sils.map((sil, f) => {
        const a = step(); let b = step();
        while (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < 2) b = step();
        hand = roll(hand, ...a); back = roll(back, ...b);
        if (life) for (const tex of [hand, back]) for (let i = 0; i < size; i++) if (rnd() < life) tex[i] = coin();
        const bits = Buffer.alloc(size / 8);
        if (f >= black[0] && f < black[1]) return bits; // 전부 0 = 까만 화면
        for (let i = 0; i < size; i++) {
            const x = i % n, y = (i - x) / n, hidden = circles[f].some(([cx, cy, r]) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r);
            if (hidden || rnd() < flip ? coin() : sil[i] ? hand[i] : back[i]) bits[i >> 3] |= 128 >> (i & 7);
        }
        return bits;
    });
}
function grayVideo(frames, sc, circles, black) {
    return frames.map((P, f) => {
        if (f >= black[0] && f < black[1]) return Buffer.alloc(N * N);
        const im = gray(P, sc, N);
        for (let i = 0; i < im.length; i++) {
            const x = i % N, y = (i - x) / N;
            if (circles[f].some(([cx, cy, r]) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r)) im[i] = 0;
        }
        return Buffer.from(im);
    });
}

// 손목을 원점으로, 손목~중지 뿌리 길이를 1로
function normalize(P) {
    const w = P[0], h = Math.max(Math.hypot(P[9][0] - w[0], P[9][1] - w[1]), 1e-6);
    return P.map(p => [(p[0] - w[0]) / h, (p[1] - w[1]) / h]);
}

const MODES = {
    // frames: 길이, large: 큰 원 크기, small: 작은 원 크기(0이면 없음), black: 완전 가림 프레임 수, maxLag: 허용하는 반응 지연(프레임), threshold: 통과선
    dots: { kind: 'bits', frames: 56, large: 1.12, small: .55, black: 12, maxLag: 8, threshold: .5, flip: .16, life: .3 },
    gray: { kind: 'gray', frames: 90, easy: true, large: 1.12, small: 0, black: 12, maxLag: 22, threshold: .3 },
};
const PREVIEW_N = 200;
/** 문제 하나. frames와 blackout은 서버만 쓰고, video와 preview만 내보낸다. */
function makeRound(mode, thumbRight, change = {}) { // change: 공격 시험에서 조건을 바꿔 볼 때만 쓴다
    const m = { ...MODES[mode], ...change }, flex = flexion(m.frames, m.easy), { frames, sc } = project(flex, N, thumbRight);
    const circles = twoCircles(frames, m.small, m.large), black = blackout(frames, m.black);
    const video = m.kind === 'bits' ? dotVideo(frames.map(P => silhouette(P, sc, N)), circles, black, m) : grayVideo(frames, sc, circles, black);
    // 시작 자세 그림은 같은 굽힘을 '다른 손'(비율, 시점, 크기가 다름)으로 그린다.
    const start = project(flex.slice(0, 1), PREVIEW_N, thumbRight);
    return { frames, blackout: black, circles, maxLag: m.maxLag, threshold: m.threshold, video, kind: m.kind, startPose: start.frames[0], preview: Buffer.from(gray(start.frames[0], start.sc, PREVIEW_N)) };
}
module.exports = { makeRound, normalize, MODES, N, FPS, PREVIEW_N };
