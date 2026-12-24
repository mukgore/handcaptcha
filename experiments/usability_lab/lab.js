// Usability layer over the deployed client. It only wraps the page's own global
// functions: scoring, thresholds, stage reveal and the server API are untouched,
// and the server's answer stays yes/no (no joint-level hint is shown or derived).
//
// Open /lab/run.html?ui=<preset or comma list>
//   core   : always on. dead ends, truthful progress, mirrored preview, clear result
//   signal : stop / 3-2-1 / move states, colour + icon + word, warning before motion
//   focus  : one sentence in one place, touching the target video
//   replay : replays a missed segment by itself, offers a different motion
//   sense  : sound + vibration cues and larger type
//   fit    : tells the user to come closer / move back / re-centre (own hand box only)
//   track  : frames the hand being followed on the user's own preview
//   pace   : slower clip on request, and automatically when a segment is replayed
(() => {
'use strict';
const PRESETS = { core: '', a: 'signal', b: 'focus', c: 'replay', d: 'sense', f: 'fit', g: 'pace', h: 'track', e: 'signal,focus,replay,sense,fit,pace', e2: 'signal,focus,replay,sense,fit,pace,track' };
const ask = new URLSearchParams(location.search).get('ui') || 'e';
const flags = new Set((PRESETS[ask] ?? ask).split(',').filter(Boolean));
const on = f => flags.has(f);
const root = document.documentElement;
root.dataset.lab = ['core', ...flags].join(' ');
window.__lab = { flags: [...flags] };

const LEAD_FIRST_MS = 900, LEAD_MS = 600, SLOW = .6, HELP_MS = 8000, REPLAY_MS = 6000, MAX_REPLAYS = 2, MISSING_GRACE_MS = 250;
// First wait is short because replies do get lost; it doubles so a slow line still gets through.
const REPLY_LIMIT_MS = 1500, REPLY_LIMIT_MAX_MS = 6000, SLOW_NOTICE_MS = 1200, OFFLINE_MS = 9000;
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

document.querySelector('.header-badge').hidden = true;

// ---------- words ----------
const W = {
    first: ['영상과 같은 손 모양을 만드세요', '맞으면 영상이 움직여요.'],
    hold: ['마지막 손 모양에서 멈추세요', '맞으면 다음으로 넘어가요.'],
    change: ['새로운 손 모양에 맞추세요', '맞으면 영상이 움직여요.'],
    ready: ['곧 움직여요', ''],
    playing: ['지금 함께 움직이세요', ''],
    matched: ['좋아요, 그대로 계세요', ''],
    missing: ['손이 화면에서 벗어났어요', '손목부터 손끝까지 보여 주세요.'],
    loading: ['다음 동작을 준비하고 있어요', ''],
    complete: ['다 했어요. 결과를 확인하고 있어요', ''],
    help: ['손목 각도까지 영상과 맞춰 보세요', '손을 조금 뒤로 빼면 더 잘 보여요.'],
    slow: ['연결이 느려요. 손은 그대로 두세요', '손동작이 틀린 것은 아니에요.'],
    again: ['괜찮아요, 다시 보여 드릴게요', '곧 움직여요.'],
};
let shown = null, shownKey = '', waitKind = 'first', helpAt = 0, helped = false;
const speak = { ready: 'tick', playing: 'go', matched: 'ok', missing: 'lost', complete: 'done' };

function say(key) {
    if (shownKey === key) return;
    shownKey = key;
    const mode = { first: 'hold', change: 'hold', help: 'hold', again: 'ready' }[key] || key;
    shown = mode;
    const status = byId('motionStatus');
    trial.dataset.mode = mode;
    // The base colours only know these names.
    status.dataset.status = mode === 'hold' ? 'waiting' : mode === 'complete' ? 'matched' : mode;
    byId('motionTitle').textContent = W[key][0];
    byId('motionDetail').textContent = W[key][1];
    if (on('sense')) cue(speak[mode]);
}
const baseClear = clearFeedbackAttention;
setMotionStatus = state => {
    if (state === 'waiting') {
        if (['first', 'hold', 'change'].includes(shownKey) || shownKey === 'help') {
            if (!helped && helpAt && performance.now() > helpAt) { helped = true; say('help'); offer(true); }
            else if (!helped) say(waitKind);
            return;
        }
        if (!helpAt) helpAt = performance.now() + HELP_MS;
        say(helped ? 'help' : waitKind);
        return;
    }
    say(state);
};
clearFeedbackAttention = () => { baseClear(); shownKey = ''; };
let stageAt = 0;
function newStage(kind) { stageAt = performance.now(); waitKind = kind; helpAt = 0; helped = false; offer(false); }

// ---------- pieces of UI ----------
const changeButton = el('button', { type: 'button', className: 'btn btn-secondary', textContent: '다른 동작으로 바꾸기' });
const againButton = el('button', { type: 'button', className: 'btn btn-secondary', textContent: '이 구간 다시 보기' });
const helpRow = el('div', { className: 'lab-help', hidden: true }, againButton, changeButton);
feedbackCard.append(helpRow);
changeButton.onclick = () => freshChallenge('새 동작을 준비했어요. 손바닥을 다시 보여 주세요.');
againButton.onclick = () => redo();
function offer(show) {
    helpRow.hidden = !show;
    againButton.hidden = !on('replay') || !canRedo();
}
function freshChallenge(text) {
    clearFeedbackAttention();
    delete byId('motionStatus').dataset.status;
    rv.pause();
    resetAttempt();
    prepareChallenge(text);
}

// ---------- preview: always a mirror for the front/desktop camera ----------
// Display only. `displayMirrored` (which decides the submitted coordinates) is not changed.
const basePreparation = showPreparation;
showPreparation = text => {
    const facing = camStream?.getVideoTracks()[0]?.getSettings().facingMode;
    if (facing !== 'environment') cv.style.transform = 'scaleX(-1)';
    basePreparation(text);
    byId('trialTitle').textContent = '손바닥을 카메라에 보여 주세요';
};
const baseShowChallenge = showChallenge;
showChallenge = () => {
    baseShowChallenge();
    stageAt = performance.now();
    byId('trialTitle').textContent = '영상 속 손을 그대로 따라 해 주세요';
};

// ---------- preparation: readable, and short from the second time ----------
let practised = false;
const baseWait = waitForGuide;
waitForGuide = (ms, signal) => {
    if (ms === MASK_INSTRUCTION_MS) {
        prepareHint.textContent = '검은 원 밖의 손가락을 따라 하세요.';
        const wait = practised ? 700 : 2800;
        practised = true;
        return baseWait(wait, signal);
    }
    if (ms === PALM_EXAMPLE_MS) return baseWait(practised ? 200 : 300, signal);
    return baseWait(ms, signal);
};

// ---------- waiting for the hand model or the server: say so ----------
const basePrepare = prepareChallenge;
prepareChallenge = async hint => {
    const run = basePrepare(hint);
    const { signal } = operation;
    if (hands) return run;
    byId('trialTitle').textContent = '손 인식을 준비하고 있어요';
    prepareHint.textContent = '처음에는 조금 걸려요. 잠시만 기다려 주세요.';
    byId('trialStatus').textContent = '';
    const late = setTimeout(() => {
        if (!signal.aborted && !preparationReady) prepareHint.textContent = '평소보다 오래 걸리고 있어요. 조금만 더 기다려 주세요.';
    }, 6000);
    try { return await run; } finally { clearTimeout(late); }
};
const baseApi = api;
api = async (path, body) => {
    if (path !== '/api/challenge') return baseApi(path, body);
    const { signal } = operation;
    const late = setTimeout(() => {
        if (!signal.aborted && phase === 'starting') prepareHint.textContent = '문제를 받아오고 있어요. 잠시만 기다려 주세요.';
    }, 1500);
    try { return await baseApi(path, body); } finally { clearTimeout(late); }
};
// Load the hand model while the first screen is being read.
if (!navigator.connection?.saveData) addEventListener('load', () => setTimeout(() => Promise.resolve(initTracking()).catch(() => {}), 300));

// ---------- progress = poses really finished ----------
showTarget = index => {
    const kf = revealed[index];
    if (!kf) return;
    rv.style.transform = kf.mirror ? 'scaleX(-1)' : 'none';
    byId('kfLabel').textContent = `${totalKeyframes}개 중 ${index}개 완료`;
    updateProgress(index);
};

// ---------- movement: warn first ----------
const baseBegin = beginNextTransition;
beginNextTransition = async next => {
    const from = revealed[kfIdx], same = next && from.videoFile === next.videoFile;
    newStage(same ? 'hold' : 'change');
    replays = 0;
    if (on('pace')) setRate(slow ? SLOW : 1);
    return leadIn(next, same);
};
let led = false;
async function leadIn(next, same) {
    const { signal } = operation;
    phase = 'transition';
    if (same && on('signal')) {
        say('ready');
        const lead = led ? LEAD_MS : LEAD_FIRST_MS;
        led = true;
        trial.style.setProperty('--lead', lead + 'ms');
        // Rewind to the start frame during the warning instead of after it.
        await Promise.all([baseWait(lead, signal), seekKeyframe(revealed[kfIdx], signal).catch(() => {})]);
        if (signal.aborted) return;
    }
    return baseBegin(next);
}

// ---------- replay a missed segment ----------
let replays = 0;
const canRedo = () => phase === 'recording' && !videoPlaying && kfIdx > 0 && revealed[kfIdx - 1]?.videoFile === revealed[kfIdx]?.videoFile;
async function redo() {
    if (!canRedo() || pollInFlight) return;
    const { signal } = operation, to = revealed[kfIdx];
    phase = 'transition';
    replays++;
    if (on('pace')) setRate(SLOW);
    newStage('hold');
    say('again');
    // The clean take replaces the missed one: base recording restarts with the clip.
    try {
        await seekKeyframe(revealed[kfIdx - 1], signal);
        await baseWait(1400, signal);
    } catch { if (!signal.aborted) reportFailure('video_play_failed', VIDEO_PLAY_ERROR); return; }
    if (signal.aborted) return;
    kfIdx--;
    return baseBegin(to);
}
let stoppedAt = 0;
setInterval(() => {
    const stuck = canRedo() && ['hold', 'help'].includes(shown);
    if (!stuck) { stoppedAt = 0; return; }
    stoppedAt ||= performance.now();
    if (on('replay') && replays < MAX_REPLAYS && performance.now() - stoppedAt > REPLAY_MS) redo();
}, 200);

// ---------- a wrist or fingertip just outside the picture is still a hand ----------
// Recorded real attempts leave the frame by up to 16%, and the tracker estimates those joints.
// The selector drops a hand if any of its 21 joints is outside, so it is given clamped copies;
// the untouched joints are what gets checked and submitted.
const OUTSIDE_OK = .17;
const selectorUpdate = handSelector.update.bind(handSelector);
handSelector.update = (list, now) => {
    const real = list || [];
    const inside = real.map(h => h.every(p => p.x >= -OUTSIDE_OK && p.x <= 1 + OUTSIDE_OK && p.y >= -OUTSIDE_OK && p.y <= 1 + OUTSIDE_OK)
        ? h.map(p => ({ x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)), z: p.z })) : h);
    const r = selectorUpdate(inside, now);
    return r.hand ? { ...r, hand: { ...r.hand, points: real[r.hand.index] } } : r;
};
// One line of advice before the start. The base rewrites its own status line on every frame,
// so advice goes to the line above it, which changes only when the advice does.
let adviceBase = null;
function advise(message) {
    if (message) {
        if (adviceBase === null) adviceBase = prepareHint.textContent;
        if (prepareHint.textContent !== message) prepareHint.textContent = message;
    } else if (adviceBase !== null) {
        prepareHint.textContent = adviceBase;
        adviceBase = null;
    }
}
// The base says nothing while the palm is neither clearly front nor back, and a trembling hand
// near that limit flips the status many times a second.
const TILTED = '손바닥이 카메라를 똑바로 보게 해 주세요.', TILT_AFTER_MS = 1200;
let readySince = null, readyLast = 0;
// Losing the hand always means a new challenge (the selector must not accept a swapped hand).
// From the second loss on, say what to change and leave time to read it before starting again.
const LOST_AGAIN = '한 손만 보이게 하고 조금 뒤로 물러나 주세요.', LOST_READ_MS = 3000;
let losses = 0, readUntil = 0;
const baseRestartForHand = restartForHand;
restartForHand = () => {
    // Before the task starts nothing is lost, so it does not count.
    const performed = trial.dataset.stage === 'perform';
    if (performed) losses++;
    if (!performed || losses < 2) return baseRestartForHand();
    freshChallenge(LOST_AGAIN);
    readUntil = performance.now() + LOST_READ_MS;
};
const basePalm = observePalm;
observePalm = (selection, handedness, at) => {
    if (performance.now() < readUntil) return;
    basePalm(selection, handedness, at);
    const line = byId('trialStatus');
    if (phase !== 'preparing') { readySince = null; adviceBase = null; return; }
    if (selection.ready) { if (readySince === null || at - readyLast > 400) readySince = at; readyLast = at; }
    const back = line.textContent.startsWith('손등');
    if (back) readySince = null;
    const tilted = selection.ready && readySince !== null && at - readySince > TILT_AFTER_MS;
    if (tilted) { advise(TILTED); line.textContent && (line.textContent = ''); }
    else if (back && prepareHint.textContent === TILTED) advise('');
    // Report the check only once it has held for a moment, not on every lucky frame.
    if (line.textContent && palmHold && at - palmHold.first < 150) line.textContent = '';
};

// ---------- hand lost: say so at once, also while the clip is moving ----------
let missingSince = 0, warned = false;
const baseOnRes = onRes;
onRes = (result, at) => {
    baseOnRes(result, at);
    if (trial.dataset.stage !== 'perform' || !['matching', 'recording', 'transition'].includes(phase)) { missingSince = 0; warned = false; return; }
    const gone = handSelector.lastSeen !== null && at - handSelector.lastSeen > MISSING_GRACE_MS;
    if (gone && !warned) { warned = true; say('missing'); }
    if (!gone && warned) { warned = false; say(videoPlaying ? 'playing' : waitKind); }
};
const baseSet = setMotionStatus;
setMotionStatus = state => { if (state === 'missing' || (warned && state === 'waiting')) return; baseSet(state); };

// ---------- the server can stop answering: never leave the page waiting ----------
// A single late reply used to freeze the page even with a correct pose (seen in a real
// session), so each question has a time limit and is asked again.
let lastReply = 0, replyLimit = REPLY_LIMIT_MS;
pollMatch = async userLm => {
    const now = performance.now();
    if (pollInFlight || now - lastPollAt < MATCH_POLL_INTERVAL_MS) return;
    lastPollAt = now; pollInFlight = true;
    const { signal } = operation;
    try {
        const notice = setTimeout(() => { if (!signal.aborted && !warned) say('slow'); }, SLOW_NOTICE_MS);
        let status, body;
        try {
            const r = await fetch('/api/match', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId, kfIdx, lm: userLm }), signal: AbortSignal.timeout(replyLimit) });
            status = r.status; body = await r.json();
        } finally { clearTimeout(notice); }
        if (signal.aborted) return;
        lastReply = performance.now();
        replyLimit = Math.max(REPLY_LIMIT_MS, Math.min(REPLY_LIMIT_MAX_MS, 2 * (lastReply - now)));
        if (status === 429) {
            if (body.reason === 'attempt_cap') freshChallenge('이 동작은 인식이 어려웠어요. 새 동작으로 바꿨어요.');
            return;
        }
        if (status === 404 || status === 409) { freshChallenge('시간이 지나 새 동작을 준비했어요.'); return; }
        if (status >= 500) throw new Error('server');
        if (!body.matched) { setMotionStatus('waiting'); return; }
        setMotionStatus('matched');
        if (body.advanced) {
            if (phase === 'matching') beginNextTransition(body.next);
            else onTransitionMatched(kfIdx, body.next, body.done);
        }
    } catch (error) {
        if (error?.name === 'TimeoutError') replyLimit = Math.min(REPLY_LIMIT_MAX_MS, replyLimit * 2);
        if (!signal.aborted && performance.now() - Math.max(lastReply, stageAt) > OFFLINE_MS) {
            reportFailure('network', '인터넷 연결이 끊겼어요. 연결을 확인한 뒤 다시 시도해 주세요.');
        }
    } finally { pollInFlight = false; }
};
finishAndSubmit = async () => {
    updateProgress(totalKeyframes);
    byId('kfLabel').textContent = `${totalKeyframes}개 모두 완료`;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const { status, body } = await api('/api/submit', { sessionId, segments, vitalSamples });
            if (status === 200) { renderResult(body); return; }
            break;
        } catch { await new Promise(r => setTimeout(r, 700)); }
    }
    byId('resultTitle').textContent = '결과를 받지 못했어요';
    verdictText('fail', '연결 문제로 확인하지 못했어요. 손동작이 틀린 것은 아니에요.');
    showScr('screenResult');
    againFocus();
};

// ---------- result: answer first, numbers on request ----------
const card = document.querySelector('.result-card'), verdict = byId('verdict');
const details = el('details', { className: 'lab-details' }, el('summary', { textContent: '자세한 점수 보기' }));
details.append(...card.querySelectorAll('.score-row,.score-final'), byId('protectedActionMsg'), byId('downloadResult'));
byId('resultTitle').after(verdict);
const restart = card.querySelector('.btn-primary');
card.append(details);
function verdictText(kind, text) { verdict.className = 'verdict ' + kind; verdict.textContent = text; }
function againFocus() { restart.focus({ preventScroll: true }); }
const baseRender = renderResult;
renderResult = result => {
    if (!result.scores) result = { ...result, threshold: result.threshold ?? 0, scores: {}, detection: { detectedFrames: '-', totalFrames: '-' } };
    if (!result.passed && !result.logged && result.scores.captcha === undefined) result.scores.captcha = 0;
    baseRender(result);
    if (result.logged) return;
    byId('resultTitle').textContent = result.passed ? '확인됐어요' : '한 번 더 해 주세요';
    losses = 0;
    if (result.passed) { verdictText('pass', '손동작 확인을 마쳤어요.'); restart.textContent = '처음부터 다시 해보기'; }
    else {
        const rate = result.detection.detectedFrames / result.detection.totalFrames;
        verdictText('fail', rate < .85 ? '손이 화면에서 자주 벗어났어요. 손목부터 손끝까지 보이게 해 주세요.'
            : '영상이 움직이는 동안 같은 빠르기로 함께 움직여 주세요.');
        restart.textContent = '다시 해보기';
    }
    againFocus();
};
// Retrying keeps the camera permission and the loaded hand model.
restart.removeAttribute('onclick');
restart.onclick = () => { resetAttempt(); details.open = false; phase = 'intro'; showScr('screenIntro'); connectCamera(); };

// ---------- permission: where to look ----------
const baseFailure = reportFailure;
reportFailure = (reason, text, reconnect) => {
    if (reason === 'permission_denied') text = '카메라가 막혀 있어요. 주소창 왼쪽 아이콘에서 카메라를 허용한 뒤 다시 연결해 주세요.';
    baseFailure(reason, text, reconnect);
};

// ---------- signal ----------
if (on('signal')) {
    const badge = el('div', { className: 'lab-badge' }); badge.setAttribute('aria-hidden', 'true');
    document.querySelector('.ref-area').append(badge);
}
// ---------- focus ----------
if (on('focus')) {
    document.querySelector('.trial-content').prepend(feedbackCard);
    byId('trialTitle').classList.add('lab-title');
}
// ---------- pace ----------
let slow = false;
function setRate(rate) { rv.defaultPlaybackRate = rate; rv.playbackRate = rate; }
if (on('pace')) {
    const box = el('input', { type: 'checkbox', id: 'labSlow' });
    box.onchange = () => { slow = box.checked; };
    cameraButton.before(el('label', { className: 'lab-slow' }, box, '영상을 천천히 보기'));
}
// ---------- fit ----------
// Uses only the size and position of the user's own hand; never the target pose.
const FIT = {
    absent: '손이 아직 안 보여요. 손을 카메라 앞에 들어 주세요.', small: '손이 너무 멀어요. 카메라에 조금 더 가까이 오세요.',
    big: '손이 너무 가까워요. 조금 뒤로 빼 주세요.', edge: '손이 가장자리에 있어요. 화면 가운데로 옮겨 주세요.',
};
let fitState = '', fitSince = 0;
function fitOf(hands) {
    const boxes = (hands || []).map(h => { const x = h.map(p => p.x), y = h.map(p => p.y); return { x0: Math.min(...x), x1: Math.max(...x), y0: Math.min(...y), y1: Math.max(...y) }; });
    if (!boxes.length) return 'absent';
    const b = boxes.sort((p, q) => (q.x1 - q.x0) * (q.y1 - q.y0) - (p.x1 - p.x0) * (p.y1 - p.y0))[0];
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (h > .93 || w > .93) return 'big';
    if (Math.min(b.x0, 1 - b.x1, b.y0, 1 - b.y1) < -.1) return 'edge';
    return w * h < UsabilitySelection.DEFAULTS.minArea * 1.15 ? 'small' : '';
}
if (on('fit')) {
    const inner = onRes;
    onRes = (result, at) => {
        inner(result, at);
        if (phase !== 'preparing' || !preparationReady) return;
        const next = fitOf(result.multiHandLandmarks);
        if (next !== fitState) { fitState = next; fitSince = at; }
        // A short delay keeps the sentence from flickering between two states.
        if (next && at - fitSince > (next === 'absent' ? 2500 : 500)) { if (!byId('trialStatus').textContent && (prepareHint.textContent !== TILTED || at - readyLast > 400)) advise(FIT[next]); }
        else if (!next && Object.values(FIT).includes(prepareHint.textContent)) advise('');
    };
}
// ---------- track ----------
if (on('track')) {
    const area = document.querySelector('.camera-area'), mark = el('div', { className: 'lab-track' });
    mark.setAttribute('aria-hidden', 'true');
    area.append(mark);
    const inner = onRes;
    onRes = (result, at) => {
        inner(result, at);
        const hand = handSelector.previous, fresh = hand && (handSelector.state !== 'selected' || at - handSelector.lastSeen < 200);
        mark.classList.toggle('on', !!fresh && isSelectingHand());
        mark.classList.toggle('locked', handSelector.state === 'selected');
        if (!fresh || !cv.videoWidth) return;
        // The preview is letterboxed (object-fit: contain) and may be mirrored.
        const k = Math.min(area.clientWidth / cv.videoWidth, area.clientHeight / cv.videoHeight), w = cv.videoWidth * k, h = cv.videoHeight * k, b = hand.box, pad = 10;
        const x = cv.style.transform.includes('-1') ? 1 - b.x - b.width : b.x;
        Object.assign(mark.style, { left: (area.clientWidth - w) / 2 + x * w - pad + 'px', top: (area.clientHeight - h) / 2 + b.y * h - pad + 'px', width: b.width * w + pad * 2 + 'px', height: b.height * h + pad * 2 + 'px' });
    };
}
// ---------- sense ----------
let audio = null, muted = false;
const NOTES = { tick: [[440, 0, .07]], go: [[880, 0, .16]], ok: [[660, 0, .08]], lost: [[220, 0, .22]], done: [[660, 0, .1], [880, .11, .18]] };
function cue(name) {
    if (!name || !audio) return;
    if (name === 'go' || name === 'lost') navigator.vibrate?.(name === 'go' ? 60 : [40, 60, 40]);
    if (muted) return;
    for (const [hz, at, len] of NOTES[name]) {
        const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
        o.frequency.value = hz; g.gain.setValueAtTime(.12, t); g.gain.exponentialRampToValueAtTime(.001, t + len);
        o.connect(g).connect(audio.destination); o.start(t); o.stop(t + len);
    }
}
if (on('sense')) {
    const mute = el('button', { type: 'button', className: 'lab-mute', textContent: '소리 켜짐' });
    mute.setAttribute('aria-pressed', 'false');
    mute.onclick = () => { muted = !muted; mute.textContent = muted ? '소리 꺼짐' : '소리 켜짐'; mute.setAttribute('aria-pressed', String(muted)); };
    document.querySelector('.header').append(mute);
    cameraButton.addEventListener('click', () => { audio ??= new AudioContext(); audio.resume(); }, true);
}
})();
