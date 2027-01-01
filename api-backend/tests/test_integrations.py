from __future__ import annotations

import base64
import hashlib
import os
from typing import Any

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.action_executor import FailedExecutor, ResendExecutor, WebhookExecutor
from app.integrations import (
    AAD,
    claim_action_delivery,
    decrypt_secret,
    finish_action_delivery,
    resolve_organization_executor,
    update_integration_outcome,
)


def _node_compatible_ciphertext(material: str, plaintext: str) -> str:
    key = hashlib.sha256(material.encode("utf-8")).digest()
    iv = os.urandom(12)
    combined = AESGCM(key).encrypt(iv, plaintext.encode("utf-8"), AAD)
    data, tag = combined[:-16], combined[-16:]
    encode = lambda raw: base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    return f"v1.{encode(iv)}.{encode(tag)}.{encode(data)}"


def test_decrypt_secret_reads_next_js_aes_gcm_envelope(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("INTEGRATIONS_ENCRYPTION_KEY", "integration-key-material-that-is-long-enough")
    payload = _node_compatible_ciphertext("integration-key-material-that-is-long-enough", "whsec_super_secret_value")
    assert decrypt_secret(payload) == "whsec_super_secret_value"
    assert decrypt_secret("v1.tampered.value.here") is None
    assert decrypt_secret(None) is None


class FakeIntegrationConnection:
    def __init__(self, row: dict[str, Any] | None = None) -> None:
        self.row = row
        self.executed: list[tuple[str, tuple[Any, ...]]] = []

    async def fetchrow(self, query: str, *args: Any) -> Any:
        if "FROM public.integrations" in query:
            return self.row
        if "FROM public.action_deliveries" in query:
            return {"id": "existing-delivery", "status": "sent", "provider_message_id": "re_123", "error_code": None, "error_message": None}
        raise AssertionError(f"Unexpected query: {query}")

    async def fetchval(self, query: str, *args: Any) -> Any:
        if "INSERT INTO public.action_deliveries" in query:
            return None
        raise AssertionError(f"Unexpected query: {query}")

    async def execute(self, query: str, *args: Any) -> str:
        self.executed.append((query, args))
        return "OK"


@pytest.mark.asyncio
async def test_enabled_resend_integration_uses_workspace_sender_and_stored_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("INTEGRATIONS_ENCRYPTION_KEY", "integration-key-material-that-is-long-enough")
    monkeypatch.setenv("RESEND_API_KEY", "re_env_key")
    stored = _node_compatible_ciphertext("integration-key-material-that-is-long-enough", "re_workspace_key")
    connection = FakeIntegrationConnection(
        {
            "id": "11111111-1111-1111-1111-111111111111",
            "provider": "resend",
            "config": {"fromEmail": "support@acme.test", "fromName": "Acme Support"},
            "secret_ciphertext": stored,
        }
    )
    resolved = await resolve_organization_executor(connection, "22222222-2222-2222-2222-222222222222")
    assert resolved is not None
    assert resolved.mode == "resend"
    assert resolved.integration_id == "11111111-1111-1111-1111-111111111111"
    assert isinstance(resolved.executor, ResendExecutor)
    assert resolved.executor.api_key == "re_workspace_key"
    assert resolved.executor.from_email == "support@acme.test"
    assert resolved.executor.from_name == "Acme Support"


@pytest.mark.asyncio
async def test_enabled_webhook_integration_is_built_from_config_or_fails_closed() -> None:
    good = FakeIntegrationConnection(
        {
            "id": "33333333-3333-3333-3333-333333333333",
            "provider": "webhook",
            "config": {"url": "https://hooks.example.com/resolveops", "timeoutSeconds": 12},
            "secret_ciphertext": None,
        }
    )
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("ACTION_EXECUTOR_WEBHOOK_SECRET", "w" * 32)
        resolved = await resolve_organization_executor(good, "org")
    assert resolved is not None and isinstance(resolved.executor, WebhookExecutor)
    assert resolved.executor.timeout_seconds == 12.0

    bad = FakeIntegrationConnection(
        {
            "id": "44444444-4444-4444-4444-444444444444",
            "provider": "webhook",
            "config": {"url": ""},
            "secret_ciphertext": None,
        }
    )
    with pytest.MonkeyPatch.context() as patch:
        patch.delenv("ACTION_EXECUTOR_WEBHOOK_SECRET", raising=False)
        fails = await resolve_organization_executor(bad, "org")
    assert fails is not None and isinstance(fails.executor, FailedExecutor)


@pytest.mark.asyncio
async def test_no_enabled_integration_falls_back_to_environment_executor() -> None:
    connection = FakeIntegrationConnection(None)
    assert await resolve_organization_executor(connection, "org") is None


@pytest.mark.asyncio
async def test_delivery_claim_returns_existing_row_for_duplicate_idempotency_key() -> None:
    connection = FakeIntegrationConnection()
    delivery_id, existing = await claim_action_delivery(
        connection,
        organization_id="org",
        ticket_id="ticket",
        integration_id="integration",
        provider="resend",
        idempotency_key="same-key",
        recipient="customer@example.com",
        subject="Re: Help",
    )
    assert delivery_id is None
    assert existing is not None and existing["status"] == "sent" and existing["provider_message_id"] == "re_123"


@pytest.mark.asyncio
async def test_delivery_and_integration_status_updates_use_scoped_queries() -> None:
    connection = FakeIntegrationConnection()
    await finish_action_delivery(
        connection,
        organization_id="org",
        delivery_id="delivery",
        status="sent",
        provider_message_id="re_123",
    )
    await update_integration_outcome(
        connection,
        organization_id="org",
        integration_id="integration",
        status="active",
        message="Delivered.",
    )
    assert "UPDATE public.action_deliveries" in connection.executed[0][0]
    assert "status = 'pending'" in connection.executed[0][0]
    assert connection.executed[0][1][1] == "org"
    assert connection.executed[1][1][1] == "org"
    assert connection.executed[1][1][2] == "active"
