from __future__ import annotations

import hashlib
import hmac
import io
import json
from unittest.mock import patch
from urllib.error import HTTPError, URLError

import pytest

from app.action_executor import (
    DryRunExecutor,
    FailedExecutor,
    ResendExecutor,
    WebhookExecutor,
    build_executor,
)


@pytest.mark.asyncio
async def test_dry_run_executor_marks_simulated_success() -> None:
    result = await DryRunExecutor().execute({"action": "issue_refund"}, idempotency_key="decision-1")
    assert result.status == "succeeded"
    assert result.details == {"mode": "dry_run", "simulated": True, "action": "issue_refund"}
    assert result.details.get("provider_message_id") is None


def test_webhook_requires_secure_url_and_long_secret() -> None:
    with pytest.raises(RuntimeError, match="HTTPS"):
        WebhookExecutor("http://example.com/hook", "x" * 32)
    with pytest.raises(RuntimeError, match="32 UTF-8 bytes"):
        WebhookExecutor("https://example.com/hook", "short")
    with pytest.raises(RuntimeError, match="credentials"):
        WebhookExecutor("https://user:pass@example.com/hook", "x" * 32)


@pytest.mark.asyncio
async def test_webhook_signs_exact_payload_and_propagates_idempotency_key() -> None:
    secret = "s" * 32
    payload = {"event": "resolveops.action.approved", "action": "issue_refund"}
    expected_body = b'{"action":"issue_refund","event":"resolveops.action.approved"}'

    class Response:
        status = 202

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

    class Opener:
        def open(self, request, timeout):
            timestamp = request.get_header("X-resolveops-timestamp")
            signature = request.get_header("X-resolveops-signature")
            expected = hmac.new(secret.encode(), timestamp.encode() + b"." + expected_body, hashlib.sha256).hexdigest()
            assert request.data == expected_body
            assert request.get_header("Idempotency-key") == "stable-key-123"
            assert signature == f"sha256={expected}"
            assert timeout == 10
            return Response()

    with patch("app.action_executor.build_opener", return_value=Opener()):
        result = await WebhookExecutor("https://example.com/hook", secret).execute(payload, idempotency_key="stable-key-123")
    assert result.status == "succeeded"
    assert result.details == {
        "mode": "webhook",
        "provider": "webhook",
        "delivery_status": "sent",
        "delivered": True,
        "simulated": False,
        "dispatched": True,
        "http_status": 202,
        "acknowledged": True,
        "signed": "hmac-sha256",
    }


@pytest.mark.asyncio
async def test_webhook_non_2xx_is_an_explicit_failure_not_an_acknowledgement() -> None:
    class ErrorResponse:
        status = 503

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

    class Opener:
        def open(self, request, timeout):
            return ErrorResponse()

    with patch("app.action_executor.build_opener", return_value=Opener()):
        with pytest.raises(Exception) as failure:
            await WebhookExecutor("https://example.com/hook", "s" * 32).execute({"action": "x"}, idempotency_key="k")
    assert getattr(failure.value, "code", None) == "webhook_rejected"
    assert failure.value.details["dispatched"] is True
    assert failure.value.details["http_status"] == 503


def test_executor_mode_rejects_unknown_values() -> None:
    with pytest.raises(RuntimeError, match="ACTION_EXECUTOR_MODE"):
        build_executor("shell")


def test_build_executor_supports_resend_and_misconfigured_webhook(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ACTION_EXECUTOR_WEBHOOK_URL", raising=False)
    monkeypatch.delenv("ACTION_EXECUTOR_WEBHOOK_SECRET", raising=False)
    assert isinstance(build_executor("resend"), ResendExecutor)
    assert isinstance(build_executor("webhook"), FailedExecutor)


async def _run_resend(payload: dict, response_bytes: bytes = b'{"id":"re_msg_123"}', status: int = 200):
    class Response:
        def __init__(self) -> None:
            self.status = status

        def read(self) -> bytes:
            return response_bytes

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

    seen: dict[str, object] = {}

    class Opener:
        def open(self, request, timeout):
            seen["authorization"] = request.get_header("Authorization")
            seen["idempotency"] = request.get_header("Idempotency-key")
            seen["body"] = json.loads(request.data.decode("utf-8"))
            seen["timeout"] = timeout
            return Response()

    executor = ResendExecutor("re_secret_key", "support@example.com", "ResolveOps Support", timeout_seconds=9)
    with patch("app.action_executor.build_opener", return_value=Opener()):
        result = await executor.execute(payload, idempotency_key="approval-key-1")
    return result, seen


@pytest.mark.asyncio
async def test_resend_missing_keys_fails_closed_without_sending() -> None:
    payload = {"action": "issue_refund", "reply": "We fixed this.", "ticket": {"customer_email": "maya@example.com", "subject": "Charged twice"}}
    with patch("app.action_executor.build_opener") as opener:
        result = await ResendExecutor("", "").execute(payload, idempotency_key="key-1")
    opener.assert_not_called()
    assert result.status == "failed"
    assert result.details["delivery_status"] == "failed"
    assert result.details["error_code"] == "resend_not_configured"
    assert "provider_message_id" not in result.details


@pytest.mark.asyncio
async def test_resend_confirms_acceptance_and_stores_message_id_only_then() -> None:
    payload = {"action": "issue_refund", "reply": "We fixed this.", "ticket": {"customer_email": "maya@example.com", "subject": "Charged twice"}}
    result, seen = await _run_resend(payload)
    assert result.status == "succeeded"
    assert result.details["delivery_status"] == "sent"
    assert result.details["delivered"] is True
    assert result.details["provider_message_id"] == "re_msg_123"
    assert seen["authorization"] == "Bearer re_secret_key"
    assert seen["idempotency"] == "approval-key-1"
    assert seen["body"]["to"] == ["maya@example.com"]
    assert seen["body"]["from"] == "ResolveOps Support <support@example.com>"
    assert seen["body"]["subject"] == "Re: Charged twice"
    assert seen["body"]["text"] == "We fixed this."


@pytest.mark.asyncio
async def test_resend_rejection_marks_failed_without_provider_message_id() -> None:
    payload = {"action": "issue_refund", "reply": "We fixed this.", "ticket": {"customer_email": "maya@example.com", "subject": "Charged twice"}}
    result, _ = await _run_resend(payload, response_bytes=b'{"statusCode":422,"message":"Invalid `from` address"}', status=422)
    assert result.status == "failed"
    assert result.details["delivery_status"] == "failed"
    assert result.details["error_code"] == "resend_rejected"
    assert result.details["http_status"] == 422
    assert "Invalid `from` address" in result.details["message"]
    assert "provider_message_id" not in result.details


@pytest.mark.asyncio
async def test_resend_http_error_and_network_error_are_failed_and_unconfirmed() -> None:
    payload = {"action": "issue_refund", "reply": "We fixed this.", "ticket": {"customer_email": "maya@example.com", "subject": "Charged twice"}}

    class HttpErrorOpener:
        def open(self, request, timeout):
            raise HTTPError(request.full_url, 401, "Unauthorized", None, io.BytesIO(b'{"message":"API key is invalid"}'))

    class NetworkErrorOpener:
        def open(self, request, timeout):
            raise URLError("timed out")

    executor = ResendExecutor("re_secret_key", "support@example.com")
    with patch("app.action_executor.build_opener", return_value=HttpErrorOpener()):
        rejected = await executor.execute(payload, idempotency_key="key-2")
    assert rejected.status == "failed"
    assert rejected.details["error_code"] == "resend_unauthorized"
    assert "provider_message_id" not in rejected.details

    with patch("app.action_executor.build_opener", return_value=NetworkErrorOpener()):
        unconfirmed = await executor.execute(payload, idempotency_key="key-3")
    assert unconfirmed.status == "failed"
    assert unconfirmed.details["error_code"] == "resend_unconfirmed"
    assert "provider_message_id" not in unconfirmed.details


@pytest.mark.asyncio
async def test_resend_requires_recipient_and_reply() -> None:
    executor = ResendExecutor("re_secret_key", "support@example.com")
    with patch("app.action_executor.build_opener") as opener:
        missing_recipient = await executor.execute({"reply": "Hi", "ticket": {"customer_email": ""}}, idempotency_key="k1")
        missing_reply = await executor.execute({"reply": " ", "ticket": {"customer_email": "a@b.co"}}, idempotency_key="k2")
    opener.assert_not_called()
    assert missing_recipient.details["error_code"] == "invalid_recipient"
    assert missing_reply.details["error_code"] == "empty_reply"
