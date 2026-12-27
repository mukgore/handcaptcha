// Summarises result files from people, one line per session and then the totals.
//   node server/audio/analyze.cjs <file.json> [more files]
// Takes single result files and the "전체 받기" file of /audio-records/.
// Sessions with participant "test" are left out.
'use strict';
const fs = require('fs');
const median = v => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const percent = (n, of) => of ? `${n}/${of} (${Math.round(100 * n / of)}%)` : '0/0';
const num = (v, d = 2) => Number.isFinite(v) ? v.toFixed(d) : '-';
// Where someone was when they stopped, from the last thing they were told.
const STAGES = [['따라 하기', /시작할게요|새로운 소리로/], ['설명', /소리를 따라 해|두 가지를 함께|움직이는 대로 손을 천천히/],
    ['보정', /가장 (높고|낮고)|아직 (손이|주먹)|소리가 나는 쪽|위쪽이에요|아래쪽이에요/], ['손 위치 맞추기', /손이|손을|손등|어두워/], ['카메라 켜기', /카메라/]];
const stageOf = r => { for (const { text } of [...(r.guidance ?? [])].reverse()) for (const [name, pattern] of STAGES) if (pattern.test(text)) return name; return '시작 직후'; };

function summarise(records) {
    const kinds = Map.groupBy(records.filter(r => r.participant !== 'test'),
        r => r.captcha + (r.options?.gap === 'noise' ? '+잡음' : r.options?.dims === 3 ? '+앞뒤' : ''));
    for (const [kind, list] of kinds) {
        list.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
        console.log(`\n== ${kind}: 기록 ${list.length}개`);
        const seen = new Set(), firsts = [], reasons = new Map(), scored = [];
        for (const r of list) {
            const who = r.participant ?? r.id ?? r.startedAt, first = !seen.has(who), attempts = r.attempts ?? [];
            seen.add(who);
            if (first) firsts.push(r);
            for (const a of attempts) {
                const { result } = a, why = result.passed ? '통과' : result.reason;
                reasons.set(why, (reasons.get(why) ?? 0) + 1);
                if (Number.isFinite(result.gapError)) scored.push(a);
            }
            const fps = median(attempts.map(a => a.frames.length / (a.frames.at(-1)?.t || NaN)));
            console.log(`${r.startedAt.slice(0, 16)} ${String(who).slice(0, 8).padEnd(8)} ${first ? '처음' : '반복'} ${r.outcome.padEnd(7)} 시도 ${attempts.length}` +
                ` ${Math.round((r.durationMs ?? 0) / 1000)}초 ${num(fps, 0)}fps ${attempts.map(a => a.result.passed ? '통과' : a.result.reason).join(',') || '멈춘 곳: ' + stageOf(r)}`);
        }
        // Only the first session of each device: repeats have practised.
        const reached = firsts.filter(r => r.attempts?.length);
        console.log(`기기별 첫 기록 ${firsts.length}개 | 과제까지 도달 ${percent(reached.length, firsts.length)}` +
            ` | 첫 시도 통과 ${percent(firsts.filter(r => r.attempts?.[0]?.result.passed).length, firsts.length)}` +
            ` | 세 번 안에 통과 ${percent(firsts.filter(r => r.outcome === 'passed').length, firsts.length)}` +
            ` | 통과까지 중앙값 ${num(median(firsts.filter(r => r.outcome === 'passed').map(r => r.durationMs / 1000)), 0)}초`);
        console.log('시도별 결과:', [...reasons].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || '-');
        if (!scored.length) continue;
        const limits = scored.find(a => a.scoring)?.scoring.limits;
        console.log('기준:', JSON.stringify(limits ?? {}));
        const show = (name, pick) => { const v = scored.map(pick).filter(Number.isFinite).sort((a, b) => a - b);
            console.log(`  ${name.padEnd(12)} 최소 ${num(v[0])} 중앙 ${num(median(v))} 최대 ${num(v.at(-1))}`); };
        show('heardError', a => a.result.heardError);
        show('heardMovement', a => Math.min(...[a.result.heardMovement].flat()));
        show('gapError', a => a.result.gapError);
        show('gapMovement', a => a.result.gapMovement);
        show('lagMs', a => a.result.lagMs);
        const suspects = scored.filter(a => a.result.signals?.suspect?.length);
        console.log(`  봇으로 의심된 시도 ${percent(suspects.length, scored.length)} | 소리가 0.1초 넘게 늦은 시도 ${percent(scored.filter(a => a.parts.some(p => p.lateMs > 100)).length, scored.length)}`);
    }
}
if (require.main === module) {
    const files = process.argv.slice(2);
    if (!files.length) { console.error('사용법: node server/audio/analyze.cjs <파일.json> ...'); process.exit(1); }
    summarise(files.flatMap(f => JSON.parse(fs.readFileSync(f, 'utf8'))));
}
module.exports = { summarise, stageOf };
