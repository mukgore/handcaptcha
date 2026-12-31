# 공격 스크립트 · 원자료 (2026-12-31)

상위 보고서 [`../agentic_attack_test_2026-12-31.md`](../agentic_attack_test_2026-12-31.md)에서 쓴
공격 코드와 시도별 결과를 그대로 보존한다. 재현용이며, 저장소 코드를 바꾸지 않는다.

## 파일

| 파일 | 내용 |
|---|---|
| `vlm.js` | 영상판 공격 드라이버. `node vlm.js <n> <vlm\|static\|raw\|fill\|blind\|blind2> [base]` |
| `oracle.js` | 블라인드 **매칭 오라클 탐색** 공격(§3.4). `node oracle.js <n> [base]` |
| `honest.js` | **정상 사용자(완벽 수행) 프록시**(§3.5). 하드닝이 정상 수행을 오거부하지 않는지 검증. `node honest.js <n> [base]` |
| `pre.py` | 가림/비가림 영상에 MediaPipe를 돌려 `raw`/`fill`용 랜드마크(`pre_*.json`) 생성 |
| `blind.py` | 블라인드(§3.3): 가림 영상 픽셀에서 **전체 펴짐 1개 신호**(`blind_*.json`) |
| `blind2.py` | 블라인드: 가림 영상 픽셀에서 **손가락별 6개 신호**(`b2_*.json`) |
| `aud.js` | 오디오판 공격 드라이버. `node aud.js <n> <simple\|sloppy\|freeze> <tag> [url]` |
| `drv.js` | 익명 브라우저 드라이버(차단 환경용 MediaPipe 로컬 서빙 포함) |
| `results/res_*.jsonl` | 시도별 결과(통과 여부·점수·신호·소요 시간·실패 단계) |

## 전제 (블라인드 조건)

`blind`/`blind2` 모드는 공격자가:
1. 8종 클립을 미리 받거나 공부하지 않고(git·`/video/` 사전 수집 금지),
2. 클립 정답 좌표(`*_landmarks.json`) 없이,
3. 클립 신원(어떤 클립인지)으로 외운 답을 꺼내 쓰지 않고,
4. 사람과 똑같이 그 세션 화면에 뜨는 "가림 영상"만 실시간으로 보고 손가락 움직임을 추정

하는 조건을 코드로 강제한다. `blind.py`/`blind2.py`는 가림 영상 픽셀(원 밖 피부)만
읽으며 클립마다 동일한 계산을 쓴다(신원 비의존). `vlm.js`의 `blind`/`blind2` 분기는
`SEEN`(손으로 읽은 답 표)과 `pre_*.json`(비가림 랜드마크)을 **참조하지 않는다**.

## 실행 순서(로컬)

```
# 서버: ANSWERS_DIR에 8개 *_landmarks.json을 두고
node server/index.cjs 8801

# 블라인드 신호 생성(가림 mp4만 입력)
python3 blind.py  custom01 ... custom08     # blind_*.json
python3 blind2.py custom01 ... custom08     # b2_*.json

# 공격
node vlm.js 60 blind      http://localhost:8801
node vlm.js 60 blind2     http://localhost:8801
node vlm.js 60 static     http://localhost:8801   # 대조: 아무것도 안 봄
```

배포판 대상은 `base`에 `https://handcaptcha.onrender.com`을 넣는다.
