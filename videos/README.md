# 손 영상

| 폴더 | 내용 | 사용하는 곳 |
|---|---|---|
| `pool/` | 현재 문제 영상 `custom01`~`custom08`(1440×1440)과 영상별 랜드마크 JSON | `pool_manifest.json`을 읽는 `hand_captcha_prod.html`, `experiments/` |
| `early/` | 초기 실험 영상 18개(720×720)와 원본 영상 기준 랜드마크 `landmarks_base.json` | `experiment.html`, `handtest.html`, `0329_handtest.html`, `hand_captcha_v2.html`, `hand_captcha_ab.html` |
| `archive/` | 왼손 1번 동작의 실험 결과 묶음(원본·가림 영상, 데이터) | 없음(보관용) |

`early/` 파일 이름은 `{손}{동작 번호}_level{가림 단계}_{관절}.mp4` 형식입니다. `l`은 왼손, `r`은 오른손입니다.

새 문제 영상은 `pool/`에 넣고, 루트의 `pool_manifest.json`에 `videos/pool/…` 경로로 적습니다.
