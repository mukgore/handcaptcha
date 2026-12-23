'use strict';
// CAPTCHA 1: pitch and loudness <-> how far the fingers are open.
AudioCaptcha.start({
    mode: 'finger',
    needPalm: true,
    palmSize: [.085, .27],
    welcome: '소리를 듣고 손을 펴고 쥐는 방식이에요. 먼저 손을 카메라에 맞출게요. 손바닥을 펴서 얼굴 앞에 들어 주세요.',
    explain: '이제 소리에 맞춰 손을 천천히 펴고 쥐어 주세요. 중간에 소리가 두 번 끊겨요. ' +
        '끊겨도 멈추지 말고, 소리가 이어진다고 생각하며 같은 빠르기로 계속 움직여 주세요.',
    calibrate: tools => AudioCalibration.fingers(tools),
});
