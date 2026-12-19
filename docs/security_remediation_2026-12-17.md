# 가려진 손동작 CAPTCHA: 공격자 관점 분석과 서버 검증 보완 — 2026-12-17

## 0. 범위

- 대상: `hand_captcha_prod.html`(repo root, 보존됨 — 작품설명서·논문 실험에 쓰인 버전) 및
  `pool_manifest.json`/`custom01~08_landmarks.json`/`custom01~08.mp4`.
- 새로 추가된 코드: `server/`(검증 백엔드), `experiments/secure_server_smooth/`(동일 UI의
  서버 연동 클라이언트 — 2차 확장에서 갈라졌던 `secure_server`/`secure_server_crossfade`
  두 빌드를 2026-12-19에 smooth 하나로 통일, `/crossfade`는 공격 실험용 ablation
  비교군으로만 남김, server/README.md 참고), `attack-harness/`(6종 공격 실험).
- 새 브랜치: `security/server-side-verification`. 논문·전시에 쓰인 `main` 브랜치의
  `hand_captcha_prod.html`은 수정하지 않았다 — 단, 이 브랜치 자체에서는 §1.3의 이유로
  `*_landmarks.json`을 트리에서 제거했으므로, **이 브랜치의** `hand_captcha_prod.html`
  사본은 더 이상 단독으로 동작하지 않는다(의도된 것: `main`은 그대로 보존됨).
- 정답 데이터 분리 저장소: `github.com/mukgore/handcaptcha-answers`(private, 신규 생성).
- 선행 자료: `codex` repo 브랜치 `audit/captcha-architecture-20261026`의
  `docs/captcha_architecture_and_repo_audit_2026-10-26.md`(이하 "선행 감사"). 이 문서가
  이미 식별한 SEC-01/POOL-01/SCORE-01/INPUT-01을 재검증·확장하고, 그 권고안(§4)을
  실제 구현했다.

## 1. 공격자 관점 분석: 방어 주장이 실제로 성립하는가

작품설명서의 핵심 주장은 "가려진 손동작 추정은 인간이 AI보다 우위를 가진다"이다. 이 주장
자체는 3차 설계까지의 실험으로 부분적으로 뒷받침되나(§5, HaMeR 평균 0.722 vs 사람 0.663,
분포가 0.55~0.85에서 크게 겹침 — 작품설명서 스스로 "방어에 실패하였다"고 명시), 공격자
관점에서 보면 **그 주장이 실제로 테스트되고 있는지 자체가 더 근본적인 문제**였다.

### 1.1 SEC-01 재현: 정답이 아예 공개되어 있다 (가장 심각)

`hand_captcha_prod.html`은 정적 사이트(`a.nojekyll` → GitHub Pages)이며:

- `pool_manifest.json`을 fetch해 클립 목록을 얻고(L236)
- 각 클립의 **원본(가려지지 않은) 21-랜드마크 좌표**를 `clip.landmarks_file`로 그대로
  fetch하며(L244)
- 채점 가중치·정규화 상수·통과 기준이 클라이언트 상수로 박혀 있고(`THRESHOLD=0.25`,
  `W2`, `MX`, L134-136)
- `computeScores()`(L887)와 `showResult()`(L907)가 브라우저에서 점수와 통과 여부를
  직접 계산한다. 서버 재검증은 없다(`UPLOAD_URL`은 연구용 로깅일 뿐 인증 권한이 아님).

즉 공격자는 카메라도, MediaPipe도, HaMeR도 없이 **URL만 알면 정답 좌표 파일을 그대로
읽어 제출**할 수 있다. `attack-harness/attack_direct_readout.py`로 실제 재현한 결과:

| 대상 | 결과 | 소요 시간 |
|---|---|---|
| 구버전(정적 파일 서버, `hand_captcha_prod.html`과 동일 구조) | **성공** — 정답 119프레임 전체 획득 | 0.2초 |
| 신버전(`server/index.cjs`) | 차단 (HTTP 404) | — |

이는 작품설명서가 측정한 HaMeR 공격(평균 점수 0.722, 21분~10시간 소요)보다 **훨씬 쉽고
빠른** 우회이며, 논문이 마지막 방어 근거로 삼은 "실행 시간" 격차는 코드 어디에도 세션
마감시간 체크가 없어 애초에 강제되는 보안 장치가 아니었다(§2.3 참고).

### 1.2 선행 감사와의 교차 확인

`codex` repo의 선행 감사가 이미 SEC-01(클라이언트가 문제·정답·판정을 모두 가짐),
SCORE-01(threshold가 공격 분류 기준으로 검증된 적 없음), INPUT-01(카메라/좌표 입력
위조·replay 미검증), POOL-01(운영 승인 풀 크기·회전 정책 없음)을 식별하고 서버 기반
구조(§4)를 권고했으나, 당시 `handcaptcha` repo에 push 권한이 없어(403) 반영되지 못한
상태였다(그 브랜치의 패치는 `dataset_pipeline`의 stage6/7 마스킹 버그 3건(MASK-01~03)
대상으로, 이 문서가 다루는 실시간 검증 신뢰 경계 문제와는 다른 레이어다). 이번 작업은
SEC-01/SCORE-01/INPUT-01/POOL-01을 실제로 닫는다.

### 1.3 더 근본적인 노출: public 저장소 자체 (추가 발견, 2차 보완)

서버를 다 만든 뒤 사용자 요청으로 `codex` repo에 이미 존재하던 "원 추적" 공격
(`g4_lab/pixel_ablation.py` + `circle_lookup.py`, 손가락 관절 복원 없이 화면에 보이는
검은 가림 원의 움직임만 OpenCV contour로 추적해 8개 클립 중 어떤 것인지 식별)을 포팅해
실제로 돌려봤다. 식별 자체는 8/8로 재현됐으나, 더 중요한 건 **그 참조 라이브러리를
어디서 구했는가**였다 — 원래 스크립트도, 이번에 포팅한 버전도 각 클립의 정답 좌표
파일을 읽어야 했는데, **`mukgore/handcaptcha`가 public 저장소이고 `custom01~08_
landmarks.json`이 지금도 그 저장소의 git 트리에 그대로 들어있었다**(`gh repo view
mukgore/handcaptcha --json isPrivate` → `false`; `git show main:custom01_landmarks.json`
로 전체 내용 확인). 즉 `git clone` 한 번이면 §1.1에서 막은 HTTP 경로를 거치지 않고도
똑같은 정답을 구할 수 있었다 — **서버 쪽 수정은 노출 경로 중 하나만 닫은 것**이었다.

`attack-harness/attack_circle_lookup.py`로 이 경로를 통해 구한 정답으로 실제 라이브
서버를 공격한 결과(세션 8회, 클립 조합은 매번 랜덤): **8회 중 3회가 정상 토큰을 발급받고
통과**했다. 이는 replay(§2.4)가 아니다 — 같은 (클립, 구간)을 "처음" 제출할 때는 진짜로
정답을 맞힌 것과 서버 입장에서 구별할 수 없고, 추측도 필요 없으니 rate limit도 의미가
없다. 8개 클립뿐이라 금방 구간이 겹쳐 나머지 5회는 `replay_detected`로 막혔지만, 겹치기
전까지는 전부 통과한다.

**조치**: `custom01~08_landmarks.json`을 별도 **private** 저장소
`github.com/mukgore/handcaptcha-answers`로 분리하고, 이 브랜치의 `g4-handcaptcha-source`
트리에서는 제거했다(`git rm`, 이 브랜치에만 적용 — `main`은 그대로). `server/clips.cjs`와
`attack-harness/common.py`는 이제 `ANSWERS_DIR` 환경변수(기본값 `server/private_answers/`,
gitignore됨)에서 읽는다. `attack_circle_lookup.py`를 `ANSWERS_DIR` 없이 재실행하면
1단계(참조 라이브러리 구축)에서 바로 실패하는 것으로 확인했다.

**이걸로 완전히 끝난 게 아니다** — 반드시 알아야 할 잔여 위험 두 가지:

1. **git 히스토리는 그대로 남아있다.** `git rm`은 현재 트리에서만 지운다. `main`의 모든
   과거 커밋, 그리고 이 브랜치 자신의 삭제 커밋 이전 커밋들에는 여전히 정답 파일 전체가
   그대로 들어있고, `main`은 계속 public이다. 히스토리를 완전히 지우려면
   BFG/`git filter-repo` 같은 도구로 재작성하고 **force-push**해야 하는데, 이는 기존
   clone·fork·PR을 깨뜨리는 되돌리기 어려운 작업이라 이번 수정에 포함하지 않았다 —
   사용자가 별도로 결정할 사안.
2. **"구간당 1회 무료 통과"는 구조적으로 못 막는다.** 정답을 어떤 경로로든(이번처럼
   public repo든, 다른 경로든) 가진 공격자는 그 (클립, 구간)을 처음 쓰는 순간은 항상
   통과한다 — 핑거프린트 기반 재사용 탐지는 "이미 한 번 쓴 걸 또 쓰는" 경우만 잡을 수
   있는 사후 탐지이기 때문이다. 이 공격 자체를 막는 유일한 방법은 정답이 애초에
   공격자 손에 들어가지 않게 하는 것(§1.3의 조치)이지, 서버 쪽 탐지 로직을 더 정교하게
   만드는 게 아니다.

## 2. 보완 설계와 근거

### 2.1 서버 검증 (SEC-01/SCORE-01/INPUT-01)

`server/`가 `pool_manifest.json`/`*_landmarks.json`을 디스크에서만 읽고(절대 HTTP로
노출하지 않음, `server/clips.cjs`), 채점 수식(`server/scoring.cjs`, `hand_captcha_
prod.html` L130-137/277-308/880-885를 그대로 포팅)과 통과 판정, 일회성 토큰 발급을
전부 서버에서 수행한다. reCAPTCHA/Turnstile/hCaptcha가 공통으로 쓰는 "클라이언트 토큰은
서버만 secret으로 검증" 경계(선행 감사 §1 표)를 그대로 따른다.

### 2.2 다단계 통과 구조 보강 — 선행 연구 근거

키프레임을 순서대로 통과시키는 현재 구조는 미국 특허 US8,522,327 "Multi-step captcha
with serial time-consuming decryption of puzzles"(Multi-step CAPTCHA 관련 선행 특허)가
기술하는 패턴과 본질적으로 같다: *각 단계는 이전 단계가 올바르게 풀렸을 때만 다음 문제가
드러난다.* 기존 `hand_captcha_prod.html`은 `genSequence()`가 전체 키프레임 시퀀스를
세션 시작 시 한 번에 다 알고 있었다(클라이언트가 8개 스테이지의 clip_id/frameIdx를 처음부터
전부 보유). `server/index.cjs`의 `/api/challenge`·`/api/match`는 **직렬 공개(serial
reveal)**로 바꾸었다 — 다음 스테이지의 videoFile/time은 현재 스테이지가 서버에서 확인된
match를 통과해야만 응답에 포함된다(`next` 필드). 이는 정답 자체의 비밀성과는 별개로,
공격자가 세션 전체를 오프라인에서 한 번에 분석·최적화하지 못하고 단계마다 온라인으로
적응해야 하게 만든다.

**후속 발견(2차 확장 UI 적용 중, 사용자 보고)**: 위 직렬 공개는 유지하되, 전환마다
"다음 클립의 videoFile을 알리는 시점"과 "그 영상을 실제로 재생해야 하는 시점"을
구현상 완전히 동시로 둔 탓에 체감 지연·전환 순간의 검정 화면이 생겼다. 근본 원인은
직렬 공개라는 보안 속성 자체가 아니라, 공개 시점을 전환이 실제로 필요한 바로 그
순간까지 늦춘 구현 선택이었다. 각 클립의 `.mp4` 파일 자체는 애초에 `/video/<file>`로
세션·챌린지 상태와 무관하게 공개되어 있다(§2.1의 "정답 비밀성"과는 다른 층위 — 영상
콘텐츠는 처음부터 비밀이 아니었고, 비밀은 `server/clips.cjs`가 디스크에서만 읽는
프레임별 랜드마크 좌표뿐이다). 이를 근거로 `/api/pool-videos`(파일명 목록만 반환,
좌표·핸디드니스·클립 순서는 포함하지 않음)를 추가해 클라이언트가 페이지 로드 직후
풀 전체(현재 8개, 각 1MB 미만)를 백그라운드로 미리 받아두도록 했다. "이번 세션이
어떤 두 클립을 뽑았는지"는 여전히 숨겨진다(그건 여전히 오직 `/api/match`의 직렬
공개로만 드러난다) — 위 문단이 막으려 한 "세션 전체를 오프라인에서 한 번에 분석"을
다시 열어주지 않는다. Playwright로 측정한 교차-클립 전환 소요시간은 페이지 로드
직후(프리페치 전) 약 198ms에서, 2초 후(프리페치 완료 후) 약 102ms로 줄었다 — 이
수치 자체보다는, 호스팅 환경(Render 등)에서는 localhost보다 네트워크 왕복시간이
훨씬 커서 체감 효과가 더 클 것으로 예상된다는 점이 핵심이다.

### 2.3 "실시간 프레임 단위" 공격자를 가정한 시간 방어

작품설명서의 HaMeR 실험은 **오프라인 배치**(Google Colab, 28개 조합에 약 10시간)였다.
이는 실제 보안 장치가 아니라 그 실험을 그렇게 돌렸다는 우연한 결과였다 — 코드 어디에도
세션 마감시간이 없었다(`MATCH_HOLD_MS`=200ms 디바운스만 존재, 전체 흐름 제한은 없음).
현실적인 공격자는 HaMeR급 모델을 **온라인으로, 프레임 단위**로 돌릴 수 있고, 이 경우
추론 자체의 지연시간은 GPU 환경에 따라 얼마든지 빨라질 수 있다 — "AI가 느리다"에 기대는
방어는 깨지기 쉽다.

따라서 `/api/match`는 공격자 모델의 속도와 무관하게 **서버가 oracle에 응답하는 속도 자체를
제한**한다(`MIN_MATCH_POLL_INTERVAL_MS=120ms`, `MAX_MATCH_ATTEMPTS_PER_KEYFRAME=150`,
`server/sessions.cjs`). `attack-harness/attack_oracle_match.py`로 측정한 결과, 공격자가
자체 지연 없이 최대 속도로 질의해도 스테이지당 150회(약 19초)에서 세션이 종료되며, 이는
42차원(21랜드마크×2좌표) 연속 공간을 bool 응답만으로 역산하기에 턱없이 부족한 질의 수다.

보조적으로(가드가 아니라 참고 지표로), `scoring.segmentRampSignature()`는 Rao & Ballard
(1999)의 예측 부호화 이론 — 작품설명서 §2-나-2가 이미 가려진 부분 추론의 기제로 인용한
바로 그 이론 — 이 예측하는 "전환 초반엔 오차가 크고 후반엔 줄어드는" 인간 특유의 패턴을
세그먼트별로 계산해 제출 결과에 담는다. 프레임 독립적으로 추정하는 공격자(MediaPipe류)나
시간적 맥락이 없는 HaMeR은 이 패턴을 보일 이유가 없다. **통과/차단을 가르는 하드 게이트로
쓰지 않았다** — 검증되지 않은 새 휴리스틱을 바로 관문으로 쓰면 실제 사용자를 오탐 차단할
위험이 있기 때문이다. `attack-harness`로 공격자/사람 분포를 더 모은 뒤 게이트 승격 여부를
결정할 것을 제안한다.

### 2.4 "단순 힌트" 공격 — HaMeR/MediaPipe 외의 비-ML 공격

사용자 요청대로, 모델 기반 공격 외의 공격도 다뤘다. 두 가지는 작품설명서·선행 감사가 이미
한계로 지목한 것이다.

**(a) 가림 원 추적 공격** (작품설명서 p.25-26 "한계와 보완 방안" 1, 선행 감사 PIPE-01):
가림 원의 중심·크기는 손목·9번 랜드마크의 결정론적 함수이므로, 손가락 관절을 전혀 복원하지
못해도 원의 움직임만 추적하면 일부 지표(위치 경향성·Accel)는 속일 수 있다는 우려가 이미
제기되어 있었다. 작품설명서 표 10/11 자체에서 HaMeR이 실패한 동작(l2)의 "관절"/"DTW-관절"
값이 거의 0으로 떨어지는 패턴이 이미 보인다 — 즉 관절 각도 복원 실패는 정확히 이 지표들에서
드러난다. `scoring.MIN_SUBMETRIC_A`(기본 0.05)는 가중합 점수가 threshold를 넘더라도 관절
서브스코어가 이 바닥값 미만이면 통과시키지 않는다. 모든 기록된 사람 관절 점수(전 설계
반복에서 0.3~0.7대)보다 한참 낮아 실사용자를 떨어뜨리지 않으면서, "관절 복원은 전혀 안 되고
다른 지표만 흉내낸" 공격을 구조적으로 막는다. **주의**: 이는 정식 ROC/임계값 연구로 도출한
값이 아니라 공표된 가중치를 건드리지 않는 선에서 보수적으로 고른 placeholder다.

**(b) 재사용(replay) 공격** (선행 감사 POOL-01): 손동작 풀이 8개 클립으로 고정돼 있으므로,
사람이 한 번 통과한 완전한 궤적을 클립별로 하나씩만 녹화해두면 그 뒤로는 어떤 모델도 없이
영원히 재생만 하면 된다. `attack-harness/attack_replay.py`로 실측: 세션 1회 완주 후 바로
다음다음 세션에서 같은 클립 구간이 재등장했고, `server/scoring.cjs`의
`fingerprintSegment()`(궤적을 정규화·재샘플링 후 양자화 해시) + `sessions.cjs`의
`isReplay()`가 **정확히 차단**했다(`reason: replay_detected`). 핑거프린트 키는 세션 내
스테이지 인덱스가 아니라 **클립 고유의 프레임 구간**(clipId + frameIdx)이다 — 같은 클립이
세션마다 다른 스테이지 위치에 배치될 수 있으므로, 초기 구현에서 이 구분을 놓쳐 재사용 탐지가
무력화될 뻔한 버그를 구현 중 발견해 수정했다.

이 방어는 liveness-detection 분야에서 이미 연구된 replay/presentation-attack 탐지의
단순화된 형태다 — jitter/micro-motion 같은 자연스러운 생체 신호가 재생 시 "너무 똑같이"
반복된다는 점에 착안한 접근(§3 출처)과 같은 원리다. **단, 같은 분야의 연구가 분명히
지적하듯**, 화면에 녹화 영상을 재생하고 그걸 실제 카메라로 다시 찍어 들여보내는 "화면
재촬영(presentation attack)"에는 이 서버 수준 방어가 통하지 않는다(§4 한계 참고).

### 2.5 가상 카메라(OBS류) 영상 주입 공격 — 탐색 단계 advisory 신호 (신규, 2026-12-19)

사용자가 제기한 질문(계획된 §D의 "좌표 추정 → 실루엣 렌더링 → 가상 카메라로 실시간 주입"
공격에 대한 방어)에 대해, 기존 anti-spoofing/liveness 연구를 조사한 결과를 바탕으로 세
가지 advisory 지표를 추가했다(`server/vitals.cjs`, `POST /api/submit`의 `vitalSamples`).
**이 중 어느 것도 통과/차단을 가르지 않는다** — §2.3의 `segmentRampSignature`와 같은
posture로, 공격자·사람 양쪽 분포를 모아 분리력이 있는지 확인하기 전까지는 로그만 남긴다.

1. **프레임 타이밍 지터**(`frameTimingJitter`): 실제 카메라는 캡처·인코딩·전송 과정에서
   자연스러운 지터가 생기지만, 사전 렌더링/루프 재생되는 가상 카메라 피드는 타이밍이
   비정상적으로 일정할 수 있다. 약한 신호 — 가상 카메라 드라이버 자체가 표준 프레임
   레이트로 전달하면 구분이 잘 안 될 수 있음을 인지하고 있다.
2. **패치 텍스처**(`textureSummary`): 손목 랜드마크 근처 16×16px 패치를 매 추적 프레임마다
   샘플링해 인접 픽셀 간 휘도 차(고주파 노이즈 대리 지표)를 측정. 실제 카메라 센서는 "평평한"
   피부 위에서도 이 값이 0보다 뚜렷이 크게 나오는 반면, 좌표만으로 그려낸 실루엣 렌더링은
   비정상적으로 매끈(텍스처 ≈ 0)하거나 다른 통계적 질감을 보일 수 있다는 가설.
3. **rPPG**(`rppgSignature`): 같은 패치의 녹색 채널 평균값 시계열에서, 사람의 안정/활동 시
   심박 대역(0.7~3Hz, 42~180bpm)에 전력이 집중되는지를 브루트포스 DFT로 확인. 딥페이크·
   리플레이 탐지 분야에서 가장 생체적 근거가 탄탄한 신호로 꼽힌다(§3 Qi et al. 인용). 합성
   렌더링은 실제 혈류에 의한 피부색 미세 변화를 재현할 생리학적 이유가 없으므로, 공격자가
   이 신호까지 속이려면 포즈 렌더링을 넘어 사실적인 피부 생리 시뮬레이션이 필요해져 공격
   난이도가 크게 오른다 — 단, 역시 실측 전까지는 가설이다.

합성 데이터로 두 극단(사람 심박과 유사한 1.2Hz 정현파 vs. 완전히 평평한 렌더링)을 넣어
`vitals.cjs` 자체의 수식이 의도대로 동작하는지는 확인했다(72bpm 정확히 복원,
`peakPowerRatio`≈0.50/`pulseBandPowerRatio`≈0.99 vs. 평평한 쪽은 `peakHz: null`,
텍스처 0). **아직 실제 사람 세션이나 실제 가상 카메라 공격으로 검증하지 않았다** — §D의
가상 카메라 공격 구현 이후, `attack-harness`로 양쪽 분포를 모아야 이 지표들이 실제로
분리력이 있는지 알 수 있다.

## 3. 참고 문헌 (이번 보완 작업에서 추가로 인용)

- U.S. Patent No. 8,522,327. *Multi-step captcha with serial time-consuming
  decryption of puzzles*. https://patents.google.com/patent/US8522327
- Pan, G., Wu, Z., & 외. 안면 리플레이 공격 탐지의 일반적 접근 개관:
  A Survey on Anti-Spoofing Methods for Facial Recognition with RGB Cameras
  of Generic Consumer Devices. *PMC*. https://pmc.ncbi.nlm.nih.gov/articles/PMC8321190/
- Rao, R. P. N., & Ballard, D. H. (1999). Predictive coding in the visual
  cortex. *Nature Neuroscience, 2*(1), 79-87. (작품설명서 참고문헌과 동일 — §2.3의
  ramp-signature 설계 근거로 재사용)
- *Virtual camera detection: Catching video injection attacks in remote
  biometric systems*. arXiv:2512.10653. https://arxiv.org/pdf/2512.10653
  (§2.5 가상 카메라 영상 주입 공격의 기존 탐지 신호 분류 근거)
- Qi, H., et al. *DeepRhythm: Exposing DeepFakes with Attentional Visual
  Heartbeat Rhythms*. arXiv:2006.07634. https://arxiv.org/pdf/2006.07634
  (§2.5 rPPG 기반 합성 영상 탐지 근거)

작품설명서 자체의 인용(von Ahn et al., 2003; Pavlakos et al., 2024 HaMeR; Google
MediaPipe Hand Landmarker 등)은 위 분석 전반에서 그대로 전제했다.

## 4. 한계 — 이번 보완이 닫지 못하는 것

1. **git 히스토리(§1.3)**: `main`과 이 브랜치의 과거 커밋에 정답 좌표 전체가 여전히
   남아있다. 완전 제거는 history rewrite + force-push가 필요한 별도의 되돌리기 어려운
   결정이다.
2. **구간당 1회 무료 통과(§1.3)**: 정답을 어떤 식으로든 가진 공격자는 각 (클립, 구간)을
   "처음" 제출할 때는 항상 통과한다 — 핑거프린트는 사후 재사용 탐지이지 사전 차단이
   아니다. 근본 해법은 정답 비공개 유지뿐이다.
3. **화면 재촬영(presentation attack)**: 실제 카메라로 재생 화면을 다시 찍어 들여보내는
   공격은 이번 replay-핑거프린트 방어의 범위 밖이다(§2.4 인용 참고). 전용 liveness 연구가
   필요한 별도 문제다.
4. **MIN_SUBMETRIC_A·ramp-signature는 placeholder/advisory**: 정식 데이터 기반 임계값
   연구가 아니다. `attack-harness`로 공격자·사람 양쪽의 분포를 더 모아 보정할 것.
5. **운영 등급 아님**: `server/README.md` "Out of scope" 참고 — TLS 종단, per-IP 레이트
   리밋, 다중 인스턴스 세션 저장소는 모두 빠져 있다.
6. **풀 크기(POOL-01)**: 여전히 8개 클립. Replay 방어는 "녹화 후 무한 재생"은 막지만,
   "사람 한 명이 8개를 매번 새로 수행"하는 공격까지 막지는 못한다 — 근본 해법은 작품설명서
   §6-나-3이 이미 제안한 풀 확장(HAGRID 데이터셋 등)이다.
7. **§2.5의 가상 카메라 advisory 지표(프레임 타이밍/텍스처/rPPG)는 전부 미검증 가설**:
   합성 데이터의 두 극단 사례로 수식 자체의 동작만 확인했을 뿐, 실제 사람 세션이나 실제
   가상 카메라 공격에서 분리력이 있는지는 전혀 모른다. 통과/차단 게이트로 쓰지 않는 이유가
   이것이다 — `MIN_SUBMETRIC_A`/`segmentRampSignature`와 같은 처지.

## 5. 실험 결과

`attack-harness/README.md`에 6종 공격(정답 직접 읽기/oracle 탐색/replay/MediaPipe
온라인/HaMeR 온라인/원 추적)의 재현 가능한 실행 방법과 2026-12-17 실측 결과 표가 있다.
요약: 정답 직접 읽기·oracle 탐색·replay는 모두 실제로 실행해 신버전에서 차단됨을
확인했고, MediaPipe 온라인 공격은 2/2 실패(가림 상태에서 손 인식 자체에 실패 —
작품설명서 표 9와 일치), HaMeR 온라인 공격은 외부 HaMeR 설치가 필요해 이번 환경에서는
실행하지 못했다(기존 repo의 HaMeR 도구들과 동일한 제약). 원 추적 공격은 손동작 복원
없이 클립 식별 8/8을 재현했고, 그 식별에 쓴 정답 출처(당시 public이던 이 저장소 자체)를
추적해 §1.3의 2차 보완(정답 데이터 private 분리)으로 이어졌다 — 그 보완 이후에는
동일 스크립트가 참조 라이브러리 구축 단계에서부터 실패한다.
