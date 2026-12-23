'use strict';
// CAPTCHA 1: pitch and loudness <-> how far the fingers are open.
AudioCaptcha.start({
    mode: 'finger',
    needPalm: true,
    palmSize: [.085, .27],
    welcome: '소리를 듣고 손을 펴고 쥐는 방식이에요. 먼저 손을 카메라에 맞출게요. 손바닥을 펴서 얼굴 앞에 들어 주세요.',
    explain: '이제 소리에 맞춰 손을 천천히 펴고 쥐어 주세요. 중간에 소리가 두 번 끊겨요. ' +
        '끊겨도 멈추지 말고, 소리가 이어진다고 생각하며 같은 빠르기로 계속 움직여 주세요.',
    // Plays the two ends of the scale. This teaches the mapping and records how
    // far this person's own joints open and close.
    async calibrate({ say, playCue, holdStill, chime }) {
        const poses = {};
        let open = 0;
        const steps = [
            ['open', '가장 높고 큰 소리예요. 손을 쫙 펴 주세요.', h => h.bend > 145],
            ['fist', '가장 낮고 작은 소리예요. 주먹을 쥐어 주세요.', h => h.bend < open - 35],
        ];
        for (const [name, text, accept] of steps) {
            for (let tries = 0; !poses[name]; tries++) {
                if (tries === 4) throw new AudioCaptcha.Told('손 모양을 알아보지 못했어요. 밝은 곳에서 다시 시작해 주세요.');
                await say(text);
                await playCue(name);
                const held = await holdStill(accept);
                if (held) poses[name] = held.map(h => h.hand);
                if (held && name === 'open') open = HandFeatures.mean(held.map(h => h.bend));
            }
            chime();
        }
        return poses;
    },
});
