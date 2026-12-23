'use strict';
// CAPTCHA 2 (earphones): where the sound is <-> where the hand is.
const depth = document.getElementById('depth');
AudioCaptcha.start({
    mode: 'space',
    palmSize: [.07, .17], // leaves room in the picture for the hand to travel
    options: () => ({ dims: depth.checked ? 3 : 2 }),
    welcome: '소리가 움직이는 대로 손을 옮기는 방식이에요. 이어폰을 양쪽 귀에 껴 주세요. 먼저 손을 카메라에 맞출게요. 손을 펴서 얼굴 앞에 들어 주세요.',
    explain: '이제 소리가 움직이는 대로 손을 천천히 옮겨 주세요. 중간에 소리가 두 번 끊겨요. ' +
        '끊겨도 멈추지 말고, 소리가 이어진다고 생각하며 같은 빠르기로 계속 움직여 주세요.',
    // Records how far this person reaches each way. The left/right step also
    // checks the earphones: the direction is never said out loud, so answering
    // with the wrong hand movement means they are swapped or not worn.
    async calibrate({ say, playCue, holdStill, chime, center }) {
        const MOVE = [.1, .07, .1];
        const offset = (h, d) => h.position[d] - center[d];
        const poses = {}, sides = Math.random() < .5 ? ['left', 'right'] : ['right', 'left'];
        const { Told } = AudioCaptcha;

        await say('소리가 나는 쪽으로 손을 옮기고 잠시 멈춰 주세요.');
        for (let round = 0, misses = 0; round < 2;) {
            const name = sides[round], sign = name === 'right' ? 1 : -1;
            await playCue(name);
            const held = await holdStill(h => Math.abs(offset(h, 0)) > MOVE[0]);
            if (held && offset(held[0], 0) * sign > 0) {
                poses[name] = held.map(h => h.hand);
                chime();
                if (++round === 1) await say('좋아요. 다음 소리예요.');
                continue;
            }
            if (++misses === 3) throw new Told('소리의 방향과 손이 계속 달라요. 이어폰 왼쪽과 오른쪽이 바뀌지 않았는지 확인한 뒤 다시 시작해 주세요.');
            await say(held ? '소리와 반대쪽이에요. 다시 들려드릴게요.' : '소리가 들리는 쪽으로 손을 조금 더 옮겨 주세요.');
        }

        const steps = [
            ['up', 1, 1, '이번에는 위아래예요. 소리가 높아지면 위쪽이에요. 손을 위로 올려 주세요.'],
            ['down', 1, -1, '소리가 낮아지면 아래쪽이에요. 손을 아래로 내려 주세요.'],
        ];
        if (depth.checked) steps.push(
            ['near', 2, 1, '소리가 커지면 가까운 쪽이에요. 손을 가운데로 가져온 뒤 카메라 쪽으로 내밀어 주세요.'],
            ['far', 2, -1, '소리가 작아지면 먼 쪽이에요. 손을 몸 쪽으로 당겨 주세요.']);
        for (const [name, axis, sign, text] of steps) {
            for (let tries = 0; !poses[name]; tries++) {
                if (tries === 4) throw new Told('손의 움직임을 알아보지 못했어요. 카메라에서 조금 떨어져 다시 시작해 주세요.');
                await say(text);
                await playCue(name);
                poses[name] = (await holdStill(h => offset(h, axis) * sign > MOVE[axis]))?.map(h => h.hand);
            }
            chime();
        }
        await say('좋아요. 손을 다시 가운데로 가져와 주세요.');
        return poses;
    },
});
