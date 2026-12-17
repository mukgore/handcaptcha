"""Shared HTTP helpers for the attack scripts. Deliberately stdlib-only
(urllib, not requests) so these scripts run with nothing but a bare Python
3 interpreter -- no environment setup beyond what's needed for the
MediaPipe/HaMeR-based scripts, which document their extra requirements
separately.
"""
import json
import urllib.request
import urllib.error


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
