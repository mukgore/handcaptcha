# 손끝 추가 가림(B안) 시험판

`security/server-side-verification`(커밋 11c92d3)의 복사본이다. 원래 사이트와 브랜치는 바꾸지 않았다. 채점과 화면은 같고 아래만 다르다.

- 제시 영상: 원에 더해 손끝 2개가 지나는 방향을 검게 덮은 사본(`videos_occlusion_b/`). 만드는 코드는 `experiments/occlusion_b_make.py`.
- 영상 6개만 쓴다. custom03과 custom08은 레드팀 최종 평가용으로 떼어 두었다.

알아 둘 점
- 원만 덮은 같은 영상이 이 공개 저장소와 원래 사이트에 그대로 있다. 이 시험판은 화면을 체험하는 용도이고, 보안 효과를 보여 주지 않는다.
- 덮인 손가락까지 맞춰야 하므로 사람에게 더 어려울 수 있다. 사람 실험은 하지 않았다.

Render: 브랜치 `demo/occlusion-b`, 빌드 `node server/fetch_answers.cjs`, 시작 `node server/index.cjs`, 환경 변수 `ANSWERS_REPO_TOKEN`(정답 저장소 읽기 토큰).
