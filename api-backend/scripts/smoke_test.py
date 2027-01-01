#!/usr/bin/env python3
"""Smoke-test a deployed ResolveOps API using a disposable pending ticket."""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
import uuid


API_URL = os.environ.get("API_URL", "").rstrip("/")
OPERATOR_TOKEN = os.environ.get("OPERATOR_TOKEN", "")
NON_OPERATOR_TOKEN = os.environ.get("NON_OPERATOR_TOKEN", "")
TICKET_ID = os.environ.get("PENDING_TICKET_ID", "")


def request(path: str, *, token: str | None = None, method: str = "GET", body: dict | None = None, key: str | None = None):
    headers = {"Accept": "application/json"}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if key:
        headers["Idempotency-Key"] = key
    req = urllib.request.Request(f"{API_URL}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        raw = error.read()
        try:
            payload = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            payload = None
        return error.code, payload


def check(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)
    print(f"PASS {message}")


def main() -> int:
    missing = [name for name, value in (("API_URL", API_URL), ("OPERATOR_TOKEN", OPERATOR_TOKEN), ("NON_OPERATOR_TOKEN", NON_OPERATOR_TOKEN), ("PENDING_TICKET_ID", TICKET_ID)) if not value]
    if missing:
        print("Missing required environment variables: " + ", ".join(missing), file=sys.stderr)
        return 2

    status, health = request("/healthz")
    check(status == 200 and isinstance(health, dict) and health.get("status") == "ok", "GET /healthz is healthy")

    status, _ = request("/audit-log")
    check(status == 401, "protected audit endpoint rejects missing credentials (401)")

    status, _ = request("/audit-log", token=NON_OPERATOR_TOKEN)
    check(status == 403, "protected audit endpoint rejects non-operator credentials (403)")

    key = "resolveops-smoke-" + str(uuid.uuid4())
    body = {"action": "smoke_test_noop", "reply": "Smoke test approval; receiver must treat this as a no-op."}
    endpoint = f"/tickets/{TICKET_ID}/approve"
    first_status, first = request(endpoint, token=OPERATOR_TOKEN, method="POST", body=body, key=key)
    check(first_status == 200 and isinstance(first, dict) and first.get("decisionId"), "operator can approve the configured pending ticket")
    second_status, second = request(endpoint, token=OPERATOR_TOKEN, method="POST", body=body, key=key)
    check(second_status == 200 and second.get("decisionId") == first.get("decisionId"), "approval retry replays the same decision")
    check(second.get("executionStatus") in {"dispatched", "succeeded", "failed"}, "approval response includes a persisted execution status")

    status, events = request("/audit-log", token=OPERATOR_TOKEN)
    check(status == 200 and isinstance(events, list), "operator can read persisted audit events")
    decision_id = first["decisionId"]
    persisted = [event for event in events if str(event.get("payload", {}).get("decision_id", "")) == decision_id and str(event.get("eventType", "")).startswith("execution_")]
    check(bool(persisted), "executor dispatch outcome is persisted in the audit log")
    print("Smoke test completed. Use a disposable ticket and a receiver configured to safely deduplicate Idempotency-Key.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, RuntimeError, TimeoutError) as exc:
        print(f"FAIL {exc}", file=sys.stderr)
        raise SystemExit(1)
