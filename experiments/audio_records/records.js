'use strict';
const byId = id => document.getElementById(id);
const OUTCOME = { passed: '통과', failed: '실패', stopped: '중단', error: '오류', logged: '기록만' };
const REASON = { hand_not_tracked: '손 안 보임', gap_not_tracked: '끊긴 동안 손 안 보임', did_not_follow: '소리와 다름', stopped_in_gap: '끊긴 동안 멈춤',
    gap_too_far: '끊긴 동안 다르게 움직임', hand_lost: '손이 벗어남', interrupted: '도중에 끝남', too_late: '연결 느림', too_many: '횟수 제한', not_confirmed: '확인 못 함' };
let key = '', records = [];

async function api(path = '', method = 'GET') {
    const response = await fetch('/api/audio/records' + path, { method, headers: { Authorization: 'Bearer ' + key } });
    if (!response.ok) throw new Error(response.status === 401 ? '열람 키가 맞지 않습니다.' : `불러오지 못했습니다 (${response.status}).`);
    return response.json();
}
function saveFile(name, data) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const nameOf = r => `${r.captcha}-${r.participant ? r.participant.replace(/[^\p{L}\p{N}-]/gu, '_') + '-' : ''}${r.createdAt.slice(0, 19).replace(/:/g, '-')}.json`;
const device = ua => (/iPhone|iPad|Android|Windows|Macintosh|CrOS|Linux/.exec(ua ?? '')?.[0] ?? '-').replace('Macintosh', 'Mac');
const attempt = act => async () => { try { await act(); } catch (error) { byId('message').textContent = error.message; } };
const button = (text, act) => { const b = Object.assign(document.createElement('button'), { type: 'button', textContent: text }); b.onclick = attempt(act); return b; };

function show() {
    byId('message').textContent = `기록 ${records.length}개`;
    byId('list').hidden = byId('all').hidden = !records.length;
    // Number the devices in the order they first appeared (the list is newest first).
    const people = [...new Set(records.map(r => r.participant).filter(Boolean).reverse())];
    const person = p => !p ? '-' : /^[0-9a-f]{8}$/.test(p) ? `${people.indexOf(p) + 1}번 (${p.slice(0, 4)})` : p;
    byId('list').querySelector('tbody').replaceChildren(...records.map(r => {
        const row = document.createElement('tr');
        // The browser wrote the result; only serverResults proves that it passed.
        const each = r.results.map((result, i) => !result?.passed ? REASON[result?.reason] ?? result?.reason ?? '-'
            : r.serverResults[i]?.passed ? '통과' : '통과 (서버 확인 안 됨)');
        const cells = [new Date(r.createdAt).toLocaleString('ko-KR'), person(r.participant),
            ({ finger: '손가락', space: '손 위치', mix: '혼합' }[r.captcha] ?? r.captcha) + (r.options?.gap === 'noise' ? ' (잡음)' : r.options?.dims === 3 ? ' (앞뒤)' : ''),
            OUTCOME[r.outcome] ?? r.outcome, r.attempts, each.join(', ') || r.message || '시작 전에 끝남',
            r.durationMs ? Math.round(r.durationMs / 1000) + '초' : '-', device(r.userAgent)];
        for (const value of cells) row.insertCell().textContent = value;
        row.insertCell().append(
            button('받기', async () => saveFile(nameOf(r), await api('/' + r.id))),
            button('삭제', async () => {
                if (!confirm('이 기록을 지울까요? 되돌릴 수 없습니다.')) return;
                await api('/' + r.id, 'DELETE');
                records = records.filter(other => other !== r);
                show();
            }));
        return row;
    }));
}
byId('login').onsubmit = event => {
    event.preventDefault();
    key = byId('key').value.trim();
    attempt(async () => { ({ records } = await api()); show(); })();
};
byId('all').onclick = attempt(async () => {
    const files = [];
    for (const r of records) {
        byId('message').textContent = `받는 중 ${files.length + 1}/${records.length}`;
        files.push(await api('/' + r.id));
    }
    saveFile(`handcaptcha-audio-전체-${new Date().toISOString().slice(0, 10)}.json`, files);
    show();
});
