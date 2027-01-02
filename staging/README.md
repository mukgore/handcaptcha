# 촬영 진위 검사 — enforce 스테이징 데모 (staging defense-demo)

라이브 캡차(handcaptcha.onrender.com, security 브랜치)와 **분리된** 독립 서비스. 새 방어 모듈을
**차단(enforce)** 모드로 통합해 실제로 돌려보는 데모다. 비공개 답안 풀이 필요 없다(의존성 無).

- `serve.cjs` — 의존성 없는 HTTP 서버(PORT 기본 10000). 엔드포인트: `/`(데모 페이지),
  `/api/selftest`(합성 공격 매트릭스), `/api/challenge`, `/api/enroll`(PRNU 등록), `/api/verify`(enforce 판정), `/api/webauthn/*`(패스키 기기 도장 등록·증명).
- `capture_check.cjs` — ① 서버측 실시간 빛 반사 + ④ 센서노이즈 존재/PRNU 일관(손-피부 패치).
- `prnu_enroll.cjs` — ④ 카메라 PRNU 등록·대조(PCE).
- `attest.cjs` — ④ 기기 증명(App Attest/Play Integrity/WebAuthn는 verifySig 주입; 웹은 advisory).
- `vcam_detect.cjs` — ③ 가상카메라 이름·열거 탐지.
- `webauthn.cjs` — 의존성 없는 최소 WebAuthn(패스키) 검증기: CBOR 디코드 + ES256 서명검증. 기기 바인딩("이 기기" 증명)을 웹에서 실제로 시연. 인증서 체인(App Attest/Play Integrity) 검증은 미포함(기기 바인딩까지).
- `selftest.cjs` — 합성 3층(L0 내용 → L1 +PRNU등록 → L2 +증명) 공격 매트릭스.
- `public/index.html` — 웹캠 데모(등록→빛 챌린지 검증) + 자가검증 버튼.

enforce 범위: 빛 반사·센서노이즈·PRNU 일관·가상캠은 항상 enforce; 카메라 등록대조는 등록 시 enforce;
기기 증명은 토큰 있으면 enforce, 없으면(웹) advisory(앱에서 enforce). 임계값은 합성 기준 — 실제
웹캠 배포 전 재보정 필요. 설계·실험: `docs/capture_2027-01-01.md`, `docs/attestation_2027-01-02.md`.

## 실행
```
PORT=8080 node staging/serve.cjs
```
