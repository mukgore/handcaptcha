'use strict';
// CAPTCHA 3 (earphones): both at once. Direction of the sound <-> hand moving
// left and right; pitch and loudness <-> how far the fingers are open.
AudioCaptcha.start({
    mode: 'mix',
    needPalm: true,
    palmSize: [.07, .17],
    welcome: '손을 좌우로 옮기면서 동시에 펴고 쥐는 방식이에요. 이어폰을 양쪽 귀에 껴 주세요. 먼저 손을 카메라에 맞출게요. 손바닥을 펴서 얼굴 앞에 들어 주세요.',
    explain: '이제 두 가지를 함께 해 주세요. 소리가 나는 쪽으로 손을 옮기면서, 소리가 높고 커지면 손을 펴고 낮고 작아지면 주먹을 쥐어 주세요. ' +
        '중간에 소리가 두 번 끊겨요. 끊겨도 멈추지 말고, 소리가 이어진다고 생각하며 같은 빠르기로 계속 움직여 주세요.',
    async calibrate(tools) {
        const fingers = await AudioCalibration.fingers(tools, 'mix_');
        await tools.say('좋아요. 이번에는 손을 편 채로 할게요.');
        const sides = await AudioCalibration.sides(tools, 'mix_');
        await tools.say('좋아요. 손을 다시 가운데로 가져와 주세요.');
        return { ...fingers, ...sides };
    },
});
