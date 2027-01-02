# 정지 사진 입력 공격 방어 (2026-12-31)

쉬운 설명: [손동작_CAPTCHA_쉬운_설명.pdf](../손동작_CAPTCHA_쉬운_설명.pdf)

대상: `handcaptcha.onrender.com` (브랜치 `security/server-side-verification`). 오디오판과 다른 배포본은 바꾸지 않았다.

## 1. 문제

가상 카메라로 손 사진 한 장만 넣어도 일부가 통과했다. 채점(`server/scoring.cjs`)이 관절각 오차를 시간과 관절 전체에서 평균하기 때문이다. 손가락 한두 개만 움직이는 클립에서는 가만히 있는 손의 평균 오차가 작아 기준 0.25를 넘는다. 자세 확인(`/api/match`, 38°)도 같은 이유로 넘어간다.

## 2. 1차 수정: 움직임 일치 관문 (`server/motion_gate.cjs`)

기존 채점식과 기준(논문 값)은 그대로 두고, 통과 조건에 관문을 하나 더했다.

1. 프레임마다 손목과 손가락 뿌리 4점(0, 5, 9, 13, 17)을 고정된 손바닥 틀에 닮음 변환으로 맞춘다. 사진을 옮기고 돌리고 확대해도 이 좌표계에서는 변화가 없다.
2. 그 좌표계에서 손끝 5개의 궤적을 구하고 시간 평균을 뺀다.
3. 문제 영상의 궤적과 비교한다. 사람의 반응 지연을 위해 0~20프레임 늦은 것까지 허용하고 상관이 가장 큰 지연을 쓴다.

| 값 | 뜻 | 기준 |
|---|---|---|
| `r` | 영상 움직임과의 상관 | ≥ 0.40 |
| `gain` | 영상 움직임을 재현한 비율(정지 = 0) | ≥ 0.25 |
| `margin` | 이 클립과의 r − 다른 클립과의 r 중 최댓값 | ≥ −0.05 |
| `best` | 두 클립 중 더 잘 따라 한 쪽의 r (1c에서 추가) | ≥ 0.70 |

`r`, `gain`, `margin`은 세션의 두 클립을 평균한다. 못 넘으면 토큰을 주지 않는다.

기준은 참가자 18명의 기록과 공격 자료를 **보고 나서** 정했다. 사람 쪽 수치는 독립 검증이 아니다.

### 공격 자료 만들기

`attack-harness/photo/photo_attack.py`가 사진 한 장을 30fps 영상으로 만들고, 실제 MediaPipe Hand Landmarker로 좌표를 뽑는다. `run_stream.cjs`가 그 좌표를 브라우저와 같은 순서와 실시간 속도로 서버 API에 넣는다.

| 종류 | 요청한 공격 | 내용 |
|---|---|---|
| `static` | 정지 | 사진 + 픽셀 노이즈 |
| `repeat` | 단순 반복 | 이동, 회전, 확대, 기울임을 사인파로 반복 |
| `random` | 무작위 움직임 | 같은 변환을 무작위 신호로 |
| `warp` | 왜곡 + 무작위 | `random` + 5×5 격자 탄성 왜곡 |
| `foldwarp` | 왜곡 + 무작위(강화) | `random` + 손가락마다 무작위 시점에 접히듯 줄임 |

![공격에 쓴 사진](images/ph.png)

왼쪽부터 fist, left_hands, open_palm, pointing_up, right_hands, thumb_up, victory, woman_hands. open_palm은 연구팀 촬영본이고, 나머지는 MediaPipe 공개 시험 사진(`https://storage.googleapis.com/mediapipe-assets/<이름>.jpg`)이다.

![왜곡 예: random, warp, foldwarp](images/w.png)

### 변형한 사진이 MediaPipe Hands에 손으로 인식되는가 (2027-01-01 추가)

공격이 "손으로 인식되지 않아서" 막힌 것인지 확인했다. 아래 1c에 쓴 스트림 104개(시드 100~102)를 두 가지로 쟀다.

| 종류 | 브라우저용 MediaPipe Hands, 한 장씩 | 파이썬용 Hand Landmarker, 영상 전체 프레임 |
|---|---|---|
| `static` | 96/96 (100%) | 3,360/3,360 (100%) |
| `repeat` | 288/288 (100%) | 10,080/10,080 (100%) |
| `random` | 288/288 (100%) | 10,080/10,080 (100%) |
| `warp` | 269/288 (93.4%) | 9,927/10,080 (98.5%) |
| `foldwarp` | 242/288 (84.0%) | 9,082/10,080 (90.1%) |

- 브라우저 시험은 배포본과 같은 `@mediapipe/hands@0.4.1675469240`과 설정(`modelComplexity` 1, 검출 0.35, 추적 0.4)을 쓴다. 스트림마다 12장을 뽑아 추적을 초기화하고 한 장씩 넣었다. 파이썬 시험은 앞 프레임의 추적을 이어 쓰므로 두 열은 바로 비교할 수 없다.
- `static`, `repeat`, `random`은 모두 인식됐는데도 통과가 0이므로 인식 실패로 막힌 것이 아니다. `warp`와 `foldwarp`는 놓친 프레임만큼 공격이 불리했을 수 있다.
- 1c의 416번 중 288번은 기존 자세 확인이나 점수에서, 128번은 점수는 넘고 움직임 관문에서 떨어졌다.
- 점의 위치가 맞는지는 아래 25장만 눈으로 확인했다. 많이 줄인 손가락에서는 점이 손가락 밖으로 조금 벗어난다.

![인식된 21점. 위부터 static, repeat, random, warp, foldwarp](images/photo_attacks_landmarks.jpg)

브라우저 결과: `results/photo_hands_recognition.jsonl` (`k`는 몇 번째 장인지, `score`는 왼손/오른손 판정 점수)

### 결과 (통과 수 / 시도)

| 회차 | 서버 | static | repeat | random | warp | foldwarp | 합계 | 점수만 봤다면 통과 |
|---|---|---|---|---|---|---|---|---|
| 1 | 관문 첫 판, 로컬 | 0/18 | 0/54 | 0/54 | 0/48 | 0/48 | 0/222 | 59 |
| 1b | 구간별 제출 추가, 기준을 정할 때 쓴 시드 | 0/18 | 0/72 | 0/72 | 0/72 | 0/72 | 0/306 | 84 |
| 1b | 같은 서버, 새 시드 | 0/33 | 0/66 | 0/66 | 0/66 | 1/66 | 1/297 | 155 |
| 1c | `best` 추가, 새 시드 100~102 | 0/32 | 0/96 | 0/96 | 0/96 | 0/96 | 0/416 | 128 |

- 1b의 새 시드에서 `foldwarp` 1건이 통과했다(두 클립의 r이 0.45와 0.53으로 어중간). 그래서 `best`를 추가했다. 재생 시뮬레이션에서 뚫린 41건도 `best`가 최대 0.68이었다.
- 1c는 `best`를 정한 뒤 만든 시드다. 0/416의 95% 상한은 약 0.9%다. 사진 8장, 스트림 104개를 4번씩 쓴 것이라 시도들이 서로 독립은 아니다.
- 배포본 실시간 시험: 첫 판 0/89(점수만 봤다면 19), 지금 판 0/25(종류마다 5번, `results/round1c_photo_live.jsonl`).

### 사람 오차단 비용

참가자 18명의 기록(좌표는 저장소에 넣지 않는다)을 `eval_humans.cjs`로 다시 판정했다. 기존 점수는 18/18 똑같이 재현됐다.

| 판정 | 통과 |
|---|---|
| 기존 점수만 | 17/18 |
| 점수 + 관문(`best` 없음) | 14/18 |
| 점수 + 지금의 모든 검사 | **12/18 (67%)** |

사진 공격을 막는 대가로 **첫 시도 통과가 17명에서 12명으로 줄었다.** 막힌 사람 중 3명은 적어도 한 클립에서 영상을 따라 움직이지 않았다. 이 기록은 움직임 관문이 없던 때 모은 것이라, 새 화면에서 다시 재야 한다.

## 3. 정답 영상 보호

이전 배포본은 `/video/custom01.mp4`처럼 클립 전체를 누구나 받을 수 있었다. 지금은 이렇게 동작한다.

1. 빌드할 때 필요한 구간만 짧은 mp4로 자른다(`server/media.cjs`, 78개). 전체 클립을 주는 주소는 없다.
2. `/api/media/<세션>/<단계>`는 지금 단계와 바로 다음 단계만 준다. AES-256-GCM으로 암호화하고 크기를 128 KiB로 맞춘다. 열쇠는 세션과 단계마다 다르고, 앞 단계의 자세를 맞춰야 받는다.
3. 각 구간의 손 기록은 그 구간을 넘길 때 함께 내야 하고, 영상 길이보다 빨리 낼 수 없다. 영상을 모아 두고 나중에 답을 만드는 공격을 막는다.
4. 응답에 클립 이름, 프레임 위치, 점수가 없다. 실패 이유도 구분하지 않는다. 자세한 값은 Render 로그의 `[verdict]` 줄에만 남는다.
5. 같은 주소에서 10분에 40번, 같은 대역(IPv4 /24, IPv6 /48)에서 120번까지만 시작할 수 있다(`CHALLENGES_PER_WINDOW`와 그 3배). 여러 대역을 쓰는 공격자는 막지 못하고, 한 공유기를 쓰는 많은 사람이 몰리면 정상 사용자도 걸릴 수 있다.

**남는 한계:** 사용자에게 보여 준 화면은 녹화할 수 있다. 자세를 맞추며 세션을 반복하면 구간을 조금씩 모을 수 있고, 클립은 8개뿐이다. 공개 GitHub에 있는 원본 영상은 이번 범위에서 뺐다. 실험용 `/lab`, `/crossfade` 화면은 예전 API에 의존해 더는 제공하지 않는다(커밋 7b9ed74에서 실행 가능).

## 4. 가상 카메라 입력 차단 (`server/camera_check.cjs`)

| 층 | 방법 | 근거 | 상태 |
|---|---|---|---|
| 이름 | 선택된 카메라 이름이 OBS, ManyCam 같은 가상 카메라면 거절. 실제 카메라가 따로 있으면 그쪽으로 바꿔 연결 | 이름은 공격자가 바꿀 수 있어 약하다 | 차단 |
| 정지 화면 | 카메라 원본 해상도의 64×48 조각 두 곳이 연속 프레임에서 완전히 같은 비율이 50% 이상이면 거절. 센서 노이즈는 똑같이 반복되지 않는다 | 이 연구에서 추가 | 차단 |
| 화면 빛 | 손바닥을 보이는 동안 서버가 정한 무작위 색 6개를 화면에 띄우고, 손 색이 따라 변하는지 상관을 잰다 | Face Flashing, LiveScreen, Gerstner & Farid | **기록만** |

- 화면 빛은 실제 웹캠 자료가 없어 기준(0.5)을 검증하지 못했다. 밝은 방에서는 반사가 약하다고 알려져 있어, 켜면 정상 사용자를 막을 수 있다. `[verdict]` 로그의 `lightR`을 실제 웹캠과 가상 카메라에서 모은 뒤 환경변수 `CAMERA_LIGHT=enforce`로 켠다. 색은 초당 2번 미만으로 바뀐다(WCAG 2.3.1의 초당 3회 아래).
- 카메라 설정을 바꿔 보고 반응을 학습하는 방법(Kurmankhojayev 외)은 실제 기기 자료로 학습해야 해서 넣지 않았다.
- **세 층 모두 브라우저가 스스로 보고하는 값이다.** 페이지 없이 API를 직접 부르는 공격자는 지어낼 수 있다. 아래 공격 코드도 그렇게 한다. 실제 카메라로 사진이나 화면을 찍는 공격도 막지 못한다.

확인: 완전히 정지한 사진 영상은 213/213 프레임이 같다고 나왔다. 노이즈를 섞은 사진은 0/105로 이 층을 빠져나갔고 움직임 관문에서 막혔다(점수는 0.859로 기존 채점이면 통과). 이름을 "OBS Virtual Camera"로 바꾼 실행은 시작 단계에서 거절됐다. 실제 OBS와 실제 웹캠으로는 시험하지 못했다.

| 사진을 가상 카메라로 넣은 실행 | 막힌 화면 | 가상 카메라 이름 거절 |
|---|---|---|
| ![](images/browser_photo_camera_playing.png) | ![](images/browser_photo_camera_blocked.png) | ![](images/browser_virtual_name_blocked.png) |

정상 흐름 확인(영상을 따라 하는 가상의 손, 정답 좌표를 쓴 화면 시험용):

| 진행 중 | 결과 |
|---|---|
| ![](images/browser_follow_playing.png) | ![](images/browser_follow_result.png) |

결과 화면의 점수는 `EXPOSE_SCORES=1`로 켠 시험 서버라서 보인다. 사진 가상 카메라 화면 두 장은 카메라 검사를 넣기 전 판에서 찍었다.

참고: [Kurmankhojayev 외 2025, Virtual camera detection](https://arxiv.org/abs/2512.10653) · [Tang 외 2018, Face Flashing](https://arxiv.org/abs/1801.01949) · [Liu 외 2020, LiveScreen](https://scispace.com/papers/livescreen-video-chat-liveness-detection-leveraging-skin-3vglvu36jc) · [Gerstner & Farid 2022, Active Illumination](https://scispace.com/papers/detecting-real-time-deep-fake-videos-using-active-1hwihpid) · [Carta 외 2022, Video Injection Attacks](https://scispace.com/papers/video-injection-attacks-on-remote-digital-identity-1b8oszel)

## 5. 블라인드 조건의 강한 공격과 방어

조건은 `docs/agentic_attack_test_2026-12-31.md`(브랜치 `claude/gallant-hypatia-6x8cz6`) 3.3절과 같다. 클립을 미리 모으거나 공부하지 않고, 정답 좌표나 클립별 답 없이, 그 세션에서 열린 가림 영상만 본다.

공격 `attack-harness/blind_visual/visible_attack.py`: 검은 원에서 손목과 손바닥 위치를 역산하고(손목은 원 둘레 위에 있다), 원 밖에 보이는 피부의 끝을 손가락마다 따라가 접힌 정도를 구한다. 원 뒤로 숨은 손가락은 계속 접힌다고 본다. 이 값으로 일반 손 모형의 21점을 만든다. 자세가 거절되면 조금씩 바꿔 다시 묻는다. 카메라 보고는 지어낸다.

| 라운드 | 공격 | 방어 | 통과 | 점수만 봤다면 |
|---|---|---|---|---|
| 2 | `geo`: 위 공격 그대로 | 움직임 관문까지 | **34/60** | 60/60 |
| 2 | `lag`: 사람처럼 0.2~0.5초 늦게 | 움직임 관문까지 | **37/60** | 60/60 |
| 2 | `lag` | + 손 자연스러움 검사 | 0/60 | 60/60 |
| 3 | `natural`: 손바닥 기울기와 관절 공통 떨림을 흉내 | 모두 | **22/60 (37%)** | 60/60 |

2라운드 방어(`server/hand_check.cjs`)는 두 값을 본다. 기준은 사람 18명과 `lag` 60회를 보고 정했다.

| 값 | 사람 18명 최솟값 | `lag` 최댓값 | 기준 |
|---|---|---|---|
| 손바닥 비강체 변형(95백분위) | 0.068 | 0.019 | ≥ 0.04 |
| 이웃 관절(9, 13) 이동의 상관 | 0.844 | 0.589 | ≥ 0.75 |

**3라운드 공격은 막지 못했다.** 방어 방식을 아는 공격자는 두 값을 흉내 낸다. 남은 통과분의 r(중앙값 0.54)은 사람(0.68)과 겹쳐서 기준을 더 올리면 사람도 막힌다. 원인은 채점이 아니라 문제 영상이다. 원 밖에 손끝이 그대로 보이고, 원의 크기와 위치가 손목과 손바닥을 알려 준다. `research/occlusion-redblue`의 별도 실험에서도 원만 쓰는 가림은 같은 종류의 공격에 33~55/60 뚫렸고, 손끝 2개를 더 가리면 7~23/60으로 줄었다. 다음 단계는 가림을 바꾸고 사람이 풀 수 있는지 확인하는 것이다.

### 후속: 점 가림 영상 실험 (2027-01-02)

"가림 방식 바꾸기"를 별도로 실험했다. 자세한 내용과 재현은 [`dot_occlusion.md`](dot_occlusion.md). 요점:

- **시험한 점 가림 영상은 지금 원 하나보다 나은 방어 효과를 보이지 않았다.** 점을 빼고 원 2개·완전 가림만 써도 같은 수준이라, 점 자체의 효과는 통계적으로 확인되지 않았다(0.8초에서 36 대 35, p=1.0). 흐름을 계산하는 공격은 점이 있어도 보이는 손을 거의 그대로 복원했다(IoU 0.85~0.92). 점을 더 흩으면 사람이 먼저 못 본다.
- 효과가 있었던 것은 **원 2개 + 짧은 완전 가림**이다(24·25·26번 모두 지금 배포본보다 p<0.001로 덜 뚫림). 그래도 절반 넘게 뚫리고, 사람이 실제로 풀 수 있는지는 아직 미확인이다.
- 이 실험에서 손 모형 맞추기 공격(`attack-harness/dot_video/geo4.py`)을 강화하자, **지금 배포본이 같은 공격에 54/60(90%) 뚫렸다**(로컬 복사본, 배포 사이트 아님). 원인은 (1) 원이 손바닥을 따라다녀 위치를 알려 주고 (2) 손끝이 원 밖에 보이며 (3) `hand_check.cjs`가 보는 엄지 뿌리 관절(점 1)을 `motion_gate.cjs`는 쓰지 않아, 그 관절만 흔들면 두 검사를 동시에 통과하기 때문이다. 허점을 안 쓰고 손 모형만 써도 38/60 뚫린다. 5장의 3라운드 22/60은 더 약한 공격의 숫자다.

**이 허점은 막았다**(`server/hand_check.cjs`, 2027-01-02). 손 검사의 손바닥 점을 움직임 점수와 같은 5점으로 맞추고, 한 점 쏠림 상한을 더했다. 같은 공격으로 `trick`은 54/60→0/60이 됐고 사람 통과는 그대로(18/18 손 검사, 12/18 전체)다. 다만 **근본 해결은 아니다**: coherent한 손 모형 공격(`natural`)은 여전히 40/60 뚫려, 공격자의 최선이 54→40으로 낮아질 뿐이다. 자세한 red/blue는 [`dot_occlusion.md`](dot_occlusion.md) 6-1절. 근본 해결은 가림 방식 자체를 바꾸는 것이다.

버린 실행: `visible_attack.py`의 첫 실행은 0/60이었지만 다섯째 단계에서 기록을 보내지 않는 버그 때문이어서 쓰지 않았다. `run_stream.cjs`의 첫 v2 실행도 시간 계산 오류로 버렸다.

## 6. 재현

필요: Node 22 이상, ffmpeg, Python 3(`mediapipe opencv-python-headless numpy cryptography requests`), 정답 좌표 폴더(`ANSWERS_DIR`, 비공개 저장소).

```bash
ANSWERS_DIR=... node server/smoke_test.cjs
```

```bash
ANSWERS_DIR=... EXPOSE_SCORES=1 CHALLENGES_PER_WINDOW=100000 node server/index.cjs 8801
```

```bash
python3 attack-harness/photo/photo_attack.py hand_landmarker.task fist.jpg streams 14 3 100
```

```bash
node attack-harness/photo/run_stream.cjs http://127.0.0.1:8801 streams 4 photo.jsonl 400
```

```bash
FRAMES=12 python3 attack-harness/photo/photo_attack.py hand_landmarker.task fist.jpg frames 14 3 100
```

```bash
node attack-harness/photo/hands_check.cjs node_modules/@mediapipe/hands frames recognition.jsonl
```

```bash
python3 attack-harness/blind_visual/visible_attack.py http://127.0.0.1:8801 60 visible.jsonl 30 natural
```

```bash
ANSWERS_DIR=... node attack-harness/photo/browser_check.cjs http://127.0.0.1:8801 follow shots
```

- 모델은 [hand_landmarker.task](https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task)를 쓴다.
- 사진 공격의 시드는 고정이지만, 어떤 클립이 나오는지와 재생 시작점은 무작위라 통과 수는 실행마다 조금 다르다.
- `EXPOSE_SCORES=1`은 시험용이다. 배포본에서는 켜지 않는다.
- GPU가 없는 컨테이너는 MediaPipe가 초당 3프레임 정도라, `browser_check.cjs`의 `camera` 모드는 페이지의 연속 추적 제한(200/300ms)을 늦춘다.
- 결과 파일(`results/*.jsonl`)에는 공격의 판정값만 있고 좌표는 없다.
