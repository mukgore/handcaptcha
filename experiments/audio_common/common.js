/* Shared by the audio CAPTCHA pages: speech, camera, spoken hand-placement
   guidance and the listen-and-move trial. Each page supplies its own
   calibration and wording through AudioCaptcha.start(). */
const AudioCaptcha = (() => {
'use strict';
const F = window.HandFeatures;
const HANDS_BASE = 'https://unpkg.com/@mediapipe/hands@0.4.1675469240/';
const MAX_ATTEMPTS = 3;
const LOST_MS = 1300;
const byId = id => document.getElementById(id);
const since = () => Math.round(performance.now() - record.began);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class Stopped extends Error {}
class Told extends Error {}      // message is ready to be spoken to the user
class HandLost extends Error {}

let ctx, stream, tracker, page;
let run = 0;                     // bumped to cancel everything in flight
let latest = null;               // newest tracked hand, or null
let lastSeen = null;             // newest hand that was not null
let onFrame = null;
let record = null;               // everything for the result file
let build = null;                // version of the server, noted in the result file
let keepsRecords = false;        // the server stores result files, and the page says so
const alive = id => { if (id !== run) throw new Stopped(); };

// ----- speech -----
// Speaks by itself, so it works without a screen reader. If the browser has no
// working voice, the same text goes to a live region for the screen reader.
let canSpeak = 'speechSynthesis' in window, speaking = 0;
async function say(text) {
    const id = run;
    byId('status').textContent = text;
    if (record && !record.endedAt) record.guidance.push({ ms: since(), text });
    speaking++;
    try {
        if (!canSpeak || !await utter(text)) {
            alive(id);
            canSpeak = false;
            byId('live').textContent = text;
            await sleep(600 + text.length * 130);
        }
    } finally { speaking--; }
    alive(id);
}
function utter(text) {
    return new Promise(resolve => {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'ko-KR';
        const voice = speechSynthesis.getVoices().find(v => v.lang.replace('_', '-').startsWith('ko'));
        if (voice) u.voice = voice;
        let started = false;
        const noStart = setTimeout(() => { if (!started) { speechSynthesis.cancel(); resolve(false); } }, 2500);
        const noEnd = setTimeout(() => resolve(true), 4000 + text.length * 300);
        const end = ok => { clearTimeout(noStart); clearTimeout(noEnd); resolve(ok); };
        u.onstart = () => { started = true; };
        u.onend = () => end(true);
        // Being cut short by our own cancel() does not mean the voice is broken.
        u.onerror = e => end(started || ['canceled', 'interrupted'].includes(e.error));
        speechSynthesis.cancel();
        speechSynthesis.speak(u);
        AudioCaptcha._utterance = u; // Chrome drops events of collected utterances
    });
}

// ----- sound -----
function beep(freqs) {
    freqs.forEach((f, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + i * .13;
        o.frequency.value = f;
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.2, t + .02); g.gain.linearRampToValueAtTime(0, t + .12);
        o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + .13);
    });
}
const chime = () => beep([660, 990]);
const cues = new Map();
async function playCue(name) {
    if (!cues.has(name)) {
        const response = await fetch(`/api/audio/cue/${name}.wav`);
        if (!response.ok) throw new Error('cue ' + response.status);
        cues.set(name, await ctx.decodeAudioData(await response.arrayBuffer()));
    }
    play(cues.get(name), ctx.currentTime, page.cueGain);
}
let sources = new Set();
function play(buffer, when, volume = 1) {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    source.connect(gain).connect(ctx.destination);
    // If the network was slow, join in at the right place instead of shifting time.
    const late = Math.max(0, ctx.currentTime + .01 - when);
    if (late < buffer.duration) {
        source.start(Math.max(when, 0), late);
        sources.add(source);
        source.onended = () => sources.delete(source);
    }
}
function silence() { sources.forEach(s => { try { s.stop(); } catch {} }); sources.clear(); }

// ----- links opened inside a chat app -----
// The browser inside KakaoTalk on Android may refuse the camera even after it
// was allowed (devtalk.kakao.com 150964), so offer to leave before starting.
const inApp = /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|\bLine\//i.test(navigator.userAgent);
const OTHER_BROWSER = '이 링크를 크롬이나 사파리에서 열어 주세요.';
function offerOtherBrowser() {
    if (!inApp) return;
    const box = document.createElement('div'), text = document.createElement('p');
    box.className = 'inapp';
    text.textContent = '지금은 앱 안에서 열려 있어 카메라가 켜지지 않을 수 있습니다. 메뉴에서 "다른 브라우저로 열기"를 눌러 크롬이나 사파리에서 열어 주세요.';
    box.append(text);
    const to = /KAKAOTALK/i.test(navigator.userAgent) ? 'kakaotalk://web/openExternal?url=' + encodeURIComponent(location.href)
        : /Android/.test(navigator.userAgent) ? `intent://${location.href.replace(/^https?:\/\//, '')}#Intent;scheme=https;end` : null;
    if (to) box.append(Object.assign(document.createElement('a'), { href: to, textContent: '다른 브라우저로 열기' }));
    byId('setup').prepend(box);
}

// ----- keeping the screen on -----
// Nobody touches the screen during the guidance, and a phone that locks itself
// also turns the camera off.
let wakeLock = null;
async function keepAwake(on) {
    try {
        if (on) wakeLock = await navigator.wakeLock?.request('screen');
        else { await wakeLock?.release(); wakeLock = null; }
    } catch {} // low battery mode may refuse
}

// ----- camera and hand tracking -----
async function openCamera() {
    const video = byId('camera');
    if (!navigator.mediaDevices?.getUserMedia) throw new Told('이 브라우저에서는 카메라를 쓸 수 없어요. ' + OTHER_BROWSER);
    // In some in-app browsers the request never comes back.
    const waiting = setTimeout(() => say('아직 카메라가 켜지지 않았어요. 허용을 묻는 창이 있으면 허용을 눌러 주세요. ' +
        (inApp ? OTHER_BROWSER : '')).catch(() => {}), 10_000);
    try {
        stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } });
    } catch (error) {
        throw new Told(error.name === 'NotAllowedError'
            ? '카메라가 허용되지 않았어요. ' + (inApp ? OTHER_BROWSER : '브라우저 설정에서 카메라를 허용한 뒤 다시 시작해 주세요.')
            : error.name === 'NotReadableError' ? '다른 앱이 카메라를 쓰고 있어요. 그 앱을 닫은 뒤 다시 시작해 주세요.'
            : '카메라를 찾을 수 없어요. 카메라 연결을 확인한 뒤 다시 시작해 주세요.');
    } finally { clearTimeout(waiting); }
    video.srcObject = stream;
    await video.play();
    video.classList.toggle('mirrored', userFacing());
}
const userFacing = () => stream?.getVideoTracks()[0]?.getSettings().facingMode !== 'environment';

async function loadTracker() {
    if (tracker) return;
    try {
        if (!window.Hands) await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = HANDS_BASE + 'hands.js';
            script.crossOrigin = 'anonymous';
            script.onload = resolve; script.onerror = reject;
            document.head.append(script);
        });
        const t = new Hands({ locateFile: file => HANDS_BASE + file });
        t.setOptions({ maxNumHands: 1, modelComplexity: 1, minDetectionConfidence: .4, minTrackingConfidence: .4 });
        t.onResults(onResults);
        await t.initialize();
        tracker = t;
    } catch (error) {
        console.error(error);
        throw new Told('손 인식 프로그램을 불러오지 못했어요. 인터넷 연결을 확인한 뒤 다시 시작해 주세요.');
    }
}

let capturedAt = null;
const round = v => Math.round(v * 1e4) / 1e4;
function onResults(result) {
    if (!capturedAt) return;
    const image = result.multiHandLandmarks?.[0], world = result.multiHandWorldLandmarks?.[0];
    const video = byId('camera');
    latest = null;
    if (image && world) {
        const points = F.toUserFrame(image, video.videoHeight / video.videoWidth, userFacing()).map(p => p.map(round));
        const angles = world.map(p => [p.x, p.y, p.z].map(round));
        latest = { at: capturedAt.wall, points, position: F.handPosition(points),
            bend: F.mean(F.jointAngles(angles)), side: palmSide(image, result.multiHandedness?.[0]),
            hand: page.mode === 'finger' ? angles : page.mode === 'space' ? points
                : points.map((p, i) => [...p, ...angles[i]]),
            raw: { image: image.map(p => [p.x, p.y, p.z].map(round)), world: angles,
                handedness: result.multiHandedness?.[0] && { label: result.multiHandedness[0].label, score: round(result.multiHandedness[0].score) } } };
        lastSeen = latest;
    }
    onFrame?.(latest, capturedAt);
}
async function track(id) {
    const video = byId('camera');
    let shown = -1;
    while (id === run) {
        // Screens refresh faster than cameras: skip pictures already processed.
        if (video.readyState >= 2 && video.currentTime !== shown) {
            shown = video.currentTime;
            capturedAt = { wall: performance.now(), audio: ctx.currentTime };
            try { await tracker.send({ image: video }); }
            catch (error) { console.error(error); tracker = null; fatal?.(new Told('손 인식이 멈췄어요. 다시 시작해 주세요.')); return; }
        }
        await new Promise(requestAnimationFrame);
    }
}
let fatal = null;

// Same rule as handOrientation() in the video version.
function palmSide(lm, handedness) {
    const right = { Left: true, Right: false }[handedness?.label];
    if (right === undefined || !(handedness.score > .7)) return null;
    const aspect = byId('camera').videoHeight / byId('camera').videoWidth;
    const v = i => [lm[i].x - lm[0].x, (lm[i].y - lm[0].y) * aspect, lm[i].z - lm[0].z];
    const [ax, ay, az] = v(5), [bx, by, bz] = v(17);
    const n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    const facing = (right ? -n[2] : n[2]) / Math.hypot(...n);
    return facing >= .65 ? 'palm' : facing <= -.65 ? 'back' : null;
}

function tooDark() {
    const canvas = tooDark.canvas ??= Object.assign(document.createElement('canvas'), { width: 16, height: 12 });
    const c = canvas.getContext('2d', { willReadFrequently: true });
    c.drawImage(byId('camera'), 0, 0, 16, 12);
    const d = c.getImageData(0, 0, 16, 12).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += .3 * d[i] + .59 * d[i + 1] + .11 * d[i + 2];
    return sum / (d.length / 4) < 28;
}

// ----- spoken hand placement -----
// One instruction at a time, most important first. Directions are the user's
// own left and right. Returns null when the hand is well placed.
function placementHint() {
    const aspect = byId('camera').videoHeight / byId('camera').videoWidth;
    if (!latest) {
        if (tooDark()) return '화면이 너무 어두워요. 불을 켜거나, 카메라를 가린 것이 없는지 확인해 주세요.';
        if (lastSeen && performance.now() - lastSeen.at < 8000) {
            const [x, y] = lastSeen.position;
            if (x < .22) return '손이 왼쪽으로 벗어났어요. 오른쪽으로 옮겨 주세요.';
            if (x > .78) return '손이 오른쪽으로 벗어났어요. 왼쪽으로 옮겨 주세요.';
            if (y < .22 * aspect) return '손이 아래로 벗어났어요. 위로 올려 주세요.';
            if (y > .78 * aspect) return '손이 위로 벗어났어요. 아래로 내려 주세요.';
        }
        return '손이 보이지 않아요. 카메라에서 팔뚝 하나만큼 떨어져, 얼굴 앞에 손을 펴서 들어 주세요.';
    }
    const [x, y, near] = latest.position, size = Math.exp(near), [min, max] = page.palmSize;
    if (size > max) return '손이 너무 가까워요. 카메라에서 조금 멀리 떼 주세요.';
    if (size < min) return '손이 너무 멀어요. 카메라 쪽으로 조금 다가와 주세요.';
    if (x < .36) return '손을 오른쪽으로 조금 옮겨 주세요.';
    if (x > .64) return '손을 왼쪽으로 조금 옮겨 주세요.';
    if (y < .3 * aspect) return '손을 위로 조금 올려 주세요.';
    if (y > .66 * aspect) return '손을 아래로 조금 내려 주세요.';
    if (page.needPalm && latest.side === 'back') return '손등이 보여요. 손바닥이 카메라를 향하게 돌려 주세요.';
    return null;
}
async function placeHand() {
    const id = run;
    let good = 0, hint = null, since = 0, spoken = null, spokenAt = 0;
    for (;;) {
        await sleep(60); alive(id);
        const now = performance.now(), next = placementHint();
        if (next !== hint) { hint = next; since = now; }
        if (!hint) {
            good ||= now;
            if (now - good > 700) { window.speechSynthesis?.cancel(); chime(); await sleep(350); alive(id); return; }
            continue;
        }
        good = 0;
        // Wait for the reading to settle, then speak; repeat if nothing changes.
        if (!speaking && now - since > 450 && (hint !== spoken || now - spokenAt > 3500)) {
            spoken = hint;
            say(hint).catch(() => {}).finally(() => { spokenAt = performance.now(); });
        }
    }
}

// Waits until accept(hand) has held while the hand is still, and returns the
// raw hands from that moment. Null on timeout.
async function holdStill(accept, timeout = 7000) {
    const id = run, began = performance.now();
    let recent = [];
    try {
        return await new Promise((resolve, reject) => {
            const timer = setInterval(() => {
                if (id !== run) reject(new Stopped());
                else if (performance.now() - began > timeout) resolve(null);
            }, 50);
            onFrame = h => {
                if (!h || !accept(h)) { recent = []; return; }
                recent.push(h);
                recent = recent.filter(r => h.at - r.at < 700);
                const spread = f => { const v = recent.map(f); return Math.max(...v) - Math.min(...v); };
                if (recent.length >= 4 && h.at - recent[0].at > 450 && spread(r => r.bend) < 14 &&
                    spread(r => r.position[0]) < .04 && spread(r => r.position[1]) < .04) resolve(recent);
            };
            holdStill.clear = () => clearInterval(timer);
        });
    } finally { onFrame = null; holdStill.clear?.(); }
}

// ----- the trial -----
async function post(action, body) {
    const response = await fetch(`/api/audio/${page.mode}/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: response.ok, body: await response.json() };
}
const bytes = base64 => Uint8Array.from(atob(base64), c => c.charCodeAt(0));
const decode = base64 => ctx.decodeAudioData(bytes(base64).buffer);
async function unlock(data, key) {
    const k = await crypto.subtle.importKey('raw', bytes(key), 'AES-GCM', false, ['decrypt']);
    return ctx.decodeAudioData(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, k, data));
}

async function trial(calibration) {
    const id = run;
    const entry = { attempt: record.attempts.length + 1, startedMs: since(), calibration,
        result: { passed: false, reason: 'interrupted' }, parts: [], frames: [] };
    record.attempts.push(entry);
    const { ok, body } = await post('challenge', { calibration, source: 'human', ...page.options?.() });
    alive(id);
    if (!ok) return entry.result = { passed: false, reason: body.error };
    entry.sessionId = body.sessionId;
    let { part } = body, frames = [], buffer = await decode(part.audio);
    alive(id);
    const zero = ctx.currentTime + .15;
    let missingSince = null, lost = false;
    onFrame = (h, at) => {
        const t = at.audio - zero;
        if (t <= 0) return;
        frames.push({ t: round(t), hand: h?.hand ?? null });
        entry.frames.push({ t: round(t), detected: Boolean(h), ...h?.raw });
        if (h) missingSince = null;
        else { missingSince ??= at.wall; if (at.wall - missingSince > LOST_MS) lost = true; }
    };
    try {
        for (;;) {
            // Above zero, the start of this sound was lost to a slow network.
            const lateMs = Math.max(0, Math.round((ctx.currentTime - zero - part.startAt) * 1000));
            play(buffer, zero + part.startAt);
            // The next sound comes locked while this one plays, and the frames go
            // out as they come. So little is left to send when it is needed.
            let locked = null, count = 0, uploads = Promise.resolve(), uploading = false, sentUntil = performance.now();
            const { index } = part;
            if (!part.last) post('sound', { sessionId: body.sessionId, index: index + 1 })
                .then(r => { if (r.ok) locked = bytes(r.body.data); }).catch(() => {});
            while (ctx.currentTime - zero < part.commitAt) {
                if (!uploading && frames.length && performance.now() - sentUntil > 1000 && part.commitAt - (ctx.currentTime - zero) > .7) {
                    const chunk = frames;
                    frames = []; uploading = true; sentUntil = performance.now();
                    uploads = post('frames', { sessionId: body.sessionId, index, frames: chunk }).then(r => r.ok, () => false)
                        .then(ok => { if (ok) count += chunk.length; else frames = [...chunk, ...frames]; uploading = false; });
                }
                await sleep(15); alive(id);
                if (lost) { entry.result.reason = 'hand_lost'; throw new HandLost(); }
            }
            const sentAt = performance.now();
            await uploads;
            // Later frames belong to the next part.
            const sent = frames.filter(f => f.t <= part.commitAt), ready = locked;
            frames = frames.filter(f => f.t > part.commitAt);
            const reply = await post('next', { sessionId: body.sessionId, index, frames: sent, needAudio: !ready });
            alive(id);
            entry.parts.push({ index: part.index, soundStartSec: round(part.startAt), commitSec: round(part.commitAt),
                framesSent: count + sent.length, preloaded: Boolean(ready), lateMs, replyMs: Math.round(performance.now() - sentAt) });
            if (!reply.ok) return entry.result = { passed: false, reason: reply.body.error };
            if (reply.body.done) {
                // The token is a credential, so it stays out of the file.
                const { report, token, done, ...result } = reply.body;
                entry.result = result;
                if (report) {
                    const { frames: scored, ...rest } = report, byTime = new Map(scored.map(f => [f.t, f]));
                    entry.scoring = rest;
                    entry.frames = entry.frames.map(f => ({ ...f, evaluation: byTime.get(f.t) ?? null }));
                }
                return reply.body;
            }
            part = reply.body.part;
            buffer = await (part.key ? unlock(ready, part.key) : decode(part.audio));
            alive(id);
        }
    } finally { onFrame = null; silence(); }
}

const WHY = {
    hand_not_tracked: '손이 잘 보이지 않았어요.',
    gap_not_tracked: '소리가 끊긴 동안 손이 잘 보이지 않았어요.',
    did_not_follow: '손의 움직임이 소리와 달랐어요.',
    stopped_in_gap: '소리가 끊긴 동안 손이 멈췄어요. 소리가 끊겨도 같은 빠르기로 계속 움직여 주세요.',
    gap_too_far: '소리가 끊긴 동안의 움직임이 예상과 달랐어요.',
    too_many: '이 인터넷 주소에서 너무 여러 번 시도했어요. 10분쯤 뒤에 다시 해 주세요.',
    too_late: '인터넷 연결이 느려서 시간이 지났어요.',
};

async function session() {
    const id = run;
    ctx ??= new AudioContext();
    ctx.resume();
    // The first utterance must come straight from the click, or iOS stays silent.
    await say((record.keep ? '동의하신 대로 손의 움직임과 결과를 저장할게요. 영상은 저장하지 않아요. ' : '') +
        '카메라를 켤게요. 허용할지 물으면 허용을 눌러 주세요.');
    record.told = true;
    if (record.keep) record.participant ??= deviceCode();
    await openCamera(); alive(id);
    const { width, height, frameRate, facingMode } = stream.getVideoTracks()[0].getSettings();
    record.device.camera = { width, height, frameRate, facingMode, userFacing: userFacing() };
    const loading = loadTracker();
    loading.catch(() => {});
    await say(page.welcome);
    await loading; alive(id);
    const failed = new Promise((_, reject) => { fatal = reject; });
    track(id);
    await Promise.race([failed, attempts(id)]);
}

async function attempts(id) {
    let calibration = null, explained = false;
    for (let attempt = 1, lost = 0; attempt <= MAX_ATTEMPTS;) {
        await placeHand();
        if (!calibration) {
            calibration = await page.calibrate({ say, playCue, holdStill, chime, center: lastSeen.position });
            alive(id);
            await placeHand();
        }
        if (!explained) await say(page.explain);
        explained = true;
        await say('시작할게요.');
        let result;
        try { result = await trial(calibration); }
        catch (error) {
            if (!(error instanceof HandLost)) throw error;
            save(record);
            if (++lost > 3) throw new Told('손이 자꾸 화면에서 벗어나요. 카메라 위치를 바꾼 뒤 다시 시작해 주세요.');
            await say('손이 화면에서 벗어났어요. 위치를 다시 맞출게요.');
            continue;
        }
        alive(id);
        record.outcome = result.logged ? 'logged' : result.passed ? 'passed' : 'failed';
        save(record);
        window.dispatchEvent(new CustomEvent('audiocaptcha:result', { detail: result }));
        if (result.logged) { chime(); return say('기록했어요. 참여해 주셔서 고맙습니다.'); }
        if (result.passed) { chime(); return say('확인됐어요. 인증을 마쳤습니다.'); }
        if (/^calibration/.test(result.reason)) calibration = null;
        const why = (page.why ?? (text => text))(WHY[result.reason] || '이번에는 확인하지 못했어요.');
        if (result.reason === 'too_many') throw new Told(why);
        if (attempt++ < MAX_ATTEMPTS) await say(why + ' 새로운 소리로 다시 해 볼게요.');
        else throw new Told(why + ' 다시 하려면 시작 버튼을 눌러 주세요.');
    }
}

function newRecord() {
    return { format: 'handcaptcha-audio', version: 1, build, id: newId(), keep: keepsRecords && byId('consent').checked, told: false,
        consent: { version: CONSENT, at: new Date().toISOString() },
        participant: new URLSearchParams(location.search).get('p')?.slice(0, 20) || null, captcha: page.mode, options: page.options?.() ?? {},
        startedAt: new Date().toISOString(), endedAt: null, outcome: 'stopped', began: performance.now(),
        device: { userAgent: navigator.userAgent, screen: [screen.width, screen.height] }, guidance: [], attempts: [] };
}
function closeRecord() {
    if (!record || record.endedAt) return;
    record.endedAt = new Date().toISOString();
    record.durationMs = since();
    // Sound delay as the browser reports it; Bluetooth often adds more.
    record.device.audio = { sampleRate: ctx?.sampleRate, baseLatencySec: ctx?.baseLatency, outputLatencySec: ctx?.outputLatency };
    if (canSave(record)) save(record);
    else byId('download').hidden = !record.attempts.length;
}

// ----- keeping the result file -----
// Only with the box ticked. People can also try it without being recorded, and
// nothing is stored for someone who stops while being told about it.
const CONSENT = '1'; // change this when the text changes
const CONSENT_TEXT = [
    '이 페이지는 소리로 푸는 손동작 CAPTCHA를 연구하기 위해 만들었습니다. 2~5분쯤 걸립니다.',
    '동의하면 손의 관절 좌표, 결과, 안내를 들은 시각, 브라우저와 화면 정보, 임의 번호를 저장합니다. 카메라 영상, 이름, 연락처는 저장하지 않습니다.',
    '중간에 멈춰도 그때까지의 기록이 남습니다. 참여하지 않거나 그만두어도 불이익이 없고, 끝난 뒤 나오는 번호를 연구자에게 알려 주면 기록을 지웁니다.',
    '팔이나 손이 아프면 바로 멈춰 주세요.'];
function askConsent() {
    byId('notice').textContent = '카메라 영상은 저장하거나 전송하지 않습니다. 아래에 동의하지 않아도 해 볼 수 있고, 그때는 기록을 저장하지 않습니다.';
    const box = document.createElement('section'), title = document.createElement('h2'), label = document.createElement('label');
    box.className = 'consent';
    title.textContent = '연구 참여 안내';
    const list = document.createElement('ul');
    list.append(...CONSENT_TEXT.map(text => Object.assign(document.createElement('li'), { textContent: text })));
    label.append(Object.assign(document.createElement('input'), { type: 'checkbox', id: 'consent' }),
        '만 18세 이상이거나 보호자의 동의를 받았으며, 위 내용을 읽고 기록을 연구에 쓰는 데 동의합니다. (선택)');
    box.append(title, list, label);
    byId('begin').before(box);
}
const canSave = r => r.keep && r.told;
// crypto.randomUUID is missing in older Safari.
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b, i) =>
    ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0')).join('');
// A random number kept in this browser, so that one link works for everybody and
// repeated tries by one device can still be told apart.
function deviceCode() {
    try {
        let code = localStorage.getItem('audioCaptchaDevice');
        if (!code) localStorage.setItem('audioCaptchaDevice', code = newId().slice(0, 8));
        return code;
    } catch { return null; } // storage is blocked
}
const fileOf = ({ began, keep, told, consent, ...data }) => keep ? { ...data, consent } : data;
let saving = Promise.resolve();
// Called after every attempt and at the end, so a closed tab loses little.
function save(r) {
    if (!canSave(r)) return;
    const json = JSON.stringify(fileOf(r)), final = Boolean(r.endedAt);
    saving = saving.then(async () => {
        const plain = new Blob([json]);
        const body = window.CompressionStream
            ? await new Response(plain.stream().pipeThrough(new CompressionStream('gzip'))).blob() : plain;
        for (let tries = 0; tries < (final ? 4 : 1); tries++) {
            if (tries) await sleep(1500 * tries);
            try {
                const response = await fetch('/api/audio/record', { method: 'POST', body });
                if (response.ok) { if (final && r === record) byId('saved').textContent = `기록이 저장됐습니다. 번호는 ${r.participant ?? r.id.slice(0, 8)}입니다. 기록을 지우고 싶으면 이 번호를 연구자에게 알려 주세요.`; return; }
                if (response.status < 500) break;
            } catch {}
        }
        if (!final || r !== record) return;
        byId('saved').textContent = '결과를 저장하지 못했습니다. 아래 버튼으로 파일을 받아 보내 주세요.';
        byId('download').hidden = !r.attempts.length;
    }).catch(console.error);
}
// A closing page may only send a little: everything except the attempts, which
// were stored as they finished.
function saveClosing() {
    if (!record || record.endedAt || !canSave(record)) return;
    const { attempts, ...rest } = fileOf(record);
    navigator.sendBeacon?.('/api/audio/record', JSON.stringify({ ...rest, durationMs: since(), leftPage: true,
        attemptSummary: attempts.map(a => ({ attempt: a.attempt, startedMs: a.startedMs, result: { passed: a.result.passed, reason: a.result.reason } })) }));
}
function download() {
    const data = fileOf(record);
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const link = Object.assign(document.createElement('a'), { href: url,
        download: `handcaptcha-audio-${data.captcha}-${data.startedAt.replace(/[:.]/g, '-')}.json` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function finish() {
    closeRecord();
    run++;
    keepAwake(false);
    onFrame = null; fatal = null; latest = lastSeen = null;
    silence();
    stream?.getTracks().forEach(t => t.stop());
    stream = null;
    byId('camera').hidden = true;
    byId('stop').hidden = true;
    byId('setup').hidden = false;
    byId('begin').focus();
}

function start(definition) {
    page = definition;
    offerOtherBrowser();
    fetch('/api/audio/config').then(r => r.json()).then(({ records, build: b }) => {
        build = b;
        if (!records) return;
        askConsent();
        keepsRecords = true;
    }).catch(() => {});
    byId('begin').addEventListener('click', async () => {
        const id = ++run;
        record = newRecord();
        byId('download').hidden = true;
        byId('saved').textContent = '';
        byId('setup').hidden = true;
        byId('camera').hidden = false;
        byId('stop').hidden = false;
        byId('stop').focus();
        keepAwake(true);
        try { await session(); if (id === run) finish(); }
        catch (error) {
            if (id !== run) return; // stopped by the user
            if (!(error instanceof Told)) console.error(error);
            if (!(error instanceof Told)) record.outcome = 'error';
            record.message = error.message;
            finish();
            await say(error instanceof Told ? error.message : '문제가 생겨 멈췄어요. 다시 시작해 주세요.').catch(() => {});
        }
    });
    byId('download').addEventListener('click', download);
    const stop = () => {
        if (byId('stop').hidden) return;
        finish();
        if ('speechSynthesis' in window) speechSynthesis.cancel();
        say('멈췄어요.').catch(() => {});
    };
    byId('stop').addEventListener('click', stop);
    document.addEventListener('keydown', event => { if (event.key === 'Escape') stop(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) saveClosing(); else if (!byId('stop').hidden) keepAwake(true); });
    window.addEventListener('pagehide', () => { saveClosing(); if (!byId('stop').hidden) finish(); window.speechSynthesis?.cancel(); });
}

return { start, Told };
})();
