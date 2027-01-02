# dot_video — 점/원 가림 영상 실험

`docs/static_photo_defense/dot_occlusion.md`의 공격·측정 코드. 블라인드 조건
(정답 영상·좌표·클립별 답 없이, 그 세션에서 열린 가림 영상만 본다)에서 숨은
손동작을 복원해 서버 로컬 복사본에 제출한다. **배포 사이트가 아니라, 코드가 같은
로컬 복사본에만 쓴다.**

## 실행

```bash
# VARIANT 24/25/26/27 = 원 2개+완전가림(점 있음/없음, 0.8/0.5초), 28 = 지금 배포본
# MODE trick(가장 셈) | natural | lag
bash run.sh <repo> <ANSWERS_DIR> <repo밖_작업폴더> 24 60 trick
```

작업 폴더는 반드시 저장소 밖이어야 한다. 손 영역 마스크·좌표가 생성되고, 이는
개인정보라 저장소에 넣지 않는다.

## 파일

| 파일 | 역할 |
|---|---|
| `run.sh` | 전 과정 |
| `gen.py` | 점 가림 영상 생성 |
| `occ.py`, `occ_prep.py` | 원 2개+완전 가림 영상 생성과 블라인드 복원 |
| `orig_prep.py` | 지금 배포본 영상(28번) 복원 |
| `adv.py`, `adv2.py`, `decode.py` | 점 흐름에서 손/배경 가르기 |
| `geo4.py` | **주 공격**: 일반 손 모형 맞추기 |
| `solve_paths.py` | 모든 세션 경로의 손 모형을 미리 풂(공격이 기다리지 않게) |
| `summary.py` | 통과 수와 어떤 움직임 한계에 걸렸는지 |
| `geo2.py`, `dot_attack.py` | 점만 쓰는 초기 버전(6~23)용 옛 공격 |
| `prep_dots.py`, `decode_dots.py` | 점만 쓰는 버전의 구간 생성·복원 |
| `mask.py`, `leak.py` | 손 영역 생성(비공개), 드러난 원이 주는 단서 측정 |

MODE `trick`은 `hand_check.cjs`가 보는 엄지 뿌리 관절(점 1)을 `motion_gate.cjs`가
쓰지 않는 허점을 이용한다. 자세한 결과는 위 문서를 본다.
