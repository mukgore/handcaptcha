"""Shared helpers for the attack scripts. Deliberately stdlib-only
(urllib, not requests) so these scripts run with nothing but a bare Python
3 interpreter -- no environment setup beyond what's needed for the
MediaPipe/HaMeR-based scripts, which document their extra requirements
separately.
"""
import json
import os
import urllib.request
import urllib.error
from pathlib import Path

REPO_ROOT = Path(__file__).parent.parent
# Ground truth used to live at REPO_ROOT (the public handcaptcha tree) --
# see docs/security_remediation_2026-12-17.md's "공개 저장소 노출" section.
# It now lives in the separate PRIVATE repo github.com/mukgore/
# handcaptcha-answers. These test/attack scripts need a local clone of it to
# keep functioning as white-box harnesses; a real external attacker without
# that private access gets nothing (confirmed by attack_circle_lookup.py
# when ANSWERS_DIR isn't set and no sibling clone exists).
ANSWERS_DIR = Path(os.environ.get("ANSWERS_DIR", REPO_ROOT.parent / "handcaptcha-answers"))


def post(base_url, path, body, timeout=5.0):
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        base_url + path, data=data,
        headers={"Content-Type": "application/json"}, method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))


def get(base_url, path, timeout=5.0):
    req = urllib.request.Request(base_url + path, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
