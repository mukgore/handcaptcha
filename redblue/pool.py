"""라운드용 동작 목록. 보류 동작/공격은 마지막 평가 전까지 꺼낼 수 없다."""
import json
from pathlib import Path

CONFIG = json.loads((Path(__file__).parent / "holdout.json").read_text(encoding="utf8"))


def motions(final=False):
    return CONFIG["holdout_motions"] if final else CONFIG["dev_motions"]


def check(name, final=False):
    """영상, 좌표, 생성 패턴, 공격을 열기 전에 호출한다."""
    held = [*CONFIG["holdout_motions"]["recorded"], *CONFIG["holdout_motions"]["generated"],
            CONFIG["holdout_attack"]["id"]]
    if name in held and not final:
        raise PermissionError(f"{name}: 보류 항목. 3라운드 뒤 마지막 평가에서만 사용")
    return name


if __name__ == "__main__":
    dev, held = motions(), motions(final=True)
    for kind in ("recorded", "generated"):
        assert not set(dev[kind]) & set(held[kind])
        for name in dev[kind]:
            check(name)
        for name in held[kind]:
            try:
                check(name)
            except PermissionError:
                continue
            raise AssertionError(name)
    print("보류 목록 확인 OK")
