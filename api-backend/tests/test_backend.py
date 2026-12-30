from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from typing import Any

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.idempotency import execute_idempotently
from app.inference import load_model
from app.main import _append_audit, create_app


class FakeIdempotencyConnection:
    def __init__(self) -> None:
        self.rows: dict[tuple[str, str, str], dict[str, Any]] = {}
        self.audit_rows: list[tuple[tuple[Any, ...], str]] = []

    async def fetchrow(self, query: str, *args: Any) -> Any:
        if query.lstrip().startswith("INSERT INTO idempotency_keys"):
            key = (args[1], args[2], args[3])
            if key in self.rows:
                return None
            self.rows[key] = {"request_hash": args[4], "response_json": None}
            return {"idempotency_key": args[1]}
        if "FROM idempotency_keys" in query:
            return self.rows.get((args[0], args[1], args[2]))
        raise AssertionError(f"Unexpected query: {query}")

    async def execute(self, query: str, *args: Any) -> str:
        if "UPDATE idempotency_keys" in query:
            self.rows[(args[0], args[1], args[2])]["response_json"] = json.loads(args[3])
        elif "INSERT INTO public.audit_logs" in query:
            self.audit_rows.append((args, query))
        else:
            raise AssertionError(f"Unexpected query: {query}")
        return "OK"


@pytest.mark.asyncio
async def test_idempotent_retry_replays_without_duplicate_side_effects() -> None:
    connection = FakeIdempotencyConnection()
    calls = 0

    async def operation() -> dict[str, Any]:
        nonlocal calls
        calls += 1
        connection.audit_rows.append((("actor-1",), "audit"))
        return {"id": "RSL-123", "status": "APPROVED"}

    args = {"organization_id": "org-123", "key": "retry-key-123", "endpoint_scope": "POST:/tickets/RSL-123/approve", "actor_id": "user_123", "payload": {"reply": "approved"}, "operation": operation}
    first = await execute_idempotently(connection, **args)
    second = await execute_idempotently(connection, **args)

    assert first == second == {"id": "RSL-123", "status": "APPROVED"}
    assert calls == 1
    assert len(connection.audit_rows) == 1


@pytest.mark.asyncio
async def test_idempotency_key_cannot_be_reused_for_a_different_payload() -> None:
    connection = FakeIdempotencyConnection()

    async def operation() -> dict[str, Any]:
        return {"id": "RSL-123", "status": "REJECTED"}

    base = {"organization_id": "org-123", "key": "retry-key-456", "endpoint_scope": "POST:/tickets/RSL-123/reject", "actor_id": "user_123", "operation": operation}
    await execute_idempotently(connection, payload={"reply": "first"}, **base)
    with pytest.raises(HTTPException) as error:
        await execute_idempotently(connection, payload={"reply": "changed"}, **base)
    assert error.value.status_code == 409


@pytest.mark.asyncio
async def test_audit_writer_creates_one_append_only_log_row() -> None:
    connection = FakeIdempotencyConnection()
    await _append_audit(
        connection, organization_id="00000000-0000-0000-0000-0000000000aa",
        actor_id="user_123", action="approve", ticket_id="00000000-0000-0000-0000-000000000001",
        previous_state="PENDING_APPROVAL", next_state="EXECUTED", idempotency_key="audit-key-123",
        payload={"action": "issue_refund"},
    )
    assert len(connection.audit_rows) == 1
    args, query = connection.audit_rows[0]
    assert "INSERT INTO public.audit_logs" in query
    assert args[0] == "00000000-0000-0000-0000-0000000000aa"
    assert args[1] == "user_123"
    assert args[2] == "approve"
    assert args[5] == "EXECUTED"
    assert json.loads(args[7]) == {"action": "issue_refund"}


def test_protected_write_rejects_missing_bearer_token_with_401() -> None:
    app = create_app(database_pool=object(), inference_model=load_model(None))
    with TestClient(app) as client:
        response = client.post("/tickets/RSL-1/approve", json={"action": "review"}, headers={"Idempotency-Key": "auth-test-123"})
    assert response.status_code == 401
    assert response.json()["error"] == "A Clerk bearer token is required."


def test_authenticated_non_operator_is_rejected_with_403() -> None:
    app = create_app(database_pool=object(), inference_model=load_model(None))

    def reject_operator(token: str) -> None:
        raise HTTPException(status_code=403, detail="This Clerk user is not authorized to operate ResolveOps.")

    app.state.token_verifier = reject_operator
    with TestClient(app) as client:
        response = client.post("/tickets/RSL-1/approve", json={"action": "review"}, headers={"Authorization": "Bearer verified-but-not-operator", "Idempotency-Key": "auth-test-456"})
    assert response.status_code == 403
    assert "not authorized" in response.json()["error"]


@pytest.mark.parametrize(
    "path",
    ["/tickets", "/tickets/RSL-1", "/tickets/RSL-1/trace", "/audit-log", "/metrics"],
)
def test_sensitive_reads_reject_missing_bearer_token(path: str) -> None:
    app = create_app(database_pool=object(), inference_model=load_model(None))
    with TestClient(app) as client:
        response = client.get(path)
    assert response.status_code == 401
    assert response.json()["error"] == "A Clerk bearer token is required."


def test_ticket_create_contract_rejects_unexpected_fields_and_bad_email() -> None:
    from app.contracts import TicketCreate

    with pytest.raises(ValueError):
        TicketCreate(name="Operator", email="not-an-email", subject="Help", body="Details")
    with pytest.raises(ValueError):
        TicketCreate(name="Operator", email="person@example.com", subject="Help", body="Details", is_admin=True)


def test_json_codec_does_not_double_encode_serialized_payloads() -> None:
    from app.database import _encode_json

    assert _encode_json('{"action":"approve"}') == '{"action":"approve"}'
    assert json.loads(_encode_json({"action": "approve"})) == {"action": "approve"}


def test_openapi_contains_requested_ticket_and_approval_contract() -> None:
    app = create_app(database_pool=object(), inference_model=load_model(None))
    paths = app.openapi()["paths"]
    assert "get" in paths["/tickets"]
    assert "/tickets/{ticket_id}" in paths
    assert "/tickets/{ticket_id}/trace" in paths
    assert "/tickets/{ticket_id}/submit-for-review" in paths
    assert "/tickets/{ticket_id}/approve" in paths
    assert "/tickets/{ticket_id}/execute" in paths
    assert "/tickets/{ticket_id}/reject" in paths
    assert "/tickets/{ticket_id}/escalate" in paths
    assert "/public/intake/triage" in paths
    assert "/audit-log" in paths
    assert "/metrics" in paths
    security_schemes = app.openapi()["components"]["securitySchemes"]
    assert security_schemes["ClerkBearer"]["scheme"] == "bearer"


def test_state_machine_only_allows_explicit_transitions() -> None:
    from app.main import TRANSITIONS

    assert TRANSITIONS["submit_for_review"] == (("TRIAGED",), "PENDING_APPROVAL")
    assert TRANSITIONS["approve"] == (("PENDING_APPROVAL",), "APPROVED")
    assert TRANSITIONS["reject"][1] == "REJECTED"
    assert TRANSITIONS["escalate"][1] == "ESCALATED"
    assert "APPROVED" not in TRANSITIONS["approve"][0]


def test_public_intake_and_audit_sync_preserve_organization_ownership() -> None:
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    intake_source = (root / "src" / "lib" / "server" / "intake.ts").read_text(encoding="utf-8")
    base_migration_source = (
        root / "api-backend" / "migrations" / "001_resolveops_api.sql"
    ).read_text(encoding="utf-8")
    migration_source = (
        root / "api-backend" / "migrations" / "006_repair_audit_event_tenancy.sql"
    ).read_text(encoding="utf-8")

    assert "INSERT INTO public.tickets" in intake_source
    assert "organization_id, code," in intake_source
    assert "SELECT created.organization_id, created.id, 'public-support-intake'" in intake_source
    assert "table_name = 'audit_logs'" in base_migration_source
    assert "COALESCE(" in base_migration_source
    assert "e.organization_id" in base_migration_source
    assert "t.organization_id" in base_migration_source
    assert "WHERE slug = 'default'" in base_migration_source
    assert "LEFT JOIN public.tickets t ON t.id = e.ticket_id" in base_migration_source
    assert "COALESCE(NEW.organization_id, resolved_organization_id)" in migration_source
    assert "FROM public.tickets" in migration_source


def test_public_intake_triage_requires_signature(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FASTAPI_INTERNAL_SECRET", "a" * 40)
    app = create_app(database_pool=object(), inference_model=load_model(None))
    with TestClient(app) as client:
        response = client.post("/public/intake/triage", json={"ticketCode": "RSL-1", "organizationSlug": "default"})
    assert response.status_code == 401
    assert "signed internal request" in response.json()["error"]


def test_public_intake_triage_fails_closed_without_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FASTAPI_INTERNAL_SECRET", raising=False)
    monkeypatch.delenv("INTERNAL_API_SECRET", raising=False)
    app = create_app(database_pool=object(), inference_model=load_model(None))
    with TestClient(app) as client:
        response = client.post(
            "/public/intake/triage", content=b"{}",
            headers={"Content-Type": "application/json", "X-ResolveOps-Timestamp": "1700000000", "X-ResolveOps-Signature": "sha256=bad"},
        )
    assert response.status_code == 503
