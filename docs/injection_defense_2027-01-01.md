# 주입 공격(가상 카메라로 실제 사람 영상 입력) 대응 조사 (2027-01-01)

질문(조영준): 라이브니스를 탑재한 현재 보안 시스템이 잘 못 막는 **가상 카메라 등으로 실제 사람
영상을 주입**하는 공격을, 학계·업계는 어떻게 대응하는가.

이 문서는 조사·정리다(설계/배포 변경 아님). 우리 시스템의 빈 곳을 먼저 짚고, 문헌·업계 대응을
분류한 뒤, **좌표만 받는(프라이버시 우선) 우리 구조**에 무엇이 적용 가능/불가능한지 매핑한다.

---

## 1. 위협 모델: 제시 공격 vs 주입 공격

- **제시 공격(presentation attack, PAD/ISO 30107):** 카메라 '앞에' 사진·영상·마스크를 보여줌.
- **주입 공격(injection attack):** 카메라를 **건너뛰고** 데이터 스트림에 직접 영상을 밀어넣음.
  - 수단: **소프트웨어 가상 카메라**(OBS VirtualCam, ManyCam, DeepFaceLive 등), **하드웨어 가상
    카메라**(카메라-컴퓨터 사이에 끼우는 장치). NIST는 둘 다 '주입' 수단으로 분류한다.
  - 내용물: 딥페이크/합성뿐 아니라 **훔친 실제 사람 영상 그대로**도 가능 — 본 조사의 핵심.

업계 관측: iProov는 2024년 '네이티브 가상 카메라' 주입이 +2,665% 급증했다고 보고(벤더 수치,
독립검증 전). 즉 주입이 현재 원격 생체/라이브니스의 **주 위협 벡터**로 이동 중이다.

**핵심:** 주입은 '진짜 사람의 진짜 영상'을 그대로 흘려보낼 수 있어서, **픽셀·좌표가 진짜**다.
그래서 내용만 분석하는 검사로는 원리상 구분 불가(우리 §5.1 천장과 동일한 결론).

---

## 2. 현재 우리 시스템이 주입에 약한 정확한 이유

`server/camera_check.cjs` 3겹: ①이름(가상캠 이름, enforce) ②frozen(비트동일 프레임, enforce)
③light(무작위 화면색 → 손 피부 반사 상관, **advisory**, `CAMERA_LIGHT=enforce`라야 게이트).

- **이름/frozen/light 모두 '클라이언트가 보고'한 값.** 페이지 없이 API로 직접 치는 헤드리스
  공격자는 이름을 위장하고, frozen을 피하고, light 샘플(피부 RGB)까지 **지어낼 수 있다.**
  주석도 명시: "이건 페이지와 함께 쓴 가상캠만 막는다."
- **light가 유일한 실질 주입 방어인데 기본 advisory다.** 그리고 서버가 픽셀을 직접 보지 않고
  클라이언트가 계산해 보낸 샘플을 믿으므로, 순수 API 공격자에겐 무력.
- **좌표(21×2)만 받는 설계:** 프라이버시상 전체 프레임을 서버가 안 본다 → 아래 ②④(PRNU·텍스처)
  계열을 **지금 구조로는 쓸 수 없다.** (frozen용 작은 패치는 받지만 신원정보 최소.)

→ 결론: 훔친 실제 영상을 API로 주입하면 motion/hand/micro/fingerprint 전부 진짜라 통과하고,
카메라 검사도 클라이언트 보고라 위조된다. 이것이 빈 곳.

---

## 3. 학계·업계 대응 분류 (근거와 함께)

### A. 능동 조명 챌린지-응답 — **업계의 주 방어** ★
- 서버가 **무작위 색·타이밍** 빛을 화면에 띄우고, 그 빛이 **피부에 실시간 반사**되는지 확인.
  예고 불가 + 실시간이라 **미리 녹화/주입한 영상은 반사를 못 낸다.**
- iProov **Flashmark/Genuine Presence Assurance**가 대표. "주입·리플레이 영상은 이 조명을
  포착하지 못한다"가 원리. LiveScreen(INFOCOM 2020)은 피부 반사에 **공간+시간 검증**을 더해
  '지능형 플레이백'까지 방어.
- **우리 light 검사가 바로 이 계열** — 단 ①enforce 승격, ②서버가 픽셀에서 직접 반사 측정,
  ③지연 창 타이트하게(주입 파이프라인은 지연이 큼)로 강화해야 값을 한다.
- 한계(중요): Carta et al.(2022, *Video Injection Attacks on Remote Digital Identity*)는
  **주입이 '챌린지 기반 라이브니스 + 아티팩트 탐지'를 함께 우회**함을 보임 — 챌린지가
  예측 가능하거나 응답을 클라이언트가 지어낼 수 있으면 뚫린다. 그래서 *무작위성·실시간·
  서버측 측정·바인딩*이 전제.

### B. 가상 카메라 탐지(VCD)
- Kurmankhojayev et al.(2025, *Virtual camera detection: Catching video injection attacks*):
  **정품 세션 메타데이터로 ML 분류**해 주입 탐지. 실무 구현·평가가 핵심 기여.
- 고전적: 디바이스 열거, 드라이버 시그니처, **가상캠 이름 목록**(우리 ① 해당).
- 성격: **고양이-쥐 게임.** 네이티브/하드웨어 가상캠은 이름·드라이버를 위장 → 보조 방어.

### C. 센서 진위 / PRNU(촬영소자 지문)
- Hassani et al.(2022, *Compressed-PRNU Verification with Sub-Zones*): 각 프레임이 **등록된
  카메라의 고유 잡음패턴(PRNU)**을 담는지 검증. 주입/페이스스왑은 **그 카메라의 잡음이 없음**.
  압축 PRNU+서브존으로 실시간화. 명시: 이런 주입은 "라이브니스 특징을 유지해 전통적 안티스푸핑을
  통과"한다 — 우리 A3′와 동일 문제의 픽셀판 해법.
- 전제: **픽셀 + 기기 카메라 PRNU 등록 필요.** 우리 좌표전용 설계로는 불가(픽셀 샘플 추가 시만).
  주입된 영상이 '다른 진짜 카메라'로 찍혔어도 **등록된 이 기기 카메라의 PRNU가 아니라서** 걸림 →
  강력하나, 웹·범용·프라이버시 제약.

### D. 하드웨어/플랫폼 증명 — **가장 근본적 뿌리**
- PPAH(2026, *Privacy-Preserving Adaptive Hashing*): **WebAuthn 하드웨어 앵커 + 엣지 AI +
  적응형 해싱**의 제로트러스트로 실시간 딥페이크/가상캠 주입을 탐지·교란, **원본 미전송**으로
  프라이버시 보존. 우리 '좌표만 전송' 철학과 결이 같음.
- 앱이면 **Play Integrity(안드) / App Attest(iOS)**로 '진짜 기기·진짜 촬영경로' 증명; 웹이면
  WebAuthn 기기바인딩까지가 현실적 상한(카메라 경로 완전 증명은 어려움).
- 표준/인증: 주입은 ISO 30107(제시공격) 범위를 넘어 → **CEN TS 18099 / ETSI TS 119 461**가
  주입공격탐지(IAD)를 다룸, **Ingenium Biometrics** IAD 시험, **FIDO Alliance** 연계.

### E. 촬영 역학 side-channel (주로 모바일)
- Rantahalvari et al.(2026, *Selfie-Capture Dynamics*): 촬영 중 **기기 IMU/움직임 흔적**을 보조
  라이브니스로. 주입 영상은 **기기 실제 흔들림과 일관되지 않음.** (데이터셋 CanSelfie, 50Hz.)
- 응용: 손캡차라면 화면 타깃-손 반응의 **왕복 지연** 측정(주입 파이프라인 지연 노출)도 같은 계열.

### F. rPPG·텍스처·주파수 — **이 위협엔 한계** (명시)
- PPGSecure(2017), Web-PAD(2025) 등: 피부 맥박(rPPG)·텍스처·리플레이 아티팩트로 PAD.
- 그러나 **주입된 '실제 사람 영상'은 진짜 맥박·진짜 텍스처를 가짐** → 사진·아바타·마스크는
  막아도 **실제영상 주입은 통과.** 우리 micro-motion 바닥도 같은 이유로 이 위협엔 무력(실제
  영상은 미세움직임이 진짜). **이 위협에 rPPG/텍스처/미세움직임을 방어로 오판하면 안 됨.**

---

## 4. 우리 시스템(손동작·좌표전용)에 대한 권고 (우선순위)

현실적 목표: **완전 차단이 아니라 공격 비용을 '실시간 휴먼-인-더-루프 + 실시간 렌더링 + 촬영경로
위조'로 끌어올리는 것.** 적용 가능성 기준:

1. **[즉시·구조 내] 능동 조명 챌린지를 enforce로 승격 + 서버측 측정·바인딩** (A)
   - 실제 웹캠 분포로 오거부율 보정 후 `CAMERA_LIGHT=enforce`.
   - **서버가 frozen용으로 이미 받는 픽셀 패치를, 서버가 고른 손 좌표 위치에서** 받아 **반사 상관을
     서버에서 직접 계산**(클라 보고 숫자 신뢰 제거). 무작위 색·순서 + **지연 창 타이트**.
   - 효과: 미리 녹화/주입한 영상은 예고 없는 조명을 반사 못 함 → 실제영상 주입을 처음으로 실질 차단.
   - 한계: 순수 API 공격자가 '조명에 맞춰 픽셀을 실시간 합성'하면 뚫림 → 2·4로 보강.
2. **[구조 내] freeze 능동 챌린지 강화** (A/E)
   - 이미 만든 '멈춰' 챌린지를 **무작위 다단계 + 타이트 지연창**으로. 주입+사람개입이라도 반응지연이
     큼. 조명(1)과 **함께** 쓰면 공격자는 조명·동작 두 채널을 동시에 실시간 만족해야 함.
3. **[보조] 가상카메라 탐지 확장** (B): 이름목록·(네이티브 앱이면)디바이스 열거·드라이버. 단
   고양이-쥐, 보조로만.
4. **[근본, 플랫폼 필요] 촬영경로 증명** (C/D): 네이티브 앱 배포 시 **App Attest/Play Integrity +
   기기 카메라 PRNU 등록**으로 '이 기기·이 카메라' 프레임만 수용. 웹은 WebAuthn 기기바인딩까지가
   상한. 가장 강력한 뿌리지만 프라이버시·범용성·구현비용 큼.
5. **[모바일] 촬영 역학/왕복 지연 side-channel** (E): IMU-영상 일관성, 챌린지 왕복 지연 측정.
6. **[하지 말 것으로 기록] rPPG/텍스처/미세움직임을 '실제영상 주입' 방어로 과신 금지** (F).

### 좌표전용 설계와의 긴장
- 2·4(PRNU/텍스처/서버측 픽셀 반사)는 **서버가 픽셀을 일부라도 봐야** 가능 → 프라이버시 원칙과
  상충. 절충: **신원정보가 낮은 손-피부 소패치만** 조명 반사용으로 샘플(얼굴 아님), 구간암호화 유지.
- 픽셀을 전혀 안 보는 한, 주입된 실제 영상에 대한 방어의 상한은 **능동 챌린지의 실시간성·무작위성**
  뿐이며, 이는 '실시간 합성으로 챌린지를 맞추는' 최상위 공격에는 결국 뚫림(문헌 공통 결론).

---

## 5. 한 줄 결론
훔친 **실제 사람 영상**의 가상카메라 주입은 **내용 분석으로는 원리상 못 막는다**(픽셀·좌표가 진짜).
문헌·업계의 합의된 방어는 ①**무작위·실시간·서버측 능동 챌린지**(조명 Flashmark/LiveScreen + 동작
freeze)로 '미리 만든 스트림'을 떨어뜨리고, ②**촬영경로 무결성**(센서 PRNU·플랫폼 증명/WebAuthn)
으로 뿌리를 잠그는 **다층 방어**다. 우리 구조에서 당장 값을 내는 건 **능동 조명 검사의 enforce 승격
+ 서버측 측정 + freeze 결합**이고, 근본 차단은 **촬영경로 증명(앱/PRNU)**이 필요하다.

---

## 6. 참고문헌
- Kurmankhojayev, Shadrikov, Gordin (2025). *Virtual camera detection: Catching video injection attacks in remote biometric systems.* arXiv.
- Carta, Barral, El Mrabet et al. (2022). *Video Injection Attacks on Remote Digital Identity Verification Solution Using Face Recognition.*
- Carta (2024). *Biometric Data Injection Attacks on Facial Recognition used in Remote Identity Proofing solutions* (PhD thesis).
- Hassani, Malik, Diedrich (2022). *Efficiently Mitigating Face-Swap-Attacks: Compressed-PRNU Verification with Sub-Zones.* Technologies.
- Liu, Li, Xie et al. (2020). *LiveScreen: Video Chat Liveness Detection Leveraging Skin Reflection.* IEEE INFOCOM.
- Dighomanor (2026). *Privacy-Preserving Adaptive Hashing (PPAH)... Post-Verification Deepfake Injection Attacks.*
- Rantahalvari, Silven, Boulkenafet (2026). *Selfie-Capture Dynamics as an Auxiliary Signal Against Deepfakes and Injection Attacks.*
- Nowara, Sabharwal, Veeraraghavan (2017). *PPGSecure: Biometric Presentation Attack Detection Using Photoplethysmograms.* IEEE FG.
- S.S., Renie Jessica R, Chandrika (2025). *Web-PAD: ... Browser-Native Facial Liveness Detection.*
- 업계/표준: iProov Flashmark·Genuine Presence Assurance(및 iSOC); NIST IFPC 2025(가상카메라=주입); ABI Research(주입 증가); CEN TS 18099 / ETSI TS 119 461(IAD); Ingenium Biometrics; FIDO Alliance.
- 내부: `server/camera_check.cjs`, `docs/liveness_2027-01-01.md`, `docs/passive_2027-01-01.md`(§5 A3′ 천장), `docs/agentic_attack_test_2026-12-31.md` §5.1.
