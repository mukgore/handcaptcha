// 움직임 점수: 1 = 원본과 같음, 0 = 가만히 있는 손과 같음, 음수 = 가만히 있는 것보다 나쁨.
// 기존 가중합 점수는 정지한 손도 통과할 수 있어 쓰지 않는다. AI 공격 시험에 쓴 식과 같다.
'use strict';
const { normalize, T, N, FPS } = require('./motion.cjs');
const JOINTS = [4, 8, 12, 16, 20, 6, 10, 14, 18, 3]; // 손끝 5개와 중간 관절
const THRESHOLD = .5;   // 시험 전에 고정한 통과선
const MAX_LAG = 8;      // 허용하는 반응 지연(프레임) = 0.53초
const REVIEW_LAG = 22;  // 다시 보기에서만 살펴보는 지연 = 1.47초. 판정에는 쓰지 않는다
const MIN_SAMPLES = 12;

const median = a => { a = [...a].sort((x, y) => x - y); const h = a.length >> 1; return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2; };
const percentile = (a, p) => { a = [...a].sort((x, y) => x - y); const t = p * (a.length - 1), l = Math.floor(t); return a[l] + (a[Math.min(l + 1, a.length - 1)] - a[l]) * (t - l); };
const center = seq => { // 관절마다 시간 중앙값을 빼서 자세가 아니라 움직임만 남긴다
    const mid = JOINTS.map((_, j) => [0, 1].map(d => median(seq.map(p => p[j][d]))));
    return p => p.map((q, j) => [q[0] - mid[j][0], q[1] - mid[j][1]]);
};

function resample(samples, count) { // 영상 시각 0, 1/15, ... 에 맞춰 직선 보간
    let k = 0;
    return Array.from({ length: count }, (_, f) => {
        const t = f / FPS;
        while (k < samples.length - 2 && samples[k + 1].t < t) k++;
        const a = samples[k], b = samples[k + 1], w = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t || 1)));
        return a.p.map((q, j) => [q[0] * (1 - w) + b.p[j][0] * w, q[1] * (1 - w) + b.p[j][1] * w]);
    });
}

/** samples: [{t: 영상 시각(초), lm: 21개 [x, y]}] → {score, strict, lag: 점수를 낸 지연(프레임), errors: 그때 프레임별 오차} */
function scoreRound(round, samples, maxLag = MAX_LAG) {
    if (samples.length < MIN_SAMPLES) return { score: null, strict: null, samples: samples.length };
    const side = P => Math.sign(P[17][0] - P[5][0]), target = Math.sign(round.frames.reduce((s, P) => s + side(P), 0));
    const mirrored = Math.sign(samples.reduce((s, x) => s + side(x.lm), 0)) !== target; // 카메라 좌우 반전은 점수에 영향을 주지 않는다
    const user = resample(samples.map(({ t, lm }) => {
        const p = normalize(lm); return { t, p: JOINTS.map(j => [mirrored ? -p[j][0] : p[j][0], p[j][1]]) };
    }), T + maxLag);
    const base = round.frames.map(P => { const p = normalize(P); return JOINTS.map(j => p[j]); });
    const b = base.map(center(base)), size = JOINTS.map((_, j) => percentile(b.map(p => Math.hypot(...p[j])), .9));
    let used = JOINTS.map((_, j) => j).filter(j => size[j] >= .12);
    if (used.length < 3) used = JOINTS.map((_, j) => j).sort((x, y) => size[y] - size[x]).slice(0, 3);
    const ref = b.reduce((s, p) => s + used.reduce((a, j) => a + Math.hypot(...p[j]), 0), 0) / T;
    // strict: 전체 4등분과 완전 가림 구간 가운데 가장 나쁜 구간의 점수
    const windows = [0, 1, 2, 3].map(i => [i * T / 4, (i + 1) * T / 4]).concat([round.blackout]);
    let score = -Infinity, strict = -Infinity, best = 0, errors = [];
    for (let lag = 0; lag <= maxLag; lag++) {
        const part = user.slice(lag, lag + T), u = part.map(center(part));
        const err = u.map((p, f) => used.reduce((a, j) => a + Math.hypot(p[j][0] - b[f][j][0], p[j][1] - b[f][j][1]), 0));
        const over = (s, e) => 1 - err.slice(s, e).reduce((a, x) => a + x, 0) / (e - s) / Math.max(ref, 1e-6);
        if (over(0, T) > score) { score = over(0, T); best = lag; errors = err.map(e => e / used.length); }
        strict = Math.max(strict, Math.min(...windows.map(w => over(...w))));
    }
    return { score, strict, samples: samples.length, lag: best, errors, mirrored };
}

/** 판정이 끝난 뒤에만 내보내는 비교 자료. 문제는 다시 쓰이지 않는다. errors는 손바닥 길이 대비 비율 */
function reviewRound(round, samples) {
    const near = v => Math.round(v * 1000) / 1000;
    const at = r => r.score === null ? null : { score: near(r.score), lagSeconds: near(r.lag / FPS), errors: r.errors.map(near) };
    const judged = scoreRound(round, samples);
    return {
        fps: FPS, frameSize: N, blackout: round.blackout,
        circles: round.circles.map(f => f.map(c => c.map(near))),
        answer: round.frames.map(P => P.map(p => [near(p[0]), near(p[1])])),
        mirrored: judged.mirrored ?? false,
        judged: at(judged), relaxed: at(scoreRound(round, samples, REVIEW_LAG)), // relaxed: 지연을 1.47초까지 허용했다면
    };
}
module.exports = { scoreRound, reviewRound, THRESHOLD, MAX_LAG };
