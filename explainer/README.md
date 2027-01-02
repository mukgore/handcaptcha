# 핸드캡차 공격·방어 설명 페이지 (explainer)

기존 Render 배포(영상/오디오/가림 캡차 **서버**)와 달리, 이것은 **설명·교육용 정적 페이지**다.
핸드캡차에 대한 공격(영상 암기, 블라인드, 스무고개 매칭-오라클)과 방어를 전문 지식 없이도
읽을 수 있게 풀어 설명한다. 본문은 중학생 역할 리뷰어가 글만 보고 95% 이해할 때까지 다듬었다.

- `public/index.html` — 공격·방어 설명 페이지(웹·인쇄 공용 CSS).
- `public/passive.html` — 후속편: 수동 검사를 최대한 보완(‘자로 그은 선은 가짜’ 미세움직임 바닥) + 공격 실험 설명 페이지.
- `public/liveness.html` — 후속편: 라이브니스 보완(‘무궁화 꽃이 피었습니다’ 멈춤 검사) 설명 페이지.
- `public/injection.html` — 후속편: 가상 카메라 주입(‘가짜 창문’) 대응 조사 설명 페이지.
- `public/capture.html` — 후속편: 촬영 진위 검사(③④⑤) 구현·주입 공격 실험(‘만들어서 때려봤다’) 설명 페이지.
- `public/recalibration.html` — 후속편: 실제 웹캠 재보정(‘진짜로 해봤다’) — 웹에서 믿을 수 있는 검사만 판정에 쓰게 된 과정 설명 페이지. (실험 기록: `docs/recalibration_2027-01-02.md`, 데모 서비스: `staging/`.)
- `public/stamp.html` — 후속편: 기기·카메라 증명(‘진짜 카메라 도장은 어떻게 받나 — 빼낼 수 없는 열쇠’) — WebAuthn/App Attest/Play Integrity 원리·과정 설명 페이지. (실제 WebAuthn 데모: `staging/webauthn.cjs`.)
- `public/figures/` — 그림(개요도, 입력 영상, 블라인드, 손 모델, 화면 등).
- `public/handcaptcha_easy_explain.pdf` / `public/handcaptcha_passive_explain.pdf` / `public/handcaptcha_liveness_explain.pdf` / `public/handcaptcha_injection_explain.pdf` / `public/handcaptcha_capture_explain.pdf` / `public/handcaptcha_recalibration_explain.pdf` / `public/handcaptcha_stamp_explain.pdf` — 일곱 설명의 인쇄용 PDF(Chromium `print`로 렌더).
- `serve.cjs` — 의존성 없는 정적 파일 서버. `PORT`(기본 10000)에서 `public/`을 서빙.

## 로컬 실행
```
PORT=8080 node explainer/serve.cjs
```

## 배포 (Render)
- Type: Web Service (Node), Branch: `claude/gallant-hypatia-6x8cz6`
- Build: `node --version` · Start: `node explainer/serve.cjs`

소스 텍스트와 생성물은 `docs/explainer/`에도 보관한다.
