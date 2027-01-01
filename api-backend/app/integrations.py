from __future__ import annotations

import base64
import hashlib
import json
import os
from dataclasses import dataclass
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .action_executor import (
    ActionExecutor,
    FailedExecutor,
    ResendExecutor,
    WebhookExecutor,
    resend_env_config,
)

AAD = b"resolveops.integration.secret.v1"


def _encryption_key() -> bytes | None:
    # Matches src/lib/server/crypto.ts: a dedicated key is preferred, with the
    # Clerk server secret as the same fallback used by the Next.js runtime.
    material = (
        os.environ.get("INTEGRATIONS_ENCRYPTION_KEY")
        or os.environ.get("CLERK_SECRET_KEY")
        or os.environ.get("CLERK_SECRET_KEY_2")
        or ""
    )
    if len(material) < 32:
        return None
    return hashlib.sha256(material.encode("utf-8")).digest()


def decrypt_secret(payload: str | None) -> str | None:
    if not payload or not isinstance(payload, str) or not payload.startswith("v1."):
        return None
    key = _encryption_key()
    if key is None:
        return None
    try:
        version, iv_part, tag_part, data_part = payload.split(".", 3)
        if version != "v1":
            return None
        iv = base64.urlsafe_b64decode(iv_part + "=" * (-len(iv_part) % 4))
        tag = base64.urlsafe_b64decode(tag_part + "=" * (-len(tag_part) % 4))
        data = base64.urlsafe_b64decode(data_part + "=" * (-len(data_part) % 4))
        return AESGCM(key).decrypt(iv, data + tag, AAD).decode("utf-8")
    except Exception:
        return None


@dataclass
class ResolvedExecutor:
    executor: ActionExecutor
    mode: str
    integration_id: str | None


def _config_dict(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, dict) else {}
        except json.JSONDecodeError:
            return {}
    return {}


def _timeout_seconds(config: dict[str, Any]) -> float:
    raw = config.get("timeoutSeconds")
    if isinstance(raw, (int, float)) and 1 <= float(raw) <= 30:
        return float(raw)
    try:
        env = float(os.environ.get("ACTION_EXECUTOR_TIMEOUT_SECONDS", "10"))
        return env if 1 <= env <= 30 else 10.0
    except ValueError:
        return 10.0


async def resolve_organization_executor(connection: Any, organization_id: str) -> ResolvedExecutor | None:
    """Selects a workspace's enabled integration. Stored secrets are decrypted
    server-side; non-secret settings come from the integration config with
    environment variables as fallbacks."""
    row = await connection.fetchrow(
        """SELECT id, provider, config, secret_ciphertext
           FROM public.integrations
           WHERE organization_id = $1::uuid AND enabled = true
           ORDER BY CASE provider WHEN 'resend' THEN 0 ELSE 1 END
           LIMIT 1""",
        organization_id,
    )
    if not row:
        return None
    integration_id = str(row["id"])
    provider = row["provider"]
    config = _config_dict(row["config"])
    if provider == "resend":
        env_api_key, env_from_email, env_from_name = resend_env_config()
        api_key = (decrypt_secret(row["secret_ciphertext"]) or "").strip() or env_api_key
        config_from_email = str(config.get("fromEmail") or "").strip()
        config_from_name = str(config.get("fromName") or "").strip()
        from_email = config_from_email or env_from_email
        from_name = config_from_name or ("" if config_from_email else env_from_name)
        return ResolvedExecutor(
            ResendExecutor(api_key, from_email, from_name, _timeout_seconds(config)),
            "resend",
            integration_id,
        )
    if provider == "webhook":
        url = str(config.get("url") or "").strip()
        secret = decrypt_secret(row["secret_ciphertext"]) or os.environ.get("ACTION_EXECUTOR_WEBHOOK_SECRET", "")
        try:
            executor: ActionExecutor = WebhookExecutor(url, secret, _timeout_seconds(config))
        except RuntimeError as error:
            executor = FailedExecutor("webhook", "webhook_not_configured", str(error))
        return ResolvedExecutor(executor, "webhook", integration_id)
    return None


async def claim_action_delivery(
    connection: Any,
    *,
    organization_id: str,
    ticket_id: str,
    integration_id: str | None,
    provider: str,
    idempotency_key: str,
    recipient: str,
    subject: str,
) -> tuple[str | None, dict[str, Any] | None]:
    """Persists `pending` before dispatch. Returns (new_id, None) for the caller
    that owns the delivery, or (None, existing_row) when the idempotency key was
    already used so retries never send a duplicate message."""
    inserted_id = await connection.fetchval(
        """INSERT INTO public.action_deliveries
             (organization_id, ticket_id, integration_id, provider, idempotency_key, status, recipient, subject)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, 'pending', $6, $7)
           ON CONFLICT (organization_id, idempotency_key) DO NOTHING
           RETURNING id""",
        organization_id, ticket_id, integration_id, provider, idempotency_key, recipient[:254], subject[:240],
    )
    if inserted_id:
        return str(inserted_id), None
    existing = await connection.fetchrow(
        """SELECT id, status, provider_message_id, error_code, error_message
           FROM public.action_deliveries
           WHERE organization_id = $1::uuid AND idempotency_key = $2 LIMIT 1""",
        organization_id, idempotency_key,
    )
    return None, dict(existing) if existing else None


async def finish_action_delivery(
    connection: Any,
    *,
    organization_id: str,
    delivery_id: str,
    status: str,
    provider_message_id: str | None = None,
    error_code: str | None = None,
    error_message: str | None = None,
) -> None:
    await connection.execute(
        """UPDATE public.action_deliveries
           SET status = $3, provider_message_id = $4, error_code = $5, error_message = $6, updated_at = now()
           WHERE id = $1::uuid AND organization_id = $2::uuid AND status = 'pending'""",
        delivery_id,
        organization_id,
        status,
        provider_message_id,
        error_code,
        (error_message or "")[:500] or None,
    )


async def update_integration_outcome(
    connection: Any,
    *,
    organization_id: str,
    integration_id: str | None,
    status: str,
    message: str,
) -> None:
    if not integration_id:
        return
    await connection.execute(
        """UPDATE public.integrations
           SET last_status = $3, last_message = $4, last_checked_at = now(), updated_at = now()
           WHERE id = $1::uuid AND organization_id = $2::uuid""",
        integration_id,
        organization_id,
        status,
        message[:300],
    )
