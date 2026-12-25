'use strict';
const fs = require('fs'), path = require('path');
// Every row is a yes/no question with the measured value beside it. No weighted total:
// weights would be invented numbers.
module.exports = out => {
    const variants = ['base', 'core', 'a', 'b', 'c', 'd', 'f', 'g', 'h', 'e', 'e2'].filter(v => fs.existsSync(path.join(out, v + '.json')));
    const rep = { runs: {}, layout: {} };
    for (const v of variants) { const r = JSON.parse(fs.readFileSync(path.join(out, v + '.json'), 'utf8')); Object.assign(rep.runs, r.runs); Object.assign(rep.layout, r.layout); rep.seed = r.seed; rep.readingSpeed = r.readingSpeed; }
    const R = (v, n) => rep.runs[`${v}/${n}`] || {}, L = v => Object.entries(rep.layout).filter(([k]) => k.startsWith(v + '/')).flatMap(([k, o]) => Object.entries(o).filter(([, a]) => a && typeof a === 'object').map(([s, a]) => ({ at: k.split('/')[1] + '/' + s, ...a })));
    const s = ms => ms === null || ms === undefined ? '없음' : (ms / 1000).toFixed(1) + '초';
    const rows = [
        ['정상 수행을 끝까지 마침', v => [R(v, 'normal').finished && R(v, 'slow').finished, `정상 ${R(v, 'normal').seconds}초 / 느림 ${R(v, 'slow').seconds}초`]],
        ['왼손으로도 끝까지 마침', v => [!!R(v, 'left').passed, `${R(v, 'left').seconds}초`]],
        ['움직이기 0.5초 전에 예고', v => { const l = [...(R(v, 'normal').lead || [])]; return [l.length > 0 && Math.min(...l) >= 500, `최소 ${s(Math.min(...l))}`]; }],
        ['핵심 안내를 읽을 시간이 충분함', v => { const m = R(v, 'normal').mask; return [m.shownMs >= m.needMs, `${s(m.shownMs)} / 필요 ${s(m.needMs)}`]; }],
        ['시작할 때 진행률이 0', v => [R(v, 'normal').firstProgress === 0, `${R(v, 'normal').firstProgress}칸`]],
        ['손을 놓치면 0.6초 안에 알림', v => { const x = R(v, 'lostShort').lostNotice; return [x !== null && x !== undefined && x <= 600, s(x)]; }],
        ['손을 오래 놓쳐도 다시 해서 완료', v => [!!R(v, 'lostLong').finished, `${R(v, 'lostLong').seconds}초`]],
        ['동작을 놓친 뒤 스스로 복구', v => [!!R(v, 'missed').finished, R(v, 'missed').finished ? `${R(v, 'missed').seconds}초` : '못 끝냄']],
        ['막혔을 때 10초 안에 벗어날 방법 제시', v => { const x = R(v, 'stuck').helpAfter; return [x !== null && x !== undefined && x <= 12000, s(x)]; }],
        ['세션이 끊겨도 완료', v => [!!R(v, 'expired').finished, R(v, 'expired').deadEnd ? '갇힘' : `${R(v, 'expired').seconds}초`]],
        ['응답 하나가 9초 늦어도 5초 안에 회복', v => { const a = R(v, 'stall'), n = R(v, 'normal'); return [!!a.finished && a.seconds - n.seconds <= 5, a.finished ? `+${(a.seconds - n.seconds).toFixed(1)}초` : '못 끝냄']; }],
        ['응답 하나가 끝내 안 와도 완료', v => [!!R(v, 'hang').passed, R(v, 'hang').passed ? s(R(v, 'hang').seconds * 1000) : '영원히 멈춤']],
        ['모든 응답이 2초씩 늦어도 완료', v => [!!R(v, 'slowLine').passed, R(v, 'slowLine').passed ? s(R(v, 'slowLine').seconds * 1000) : '못 끝냄']],
        ...[['videoHang', '영상 요청에 답이 없어도 완료'], ['videoBroken', '받은 영상이 깨져도 완료'], ['slowNet', '느린 인터넷(1.5Mbps)에서도 완료']].map(([k, t]) => [t, v => [!!R(v, k).passed, R(v, k).passed ? s(R(v, k).seconds * 1000) : '못 끝냄']]),
        ['손 인식 준비가 길면 기다리라고 안내', v => { const x = R(v, 'slowModel').waitNotice; return [x !== null && x !== undefined && x <= 4000, s(x)]; }],
        ['문제 받기가 늦으면 5초 안에 안내', v => { const x = R(v, 'slowServer').waitNotice; return [x !== null && x !== undefined && x <= 5000, s(x)]; }],
        ['다른 사람 손이 있어도 완료', v => [!!R(v, 'second').passed, R(v, 'second').passed ? '완료' : '못 끝냄']],
        ['어느 손을 따라가는지 화면에 표시', v => [R(v, 'second').extra?.mark === true, R(v, 'second').extra?.mark ? '표시됨' : '표시 없음']],
        ['도중에 휴대폰을 돌려도 완료', v => { const r = R(v, 'rotate'), q = r.extra?.rotated?.view; return [!!r.finished && q && Math.min(q.target, q.camera, q.guidance) >= .98, r.finished ? `보이는 비율 ${Math.min(q.target, q.camera, q.guidance)}` : '못 끝냄']; }],
        ['키보드만으로 시작하고 결과에서 이어감', v => { const x = R(v, 'normal').extra; return [x?.tabbed && x?.focus === 'BUTTON', `${x?.focus === 'BUTTON' ? '가능' : '초점 잃음'}`]; }],
        ['손을 계속 놓치면 방법을 알려 줌', v => { const x = R(v, 'jump').jumpHelp; return [x >= 2500 && !!R(v, 'jump').finished, x == null ? '없음' : `${s(x)} / 필요 2.5초`]; }],
        ['결과 전송이 끊겨도 완료', v => [!!R(v, 'submitDrop').finished, R(v, 'submitDrop').finished ? '복구' : '갇힘']],
        ['손이 멀면 알려줘서 시작함', v => [!!R(v, 'far').finished, R(v, 'far').finished ? '시작함' : '안내 없이 대기']],
        ['반응이 많이 느려도 통과', v => [!!R(v, 'tremor').passed, `점수 ${R(v, 'tremor').score}`]],
        ['손등을 보이면 알려줌', v => [R(v, 'back').backNotice !== null && R(v, 'back').backNotice <= 1500, s(R(v, 'back').backNotice)]],
        ['엄지 방향이 영상과 내 화면에서 같음', v => { const a = L(v).filter(x => 'thumbSameSide' in x); return [a.length > 0 && a.every(x => x.thumbSameSide), a.every(x => x.thumbSameSide) ? '같음' : '반대']; }],
        ['스크롤 없이 영상·내 손·안내가 보임', v => { const a = L(v).filter(x => x.view && x.view.guidance !== null), bad = a.filter(x => Math.min(x.view.target, x.view.camera, x.view.guidance) < .98); return [a.length > 0 && !bad.length, bad.length ? bad.map(x => x.at).join(', ') : '5개 화면 모두']; }],
        ['글자 14px 이상', v => { const m = L(v).sort((a, b) => a.font - b.font)[0]; return [m?.font >= 14, `${m?.font}px`]; }],
        ['글자 대비 4.5 이상', v => { const m = L(v).sort((a, b) => a.contrast - b.contrast)[0]; return [m?.contrast >= 4.5, `${m?.contrast} (${m?.contrastText})`]; }],
        ['버튼 44px 이상', v => { const m = Math.min(...L(v).map(x => x.minButton)); return [m >= 44, `${Math.round(m)}px`]; }],
        ['수행 중 동시에 보이는 안내 2개 이하', v => { const m = Math.max(...L(v).filter(x => /hold|moving/.test(x.at)).map(x => x.live)); return [m <= 2, `${m}개`]; }],
        ['화면 오류와 가로 넘침 없음', v => { const e = Object.entries(rep.runs).filter(([k]) => k.startsWith(v + '/')).flatMap(([, r]) => r.errors || []), o = L(v).filter(x => x.overflowX); return [!e.length && !o.length, `오류 ${e.length}, 넘침 ${o.length}`]; }],
    ];
    let md = `# 자동 사용성 평가 결과\n\n합성 카메라와 가상 참가자로 측정했다. 실제 사람의 평가가 아니다. 문제 순서 seed ${rep.seed}, 읽기 속도 가정 ${rep.readingSpeed}자/초.\n\n| 항목 | ${variants.join(' | ')} |\n|---|${variants.map(() => '---').join('|')}|\n`;
    const pass = variants.map(() => 0);
    for (const [name, f] of rows) md += `| ${name} | ${variants.map((v, i) => { let r; try { r = f(v); } catch { r = [false, '측정 실패']; } if (r[0]) pass[i]++; return `${r[0] ? '✓' : '✗'} ${r[1]}`; }).join(' | ')} |\n`;
    md += `| **충족 항목** | ${pass.map(p => `**${p}/${rows.length}**`).join(' | ')} |\n`;
    md += `\n안내와 문제 영상 중심 사이 거리(px, 재생 중): ${variants.map(v => `${v} ${L(v).filter(x => /moving/.test(x.at)).map(x => x.gaze).join('/')}`).join(' · ')}\n`;
    md += `문제 영상 짧은 변(px): ${variants.map(v => `${v} ${L(v).filter(x => /moving/.test(x.at)).map(x => x.targetSize).join('/')}`).join(' · ')}\n`;
    md += `순서: desktop/laptop/phone/small/landscape (완료 순)\n`;
    fs.writeFileSync(path.join(out, 'report.md'), md); console.log(md);
};
if (require.main === module) module.exports(path.resolve(process.argv[2] || path.join(__dirname, 'results')));
