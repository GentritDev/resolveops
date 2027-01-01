from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import time
from dataclasses import dataclass
from typing import Any, Protocol
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

logger = logging.getLogger(__name__)

RESEND_FALLBACK_FROM_NAME = "ResolveOps"
RESEND_FALLBACK_FROM_EMAIL = "notifications@mail.gentrit.me"
RESEND_FALLBACK_FROM = f"{RESEND_FALLBACK_FROM_NAME} <{RESEND_FALLBACK_FROM_EMAIL}>"
OWNER_INBOX_FALLBACK = "gentrit.a.tech@gmail.com"


def resend_reply_to() -> str:
    """Owner inbox that customer replies should route to."""
    return (os.environ.get("CONTACT_TO_EMAIL", "") or "").strip() or OWNER_INBOX_FALLBACK


def parse_resend_sender(value: str) -> tuple[str, str]:
    """Returns (name, email) from either 'Name <email@domain>' or 'email@domain'."""
    cleaned = " ".join((value or "").replace("\r", " ").replace("\n", " ").split())
    if cleaned.endswith(">") and "<" in cleaned:
        name, _, rest = cleaned.rpartition("<")
        email = rest[:-1].strip()
        return name.strip().strip('"').strip(), email
    return "", cleaned


def resolve_resend_sender(from_email: str | None = None, from_name: str | None = None) -> tuple[str, str]:
    """Single source of truth for the Resend sender: explicit workspace value,
    then RESEND_FROM_EMAIL, then 'ResolveOps <notifications@mail.gentrit.me>'."""
    raw = (from_email or "").strip() or os.environ.get("RESEND_FROM_EMAIL", "").strip() or RESEND_FALLBACK_FROM
    parsed_name, parsed_email = parse_resend_sender(raw)
    name = (from_name or "").strip() or parsed_name
    return parsed_email, name


def resend_env_config() -> tuple[str, str, str]:
    """Reads RESEND_API_KEY and RESEND_FROM_EMAIL for one centralized sender setup."""
    api_key = os.environ.get("RESEND_API_KEY", "").strip()
    from_email, from_name = resolve_resend_sender()
    return api_key, from_email, from_name


@dataclass(frozen=True)
class ExecutionResult:
    status: str
    details: dict[str, Any]


class ExecutionFailure(RuntimeError):
    """A signed delivery attempt failed after it was dispatched."""

    def __init__(self, code: str, message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.details = details or {}


class ActionExecutor(Protocol):
    mode: str

    async def execute(self, payload: dict[str, Any], *, idempotency_key: str) -> ExecutionResult: ...


class DryRunExecutor:
    """Records a simulated outcome. Never reported as a real delivery."""

    mode = "dry_run"

    async def execute(self, payload: dict[str, Any], *, idempotency_key: str) -> ExecutionResult:
        return ExecutionResult("succeeded", {"mode": "dry_run", "simulated": True, "action": payload["action"]})


class FailedExecutor:
    """Fails closed when the selected integration is misconfigured."""

    def __init__(self, mode: str, error_code: str, message: str) -> None:
        self.mode = mode
        self.error_code = error_code
        self.message = message

    async def execute(self, payload: dict[str, Any], *, idempotency_key: str) -> ExecutionResult:
        return ExecutionResult(
            "failed",
            {
                "mode": self.mode,
                "provider": self.mode,
                "delivery_status": "failed",
                "delivered": False,
                "simulated": False,
                "dispatched": False,
                "error_code": self.error_code,
                "message": self.message,
            },
        )


class InternalHandlerExecutor:
    """Adapter for an in-process, application-owned action handler."""

    mode = "internal_handler"

    def __init__(self, handler: Any) -> None:
        self.handler = handler

    async def execute(self, payload: dict[str, Any], *, idempotency_key: str) -> ExecutionResult:
        result = await self.handler(payload, idempotency_key=idempotency_key)
        return ExecutionResult("succeeded", {"mode": "internal_handler", **(result or {})})


class WebhookExecutor:
    mode = "webhook"

    def __init__(self, url: str, secret: str, timeout_seconds: float = 10) -> None:
        parsed = urlparse(url)
        if parsed.scheme != "https" and parsed.hostname not in {"localhost", "127.0.0.1"}:
            raise RuntimeError("ACTION_EXECUTOR_WEBHOOK_URL must use HTTPS outside localhost.")
        if parsed.username or parsed.password:
            raise RuntimeError("ACTION_EXECUTOR_WEBHOOK_URL must not embed credentials.")
        if len(secret.encode("utf-8")) < 32:
            raise RuntimeError("ACTION_EXECUTOR_WEBHOOK_SECRET must contain at least 32 UTF-8 bytes.")
        self.url, self.secret, self.timeout_seconds = url, secret.encode("utf-8"), timeout_seconds

    async def execute(self, payload: dict[str, Any], *, idempotency_key: str) -> ExecutionResult:
        timestamp = str(int(time.time()))
        body = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
        signed = timestamp.encode("ascii") + b"." + body
        signature = hmac.new(self.secret, signed, hashlib.sha256).hexdigest()
        request = Request(
            self.url, data=body, method="POST",
            headers={
                "Content-Type": "application/json",
                "Idempotency-Key": idempotency_key,
                "X-ResolveOps-Timestamp": timestamp,
                "X-ResolveOps-Signature": f"sha256={signature}",
            },
        )

        class RejectRedirects(HTTPRedirectHandler):
            def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, new_url: str) -> None:
                return None

        def send() -> int:
            opener = build_opener(RejectRedirects())
            try:
                with opener.open(request, timeout=self.timeout_seconds) as response:
                    return response.status
            except HTTPError as error:
                return error.code
            except URLError as error:
                raise ExecutionFailure(
                    "webhook_unconfirmed",
                    "Webhook delivery failed before receiving a response.",
                    {"dispatched": True},
                ) from error

        status_code = await asyncio.to_thread(send)
        if not 200 <= status_code < 300:
            raise ExecutionFailure(
                "webhook_rejected",
                f"Webhook receiver returned HTTP {status_code}.",
                {"dispatched": True, "http_status": status_code},
            )
        return ExecutionResult(
            "succeeded",
            {
                "mode": "webhook",
                "provider": "webhook",
                "delivery_status": "sent",
                "delivered": True,
                "simulated": False,
                "dispatched": True,
                "http_status": status_code,
                "acknowledged": True,
                "signed": "hmac-sha256",
            },
        )


def _resend_failure(code: str, message: str, **extra: Any) -> ExecutionResult:
    details: dict[str, Any] = {
        "mode": "resend",
        "provider": "resend",
        "delivery_status": "failed",
        "delivered": False,
        "simulated": False,
        "sent": False,
        "error_code": code,
        "message": message,
    }
    details.update(extra)
    return ExecutionResult("failed", details)


class ResendExecutor:
    """Sends the approved customer reply through Resend.

    Idempotency is enforced with Resend's Idempotency-Key header so retries of
    the same approved action never create a duplicate email. The provider
    message id is returned only after Resend accepts the request.
    """

    mode = "resend"
    endpoint = "https://api.resend.com/emails"

    def __init__(self, api_key: str, from_email: str, from_name: str = "", timeout_seconds: float = 10) -> None:
        self.api_key = (api_key or "").strip()
        self.from_email = (from_email or "").strip()
        self.from_name = (from_name or "").strip()
        self.timeout_seconds = timeout_seconds

    async def execute(self, payload: dict[str, Any], *, idempotency_key: str) -> ExecutionResult:
        ticket = payload.get("ticket") if isinstance(payload.get("ticket"), dict) else {}
        recipient = str(ticket.get("customer_email") or "").strip()
        source_subject = " ".join(str(ticket.get("subject") or "").split())
        reply = str(payload.get("reply") or "").strip()

        if not self.api_key or not self.from_email:
            logger.error(
                "Resend send aborted (idempotency_key=%s): RESEND_API_KEY or RESEND_FROM_EMAIL is missing.",
                idempotency_key,
            )
            return _resend_failure(
                "resend_not_configured",
                "RESEND_API_KEY and RESEND_FROM_EMAIL must be configured before sending.",
            )
        if "@" not in self.from_email or "." not in self.from_email.rsplit("@", 1)[-1]:
            logger.error(
                "Resend send aborted (idempotency_key=%s): invalid sender address %r.",
                idempotency_key,
                self.from_email,
            )
            return _resend_failure(
                "sender_not_configured",
                "RESEND_FROM_EMAIL must be a valid sender email address.",
            )
        if not recipient or "@" not in recipient or "." not in recipient.rsplit("@", 1)[-1]:
            logger.error(
                "Resend send aborted (idempotency_key=%s): invalid recipient address %r.",
                idempotency_key,
                recipient,
            )
            return _resend_failure("invalid_recipient", "The ticket has no valid customer email address to send to.", recipient=recipient)
        if not reply:
            logger.error("Resend send aborted (idempotency_key=%s): approved reply is empty.", idempotency_key)
            return _resend_failure("empty_reply", "The approved reply is empty. Add a customer reply before executing.", recipient=recipient)

        if not source_subject:
            subject = "Update on your support request"
        elif source_subject.lower().startswith("re:"):
            subject = source_subject
        else:
            subject = f"Re: {source_subject}"
        subject = subject[:180]

        sender_name = " ".join(self.from_name.replace("<", " ").replace(">", " ").split())
        sender = f"{sender_name} <{self.from_email}>" if sender_name else self.from_email
        message_payload: dict[str, Any] = {"from": sender, "to": [recipient], "subject": subject, "text": reply}
        reply_to = resend_reply_to()
        if reply_to:
            message_payload["reply_to"] = [reply_to]
        body = json.dumps(message_payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
        request = Request(
            self.endpoint, data=body, method="POST",
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
                "Idempotency-Key": idempotency_key,
            },
        )

        class RejectRedirects(HTTPRedirectHandler):
            def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, new_url: str) -> None:
                return None

        def read_body(stream: Any) -> bytes:
            try:
                return stream.read() if stream is not None else b""
            except Exception:
                return b""

        def send() -> tuple[int, bytes]:
            opener = build_opener(RejectRedirects())
            try:
                with opener.open(request, timeout=self.timeout_seconds) as response:
                    return response.status, read_body(response)
            except HTTPError as error:
                return error.code, read_body(error)
            except URLError as error:
                raise ExecutionFailure(
                    "resend_unconfirmed",
                    "Resend did not confirm acceptance (timeout or network error). The delivery was not retried to prevent duplicate email.",
                ) from error

        try:
            status_code, raw = await asyncio.to_thread(send)
        except ExecutionFailure as error:
            logger.error(
                "Resend delivery unconfirmed (idempotency_key=%s, from=%s, to=%s): %s",
                idempotency_key,
                sender,
                recipient,
                error,
            )
            return _resend_failure(error.code, str(error), recipient=recipient, subject=subject)

        parsed: dict[str, Any] = {}
        try:
            decoded = json.loads(raw.decode("utf-8")) if raw else {}
            if isinstance(decoded, dict):
                parsed = decoded
        except (UnicodeDecodeError, json.JSONDecodeError):
            parsed = {}

        if not 200 <= status_code < 300:
            raw_text = " ".join(raw.decode("utf-8", errors="replace").split())[:400] if raw else ""
            provider_message = parsed.get("message")
            provider_message = provider_message.strip()[:200] if isinstance(provider_message, str) and provider_message.strip() else ""
            provider_detail = raw_text or provider_message
            code = "resend_unauthorized" if status_code in (401, 403) else "resend_rejected"
            message = (
                f"Resend rejected the email (HTTP {status_code}): {provider_detail}"
                if provider_detail
                else f"Resend rejected the email with HTTP {status_code}."
            )
            logger.error(
                "Resend rejected email (idempotency_key=%s, status=%s, from=%s, to=%s): %s",
                idempotency_key,
                status_code,
                sender,
                recipient,
                message,
            )
            return _resend_failure(code, message, recipient=recipient, subject=subject, http_status=status_code)

        raw_message_id = parsed.get("id")
        provider_message_id = raw_message_id.strip() if isinstance(raw_message_id, str) and raw_message_id.strip() else None
        details: dict[str, Any] = {
            "mode": "resend",
            "provider": "resend",
            "delivery_status": "sent",
            "delivered": True,
            "simulated": False,
            "sent": True,
            "recipient": recipient,
            "subject": subject,
            "from": self.from_email,
        }
        # The provider message id is stored only after Resend confirms acceptance.
        if provider_message_id:
            details["provider_message_id"] = provider_message_id
        return ExecutionResult("succeeded", details)


def build_executor(mode: str | None = None) -> ActionExecutor:
    selected = (mode or os.environ.get("ACTION_EXECUTOR_MODE", "dry_run")).strip().lower()
    if selected == "dry_run":
        return DryRunExecutor()
    if selected == "resend":
        api_key, from_email, from_name = resend_env_config()
        return ResendExecutor(
            api_key,
            from_email,
            os.environ.get("RESEND_FROM_NAME", "").strip() or from_name,
            float(os.environ.get("ACTION_EXECUTOR_TIMEOUT_SECONDS", "10")),
        )
    if selected == "webhook":
        try:
            return WebhookExecutor(
                os.environ.get("ACTION_EXECUTOR_WEBHOOK_URL", ""),
                os.environ.get("ACTION_EXECUTOR_WEBHOOK_SECRET", ""),
                float(os.environ.get("ACTION_EXECUTOR_TIMEOUT_SECONDS", "10")),
            )
        except RuntimeError as error:
            return FailedExecutor("webhook", "webhook_not_configured", str(error))
    raise RuntimeError("ACTION_EXECUTOR_MODE must be 'dry_run', 'resend', or 'webhook'; inject an ActionExecutor for internal handlers.")
