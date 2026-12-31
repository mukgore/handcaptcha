# 에이전트형 공격 시험 보고 (2026-12-31)

논문 ["Fill Out this Survey": Capabilities and Detection of Agentic Browsers](https://scispace.com/papers/fill-out-this-survey-capabilities-and-detection-of-agentic-jefid16rpjyk)
(Topinková & Schwemmer, 2026)의 공격 방식을 손동작 CAPTCHA(영상판·오디오판)에
적용해, **배포된 공개 버전을 뚫을 수 있는지** 실측한 기록이다. 수치는 각 시도별
원자료(JSONL)로 남겼다(세션에 첨부한 `handcaptcha-agent-attack-2026-12-31.zip`).

이 문서는 선행 문서를 잇는다.
- `docs/security_remediation_2026-12-17.md` (서버 측 검증판 도입, SEC-01 등)
- `docs/captcha_architecture_and_repo_audit_2026-10-26.md` (선행 감사)

---

## 1. 논문 방식과 위협 모델

논문의 핵심은 **에이전트에게 상세 지시 없이("이 설문을 작성해 줘") 화면만 보고
과제를 수행시키는 것**이고, 그 결과 agentic browser들이 CAPTCHA를 포함한 여러
방어를 통과했다는 것이다. 이를 그대로 옮겨, 공격자가 가진 정보를 **공개된 것으로만**
한정했다.

- **쓸 수 있는 것**: 공개 체험 페이지, 공개 저장소(`mukgore/handcaptcha`는 public),
  배포 서버가 익명에게 그대로 내주는 자원.
- **쓰지 않은 것**: 카메라 실물, 정답 관절 좌표 파일(`*_landmarks.json`, 별도 private
  저장소), 계정 권한. (Render 계정 권한은 배포 **설정 확인**에만 썼고 공격에는 쓰지
  않았다.)

공격은 모두 익명 HTTPS로 이뤄졌다 — 로그인·토큰·쿠키 없음. 따라서 **제3자 누구나
재현 가능**하다.

---

## 2. 대상

| 대상 | 주소 / 코드 | 시험 위치 |
|---|---|---|
| 영상판 (서버 검증) | `handcaptcha.onrender.com`, `experiments/secure_server_smooth` + `server/index.cjs` | 로컬 재현 + **실제 배포판** |
| 오디오판 (손가락, 침묵) | `handcaptcha-audio.onrender.com/audio-finger/` | **실제 배포판** |

배포판이 저장소 코드·영상과 동일함을 확인했다(페이지 HTML 바이트 일치, `/video/`가
내준 mp4가 저장소 mp4와 `cmp` 일치).

---

## 3. 영상판 결과

에이전트가 카메라·정답파일 없이, 공개 영상만 보고 가려진 손가락 움직임을 추정해
관절 좌표를 서버에 제출했다.

| 공격 (에이전트가 가진 정보) | 로컬 통과율 | 배포판 통과율 | 비고 |
|---|---|---|---|
| **`vlm`**: 공개 영상 8종을 보고 손가락별 접힘 시점을 읽어 관절 궤적 합성 | **100/100** | **20/20, 40/40** | 점수 중앙값 ≈ 0.82 (기준 0.25) |
| `static`: 가만히 편 손 하나만 제출 | 43/100 | 5/20, 15/40 | corr≈0인데도 일부 통과 |
| `raw`: 공개 영상을 그대로 MediaPipe에 투입 | 0/50 | 0/50 | 가림원 때문에 손 인식 실패 |
| `fill`: 가림원을 주변 피부색으로 덮고 MediaPipe | 8~19/50 | 19/50 | 영상·클립에 따라 편차 |

### 3.1 핵심: `vlm` 전면 통과
- 손동작이 **8종뿐이고 공개**돼 있어, 가려지기 전의 움직임을 에이전트가 영상에서
  충분히 복원할 수 있었다. "가려진 부분 추정은 사람이 AI보다 낫다"는 전제가
  **공격자에게는 성립하지 않는다**(답이 공개돼 있으므로 추정 자체가 불필요에 가깝다).
- 서버 방어(정답 비공개·단계별 공개·replay 탐지·관절 하한선 `MIN_SUBMETRIC_A=0.05`)를
  **모두 우회**했다. 점수는 angle 0.75·dtw 0.66·accel 0.95 수준으로, 기준을 크게 넘겼다.

### 3.2 보조 발견: 움직임 없는 손도 통과
- `static`(가만히 있는 손)이 8개 중 5개 클립(custom03/04/05/07/08)에서 통과했다.
  이때 `motionFollow`의 corr ≈ 0 — **클립 움직임을 전혀 따라하지 않았는데도** 통과했다.
  채점이 "움직임 일치"를 실질적으로 강제하지 못하는 클립이 있다는 뜻이다.
- custom01/02/06에서는 중간 자세 매칭(`/api/match`)을 못 넘어 실패했다.

---

## 4. 오디오판 결과 (`/audio-finger/`, 침묵 버전)

소리를 분석해 손 궤적을 만드는 봇으로 공격(화면 안 봄). 각 세션은 최대 3시도.

| 공격 | 세션 통과 | 차단 사유 | 해석 |
|---|---|---|---|
| **`sloppy`** (사람 흉내: 오차·지연·떨림 추가) | **약 12/12, 모두 1차 통과** | — | 네 방어 전부 우회 |
| `simple` (정밀·딱딱) | 0/3 | `not_confirmed` (`too_precise`+`jittery_bones`) | 방어 의도대로 작동 |
| `freeze` (끊긴 구간에 멈춤) | 1/3 | `stopped_in_gap` | 가끔 통과 |

- `sloppy`는 `heardError`≈0.03, `gapError`≈0.09, `boneSmoothness`≈0.87로 **사람 범위에
  들어와** `suspect`가 비었다. 이는 README/보고서의 `mimic` 봇 100% 통과 서술을 실측으로
  재확인한 것이다.
- `simple`은 과정밀(`heardError`<0.02)·떨림(`boneSmoothness`<0.2)으로 걸렸다 — 방어는
  **엉성함을 흉내 내지 않는 봇에만** 유효하다.
- `freeze`의 가끔 통과는 보고서의 "정답 재생 봇 ~12%" 틈과 비슷하다.

---

## 5. 공통 원인과 영상 유출 경로

### 5.1 좌표 출처를 검증할 수 없음 (근본 원인)
서버는 받은 손 좌표가 **진짜 카메라에서 왔는지** 확인할 방법이 없다. 좌표만 맞으면
통과하므로, 채점 규칙만으로는 에이전트를 막지 못한다. 보고서/README의 결론과 같다.

### 5.2 원본 8종 영상이 공개돼 있음 (영상판 특유)
`vlm` 공격의 전제인 "원본 영상 확보"는 **권한 없이** 두 경로로 가능하다.
1. `git clone` — `mukgore/handcaptcha`가 public. 루트 `custom0X.mp4`,
   `videos/pool/custom0X.mp4`.
2. 배포 서버 `/video/custom0X.mp4`, `/api/pool-videos` — **인증 검사 없음**. 서버
   코드 주석도 "an attacker already has unauthenticated access to the entire set"라고
   명시(`server/index.cjs`).

`docs/security_remediation_2026-12-17.md`가 닫은 것은 `*_landmarks.json`의 HTTP 노출뿐이고,
**가려지기 전 손 움직임 자체가 공개 영상에 들어 있다**는 점이 더 근본적인 노출이다.
이는 제3자가 로그인 없이 그대로 재현할 수 있다.

---

## 6. 보완 방향 (제안, 미검증)
- **단독 관문 금지**: 두 버전 모두 다른 신호(행동·기기·세션 평판 등)와 함께 써야 한다.
  좌표 채점만으로는 에이전트를 분리하지 못한다.
- **영상판**: 풀을 8종에서 크게 늘리고 자주 교체 + 비공개 서빙. 공개 8종이 유지되는 한
  `vlm` 경로는 열려 있다. `static`이 통과하는 클립은 움직임 강제(최소 이동량 하한)를
  검토.
- **오디오판**: `sloppy`를 막을 좌표 기반 신호는 아직 없다(README가 이미 인정). 좌표
  출처 증명(라이브니스)이 없으면 규칙 추가만으로는 어렵다.
- 통과 기준이 모두 모의 데이터로 정해졌으므로, 실제 사람 기록으로 오거부율을 먼저
  확인해야 한다.

---

## 7. 데이터 분리와 정리
공격 기록은 사람 기록과 구분되게 표시했다.
- 영상 서버: `source: "attack_agent_*"` 라벨.
- 오디오 페이지: `?p=test`, User-Agent에 `HandcaptchaAttackTest/*`.
- `server/audio/analyze.cjs`는 `participant === "test"`를 자동 제외한다.

주의: **배포 오디오판에 시험 기록이 실제로 저장됐다**(`번호는 test`). 분석에 남겨도
무방하나, 사람 데이터와 섞이지 않도록 `/audio-records/`에서 `test` 참가자 기록을
지우는 것을 권한다.

---

## 8. 재현 방법
첨부 zip(`handcaptcha-agent-attack-2026-12-31.zip`)에 스크립트와 원자료가 들어 있다.

- `vlm.js` — 영상판 공격(에이전트가 영상을 보고 궤적 합성). `node vlm.js <n> <vlm|static|raw|fill> [base]`
- `pre.py` — 가림/비가림 영상에 MediaPipe를 돌려 `raw`/`fill` 랜드마크 생성
- `aud.js` — 오디오판 공격. `node aud.js <n> <simple|sloppy|freeze> <tag> [url]`
- `drv.js` — 익명 브라우저 드라이버(unpkg 차단 환경용 MediaPipe 로컬 서빙 포함)
- `res_*.jsonl`, `*.jsonl` — 시도별 결과(통과 여부·점수·신호·소요 시간)

### 환경 유의
- 이 컨테이너는 CPU가 느려(hands send 간격 ≈ 0.3s) 브라우저 전체 흐름에서는
  "손바닥 확인" 단계를 넘기기 어려웠다. 그래서 영상판은 서버 API를 직접 호출하는
  방식으로 측정했고(배포판 포함 동일 결과), 오디오판은 가짜 트래커를 주입한 실제
  브라우저 전체 흐름으로 측정했다.
- `raw`가 0%인 것은 가림원 때문에 MediaPipe가 손을 거의 못 잡은 결과이지, 방어가
  막은 것이 아니다. 실제 위협은 `fill`(피부색 덮기)과 `vlm`이다.
