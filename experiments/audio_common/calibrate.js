'use strict';
// Calibration steps shared by the pages. Each returns raw hands per pose; the
// server works out the person's own range from them.
const RETRY = {
    open: '아직 손이 다 펴지지 않은 것 같아요. 손바닥을 카메라로 향하고, 손가락을 쫙 편 채 2초만 멈춰 주세요.',
    fist: '아직 주먹이 보이지 않아요. 손목은 그대로 두고, 손가락을 꽉 쥔 채 2초만 멈춰 주세요.',
};
const AudioCalibration = {
    // Plays the two ends of the scale. This teaches the mapping and records how
    // far this person's own joints open and close.
    async fingers({ say, playCue, holdStill, chime }, prefix = '') {
        const poses = {};
        let open = 0;
        const steps = [
            ['open', '가장 높고 큰 소리예요. 손을 쫙 펴 주세요.', h => h.bend > 135],
            ['fist', '가장 낮고 작은 소리예요. 주먹을 쥐어 주세요.', h => h.bend < open - 28],
        ];
        for (const [name, text, accept] of steps) {
            for (let tries = 0; !poses[name]; tries++) {
                if (tries === 4) throw new AudioCaptcha.Told('손 모양을 알아보지 못했어요. 밝은 곳에서 다시 시작해 주세요.');
                // Playing the same words again does not tell anyone what to change.
                await say(tries ? RETRY[name] : text);
                await playCue(prefix + name);
                const held = await holdStill(accept);
                if (held) poses[name] = held.map(h => h.hand);
                if (held && name === 'open') open = HandFeatures.mean(held.map(h => h.bend));
            }
            chime();
        }
        return poses;
    },

    // Records the reach to each side, and checks the earphones: the direction is
    // never said out loud, so answering with the wrong hand movement means they
    // are swapped or not worn.
    async sides({ say, playCue, holdStill, chime, center }, prefix = '') {
        const poses = {}, order = Math.random() < .5 ? ['left', 'right'] : ['right', 'left'];
        const offset = h => h.position[0] - center[0];
        await say('소리가 나는 쪽으로 손을 옮기고 잠시 멈춰 주세요.');
        for (let round = 0, misses = 0; round < 2;) {
            const name = order[round], sign = name === 'right' ? 1 : -1;
            await playCue(prefix + name);
            const held = await holdStill(h => Math.abs(offset(h)) > .1);
            if (held && offset(held[0]) * sign > 0) {
                poses[name] = held.map(h => h.hand);
                chime();
                if (++round === 1) await say('좋아요. 다음 소리예요.');
                continue;
            }
            if (++misses === 3) throw new AudioCaptcha.Told('소리의 방향과 손이 계속 달라요. 이어폰 왼쪽과 오른쪽이 바뀌지 않았는지 확인한 뒤 다시 시작해 주세요.');
            await say(held ? '소리와 반대쪽이에요. 다시 들려드릴게요.' : '소리가 들리는 쪽으로 손을 조금 더 옮겨 주세요.');
        }
        return poses;
    },
};
