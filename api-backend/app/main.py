from __future__ import annotations

import hashlib
import hmac
import json
import os
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .action_executor import ActionExecutor, ExecutionFailure, ExecutionResult, build_executor
from .auth import Actor, require_operator
from .contracts import ActionOut, ActionRequest, AuditOut, MetricsOut, ScoreOut, TicketCreate, TicketOut, TriageOut, TraceOut
from .database import create_pool
from .idempotency import execute_idempotently
from .inference import InferenceModel, load_model
from .integrations import (
    claim_action_delivery,
    finish_action_delivery,
    resolve_organization_executor,
    update_integration_outcome,
)


TICKET_COLUMNS = (
    "id, organization_id, code, subject, customer_name, customer_email, customer_plan, order_id, "
    "channel, content, priority, status, ml_escalation_risk, ml_resolution_hours, ml_top_drivers, "
    "ai_classification, ai_tool_trace, proposed_reply, proposed_action, created_at, updated_at"
)

# Explicit state machine. A transition that is not listed is rejected with 409.
TRANSITIONS: dict[str, tuple[tuple[str, ...], str]] = {
    "submit_for_review": (("TRIAGED",), "PENDING_APPROVAL"),
    "approve": (("PENDING_APPROVAL",), "APPROVED"),
    "reject": (("TRIAGED", "PENDING_APPROVAL"), "REJECTED"),
    "escalate": (("TRIAGED", "PENDING_APPROVAL"), "ESCALATED"),
}


def _relative_time(value: datetime) -> str:
    seconds = max(0, int((datetime.now(timezone.utc) - value.astimezone(timezone.utc)).total_seconds()))
    if seconds < 60:
        return "just now"
    if seconds < 3600:
        return f"{seconds // 60}m ago"
    if seconds < 86400:
        return f"{seconds // 3600}h ago"
    return f"{seconds // 86400}d ago"


def _ticket_out(row: Any) -> dict[str, Any]:
    classification = row["ai_classification"] or {}
    trace = row["ai_tool_trace"] or []
    drivers = row["ml_top_drivers"] or []
    return {
        "id": row["code"], "name": row["customer_name"], "email": row["customer_email"],
        "subject": row["subject"], "body": row["content"], "channel": row["channel"],
        "priority": row["priority"], "status": row["status"],
        "risk": round((row["ml_escalation_risk"] or 0) * 100),
        "hours": float(row["ml_resolution_hours"] or 0),
        "category": str(classification.get("category", "Support")),
        "created": _relative_time(row["created_at"]), "order": row["order_id"] or "—",
        "reply": row["proposed_reply"], "action": row["proposed_action"],
        "reasons": drivers, "plan": row["customer_plan"], "riskDrivers": drivers,
        "classification": classification, "toolTrace": trace,
        "createdAt": row["created_at"].isoformat(), "updatedAt": row["updated_at"].isoformat(),
    }


async def _fetch_ticket(connection: Any, ticket_id: str, organization_id: str, *, for_update: bool = False) -> Any:
    suffix = " FOR UPDATE" if for_update else ""
    row = await connection.fetchrow(
        f"SELECT {TICKET_COLUMNS} FROM public.tickets WHERE organization_id=$2::uuid AND (code=$1 OR id::text=$1) LIMIT 1{suffix}",
        ticket_id, organization_id,
    )
    if not row:
        raise HTTPException(status_code=404, detail="Ticket not found.")
    return row


async def _append_audit(
    connection: Any,
    *, organization_id: str, actor_id: str, action: str, ticket_id: str,
    previous_state: str | None, next_state: str | None,
    idempotency_key: str | None, payload: dict[str, Any] | None = None,
) -> None:
    await connection.execute(
        """INSERT INTO public.audit_logs
           (organization_id, actor_id, action, ticket_id, previous_state, next_state, idempotency_key, payload)
           VALUES ($1::uuid, $2, $3, $4::uuid, $5, $6, $7, $8::jsonb)""",
        organization_id, actor_id, action, ticket_id, previous_state, next_state, idempotency_key,
        json.dumps(payload or {}, separators=(",", ":")),
    )


async def _record_decision(
    connection: Any,
    *, organization_id: str, ticket_id: str, actor_id: str, decision: str,
    action: str, reply: str, previous_state: str, next_state: str, idempotency_key: str,
    execution_status: str = "not_requested", execution_details: dict[str, Any] | None = None,
) -> Any:
    return await connection.fetchrow(
        """INSERT INTO public.approval_decisions
           (organization_id, ticket_id, actor_id, decision, action, reply, previous_state, next_state,
            idempotency_key, execution_status, execution_details, execution_updated_at)
           VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10,
                   $11::jsonb, CASE WHEN $10::text = 'not_requested' THEN NULL ELSE now() END)
           RETURNING id""",
        organization_id, ticket_id, actor_id, decision, action, reply, previous_state, next_state,
        idempotency_key, execution_status, json.dumps(execution_details or {}, separators=(",", ":")),
    )


def _triage_steps(current: Any, result: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        {"tool": "lookup_customer", "input": {"email": current["customer_email"]}, "output": {"name": current["customer_name"], "plan": current["customer_plan"]}},
        {"tool": "search_runbook_kb", "input": {"query": current["subject"], "category": result["classification"]["category"]}, "output": {"matched": True, "source": "built-in support heuristics"}},
        {"tool": "draft_resolution", "input": {"intent": result["classification"]["intent"]}, "output": {"action": result["proposed_action"], "requires_approval": result["requires_approval"], "reply_ready": bool(result["proposed_reply"])}},
    ]


async def _run_triage(
    connection: Any,
    current: Any,
    model: InferenceModel,
    *,
    organization_id: str,
    actor_id: str,
    idempotency_key: str | None,
    extra_audit: dict[str, Any] | None = None,
) -> tuple[Any, dict[str, Any], list[dict[str, Any]]]:
    ticket_data = dict(current)
    result = model.triage(ticket_data)
    score = model.score(ticket_data)
    steps = _triage_steps(current, result)
    updated = await connection.fetchrow(
        """UPDATE public.tickets SET status='TRIAGED', ai_classification=$1::jsonb, ai_tool_trace=$2::jsonb,
           proposed_reply=$3, proposed_action=$4, ml_escalation_risk=$5, ml_resolution_hours=$6,
           ml_top_drivers=$7::jsonb, updated_at=now()
           WHERE id=$8::uuid AND organization_id=$9::uuid AND status='NEW' RETURNING """ + TICKET_COLUMNS,
        json.dumps(result["classification"]), json.dumps(steps), result["proposed_reply"],
        result["proposed_action"], score["risk"], score["resolution_hours"],
        json.dumps(score["drivers"]), current["id"], organization_id,
    )
    if not updated:
        raise HTTPException(status_code=409, detail=f"Triage can only run on NEW tickets. This ticket is {current['status']}.")
    await connection.execute(
        "INSERT INTO public.triage_traces (organization_id, ticket_id, actor_id, model_name, trace) VALUES ($1::uuid,$2::uuid,$3,$4,$5::jsonb)",
        organization_id, current["id"], actor_id, result["model"], json.dumps(steps),
    )
    decision_key = idempotency_key or f"triage:{current['id']}"
    await _record_decision(
        connection, organization_id=organization_id, ticket_id=str(current["id"]), actor_id=actor_id,
        decision="triage", action=result["proposed_action"], reply=result["proposed_reply"],
        previous_state="NEW", next_state="TRIAGED", idempotency_key=decision_key,
    )
    audit_payload = {
        "model": result["model"], "source": result["source"],
        "proposed_action": result["proposed_action"], "requires_approval": result["requires_approval"],
        **(extra_audit or {}),
    }
    await _append_audit(
        connection, organization_id=organization_id, actor_id=actor_id, action="triage_completed",
        ticket_id=str(current["id"]), previous_state="NEW", next_state="TRIAGED",
        idempotency_key=decision_key, payload=audit_payload,
    )
    return updated, result, steps


def _verify_internal_signature(request: Request, raw_body: bytes) -> None:
    secret = os.environ.get("FASTAPI_INTERNAL_SECRET") or os.environ.get("INTERNAL_API_SECRET") or ""
    if len(secret) < 32:
        raise HTTPException(status_code=503, detail="FastAPI internal triage secret is not configured.")
    timestamp = request.headers.get("x-resolveops-timestamp", "")
    signature = request.headers.get("x-resolveops-signature", "")
    if not timestamp.isdigit() or not signature.startswith("sha256="):
        raise HTTPException(status_code=401, detail="A signed internal request is required.")
    if abs(int(time.time()) - int(timestamp)) > 300:
        raise HTTPException(status_code=401, detail="Internal request signature has expired.")
    expected = "sha256=" + hmac.new(
        secret.encode("utf-8"), timestamp.encode("ascii") + b"." + raw_body, hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise HTTPException(status_code=401, detail="Invalid internal request signature.")


@asynccontextmanager
async def _lifespan(app: FastAPI):
    injected_pool = getattr(app.state, "injected_pool", None)
    app.state.pool = injected_pool or await create_pool()
    app.state.model = getattr(app.state, "injected_model", None) or load_model(os.environ.get("RESOLVEOPS_MODEL_PATH"))
    app.state.started_at = time.monotonic()
    try:
        yield
    finally:
        if injected_pool is None:
            await app.state.pool.close()


def create_app(*, database_pool: Any = None, inference_model: InferenceModel | None = None, action_executor: ActionExecutor | None = None) -> FastAPI:
    app = FastAPI(
        title="ResolveOps API",
        version="1.1.0",
        description="Typed, Clerk-protected multi-tenant ticket triage and approval API with a strict ticket state machine.",
        lifespan=_lifespan,
    )
    app.state.injected_pool = database_pool
    app.state.injected_model = inference_model
    app.state.action_executor = action_executor or build_executor()
    origins = [origin.strip() for origin in os.environ.get("CORS_ORIGINS", "").split(",") if origin.strip()]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
        max_age=600,
    )

    @app.exception_handler(HTTPException)
    async def http_error_handler(request: Request, exc: HTTPException) -> JSONResponse:
        message = exc.detail if isinstance(exc.detail, str) else "Request validation or authorization failed."
        headers = {"Cache-Control": "no-store", **(exc.headers or {})}
        return JSONResponse(status_code=exc.status_code, content={"error": message, "detail": exc.detail}, headers=headers)

    @app.get("/healthz", tags=["system"])
    async def healthz(request: Request, response: Response) -> dict[str, str]:
        try:
            async with request.app.state.pool.acquire() as connection:
                await connection.fetchval("SELECT 1")
            return {"status": "ok", "database": "connected", "model": request.app.state.model.source}
        except Exception:
            response.status_code = 503
            return {"status": "degraded", "database": "unavailable", "model": "unknown"}

    @app.get("/tickets", response_model=list[TicketOut], tags=["tickets"])
    async def list_tickets(
        request: Request,
        response: Response,
        actor: Actor = Depends(require_operator),
    ) -> list[dict[str, Any]]:
        async with request.app.state.pool.acquire() as connection:
            rows = await connection.fetch(
                f"SELECT {TICKET_COLUMNS} FROM public.tickets WHERE organization_id=$1::uuid ORDER BY created_at DESC LIMIT 1000",
                actor.organization_id,
            )
        response.headers["Cache-Control"] = "no-store"
        return [_ticket_out(row) for row in rows]

    @app.get("/tickets/{ticket_id}", response_model=TicketOut, tags=["tickets"])
    async def get_ticket(
        ticket_id: str,
        request: Request,
        response: Response,
        actor: Actor = Depends(require_operator),
    ) -> dict[str, Any]:
        async with request.app.state.pool.acquire() as connection:
            row = await _fetch_ticket(connection, ticket_id, actor.organization_id)
        response.headers["Cache-Control"] = "no-store"
        return _ticket_out(row)

    @app.get("/tickets/{ticket_id}/trace", response_model=TraceOut, tags=["tickets"])
    async def get_trace(
        ticket_id: str,
        request: Request,
        response: Response,
        actor: Actor = Depends(require_operator),
    ) -> dict[str, Any]:
        async with request.app.state.pool.acquire() as connection:
            ticket = await _fetch_ticket(connection, ticket_id, actor.organization_id)
            trace = await connection.fetchrow(
                "SELECT trace, model_name, created_at FROM public.triage_traces WHERE organization_id=$1::uuid AND ticket_id=$2::uuid ORDER BY created_at DESC LIMIT 1",
                actor.organization_id, ticket["id"],
            )
            execution = await connection.fetchrow(
                """SELECT id, action, execution_status, execution_details, execution_updated_at
                   FROM public.approval_decisions WHERE organization_id=$1::uuid AND ticket_id=$2::uuid AND decision='approve'
                   ORDER BY created_at DESC LIMIT 1""",
                actor.organization_id, ticket["id"],
            )
        response.headers["Cache-Control"] = "no-store"
        return {
            "ticketId": ticket["code"], "status": ticket["status"],
            "steps": trace["trace"] if trace else ticket["ai_tool_trace"] or [],
            "model": trace["model_name"] if trace else None,
            "createdAt": trace["created_at"].isoformat() if trace else None,
            "execution": ({"decisionId": str(execution["id"]), "action": execution["action"],
                           "status": execution["execution_status"], "details": execution["execution_details"] or {},
                           "updatedAt": execution["execution_updated_at"].isoformat() if execution["execution_updated_at"] else None}
                          if execution else None),
        }

    @app.get("/audit-log", response_model=list[AuditOut], tags=["audit"])
    async def get_audit_log(
        request: Request,
        response: Response,
        actor: Actor = Depends(require_operator),
    ) -> list[dict[str, Any]]:
        async with request.app.state.pool.acquire() as connection:
            rows = await connection.fetch(
                """SELECT a.id, t.code AS ticket_code, a.actor_id, a.action, a.previous_state,
                          a.next_state, a.idempotency_key, a.payload, a.created_at
                   FROM public.audit_logs a LEFT JOIN public.tickets t ON t.id=a.ticket_id AND t.organization_id=a.organization_id
                   WHERE a.organization_id=$1::uuid
                   ORDER BY a.created_at DESC LIMIT 500""",
                actor.organization_id,
            )
        response.headers["Cache-Control"] = "no-store"
        return [{
            "id": str(row["id"]), "ticketId": row["ticket_code"] or "unknown",
            "actor": row["actor_id"], "actorType": "human_operator",
            "from": row["previous_state"] or "—", "to": row["next_state"] or "—",
            "eventType": row["action"], "time": row["created_at"].isoformat(),
            "idempotencyKey": row["idempotency_key"], "payload": row["payload"] or {},
        } for row in rows]

    @app.get("/metrics", response_model=MetricsOut, tags=["metrics"])
    async def get_metrics(
        request: Request,
        response: Response,
        actor: Actor = Depends(require_operator),
    ) -> dict[str, Any]:
        started = time.perf_counter()
        async with request.app.state.pool.acquire() as connection:
            counts = await connection.fetch(
                "SELECT status, count(*)::int AS count FROM public.tickets WHERE organization_id=$1::uuid GROUP BY status",
                actor.organization_id,
            )
            stats = await connection.fetchrow(
                """SELECT (SELECT count(*)::int FROM public.tickets WHERE organization_id=$1::uuid) AS tickets,
                          (SELECT count(*)::int FROM public.audit_logs WHERE organization_id=$1::uuid) AS audits,
                          (SELECT count(*)::int FROM public.tickets WHERE organization_id=$1::uuid AND status='PENDING_APPROVAL') AS pending_approvals,
                          (SELECT EXTRACT(EPOCH FROM (now()-min(created_at)))/60 FROM public.tickets
                           WHERE organization_id=$1::uuid AND status IN ('NEW','TRIAGED','PENDING_APPROVAL','APPROVED','EXECUTING')) AS oldest_open_minutes""",
                actor.organization_id,
            )
        response.headers["Cache-Control"] = "no-store"
        model = request.app.state.model
        return {
            "counts": {row["status"]: row["count"] for row in counts},
            "model": {
                "name": model.name, "source": model.source,
                "rocAuc": 0.9609, "f1": 0.8943, "resolutionMaeHours": 4.86,
                "routingAccuracy": 0.942, "metricsSource": "provided offline validation set",
            },
            "database": {
                "tickets": stats["tickets"], "audits": stats["audits"],
                "pendingApprovals": stats["pending_approvals"],
                "oldestOpenMinutes": float(stats["oldest_open_minutes"] or 0),
                "queryLatencyMs": round((time.perf_counter() - started) * 1000), "status": "connected",
            },
        }

    @app.post("/tickets", response_model=ActionOut, status_code=201, tags=["tickets"])
    async def create_ticket(
        ticket: TicketCreate, request: Request,
        actor: Actor = Depends(require_operator),
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ) -> dict[str, Any]:
        payload = ticket.model_dump()
        async with request.app.state.pool.acquire() as connection:
            async with connection.transaction():
                async def create() -> dict[str, Any]:
                    row = await connection.fetchrow(
                        """INSERT INTO public.tickets
                           (organization_id, code, subject, customer_name, customer_email, customer_plan, order_id, channel,
                            content, priority, status, proposed_reply, proposed_action)
                           VALUES ($1::uuid, 'RSL-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
                                   $2,$3,$4,$5,$6,$7,$8,$9,'NEW',$10,$11)
                           RETURNING id, code, status""",
                        actor.organization_id, payload["subject"], payload["name"], payload["email"], payload["plan"],
                        payload["order"], payload["channel"], payload["body"], payload["priority"],
                        payload["reply"], payload["action"],
                    )
                    await _append_audit(
                        connection, organization_id=actor.organization_id, actor_id=actor.id, action="ticket_created",
                        ticket_id=str(row["id"]), previous_state=None, next_state="NEW",
                        idempotency_key=idempotency_key, payload={},
                    )
                    return {"id": row["code"], "status": row["status"]}
                return await execute_idempotently(
                    connection, organization_id=actor.organization_id, key=idempotency_key,
                    endpoint_scope="POST:/tickets", actor_id=actor.id, payload=payload, operation=create,
                )

    async def transition_ticket(
        ticket_id: str, decision: str, body: ActionRequest, request: Request,
        actor: Actor, idempotency_key: str | None,
    ) -> dict[str, Any]:
        allowed_from, next_state = TRANSITIONS[decision]
        payload = body.model_dump()
        decision_key = idempotency_key or ""
        async with request.app.state.pool.acquire() as connection:
            async with connection.transaction():
                async def transition() -> dict[str, Any]:
                    current = await _fetch_ticket(connection, ticket_id, actor.organization_id, for_update=True)
                    if current["status"] not in allowed_from:
                        raise HTTPException(status_code=409, detail=f"Transition {decision} is not allowed from {current['status']}.")
                    updated = await connection.fetchrow(
                        """UPDATE public.tickets
                           SET status=$1,
                               proposed_reply=CASE WHEN $2='' THEN proposed_reply ELSE $2 END,
                               proposed_action=CASE WHEN $3='' THEN proposed_action ELSE $3 END,
                               updated_at=now()
                           WHERE id=$4::uuid AND organization_id=$5::uuid
                           RETURNING id, code, status, proposed_action""",
                        next_state, payload["reply"], payload["action"], current["id"], actor.organization_id,
                    )
                    decision_row = await _record_decision(
                        connection, organization_id=actor.organization_id, ticket_id=str(current["id"]),
                        actor_id=actor.id, decision=decision, action=payload["action"] or current["proposed_action"],
                        reply=payload["reply"], previous_state=current["status"], next_state=next_state,
                        idempotency_key=decision_key,
                    )
                    await _append_audit(
                        connection, organization_id=actor.organization_id, actor_id=actor.id, action=decision,
                        ticket_id=str(current["id"]), previous_state=current["status"], next_state=next_state,
                        idempotency_key=decision_key,
                        payload={"action": payload["action"] or current["proposed_action"], "reply_length": len(payload["reply"]), "decision_id": str(decision_row["id"])},
                    )
                    return {"id": updated["code"], "status": updated["status"], "decisionId": str(decision_row["id"])}
                return await execute_idempotently(
                    connection, organization_id=actor.organization_id, key=idempotency_key,
                    endpoint_scope=f"POST:/tickets/{ticket_id}/{decision}", actor_id=actor.id,
                    payload=payload, operation=transition,
                )

    def decision_route(decision: str, path: str, summary: str):
        async def endpoint(
            ticket_id: str, request: Request, body: ActionRequest,
            actor: Actor = Depends(require_operator),
            idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
        ) -> dict[str, Any]:
            return await transition_ticket(ticket_id, decision, body, request, actor, idempotency_key)
        endpoint.__name__ = f"{decision}_ticket"
        app.post(path, response_model=ActionOut, tags=["approvals"], summary=summary)(endpoint)

    decision_route("submit_for_review", "/tickets/{ticket_id}/submit-for-review", "Submit a triaged ticket for human review")
    decision_route("approve", "/tickets/{ticket_id}/approve", "Approve a pending ticket action")
    decision_route("reject", "/tickets/{ticket_id}/reject", "Reject a pending or triaged ticket action")
    decision_route("escalate", "/tickets/{ticket_id}/escalate", "Escalate a ticket to a specialist")

    @app.post("/tickets/{ticket_id}/execute", response_model=ActionOut, tags=["approvals"])
    async def execute_ticket(
        ticket_id: str, request: Request, body: ActionRequest,
        actor: Actor = Depends(require_operator),
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ) -> dict[str, Any]:
        payload = body.model_dump()
        async with request.app.state.pool.acquire() as connection:
            async def execute_operation() -> dict[str, Any]:
                async with connection.transaction():
                    current = await _fetch_ticket(connection, ticket_id, actor.organization_id, for_update=True)
                    if current["status"] == "APPROVED":
                        started = await connection.fetchrow(
                            """UPDATE public.tickets
                               SET status='EXECUTING',
                                   proposed_reply=CASE WHEN $1='' THEN proposed_reply ELSE $1 END,
                                   proposed_action=CASE WHEN $2='' THEN proposed_action ELSE $2 END,
                                   updated_at=now()
                               WHERE id=$3::uuid AND organization_id=$4::uuid AND status='APPROVED'
                               RETURNING id, code, subject, customer_email, order_id, proposed_action, proposed_reply""",
                            payload["reply"], payload["action"], current["id"], actor.organization_id,
                        )
                        if not started:
                            raise HTTPException(status_code=409, detail="Ticket changed while execution was starting. Refresh and review the latest state.")
                        await _record_decision(
                            connection, organization_id=actor.organization_id, ticket_id=str(current["id"]),
                            actor_id=actor.id, decision="execute",
                            action=payload["action"] or current["proposed_action"],
                            reply=payload["reply"] or current["proposed_reply"],
                            previous_state="APPROVED", next_state="EXECUTING",
                            idempotency_key=idempotency_key or "",
                        )
                        await _append_audit(
                            connection, organization_id=actor.organization_id, actor_id=actor.id, action="execute",
                            ticket_id=str(current["id"]), previous_state="APPROVED", next_state="EXECUTING",
                            idempotency_key=idempotency_key,
                            payload={"action": payload["action"] or current["proposed_action"], "transition": "execute"},
                        )
                        ticket_for_execution = started
                    elif current["status"] == "EXECUTING":
                        ticket_for_execution = current
                    else:
                        raise HTTPException(status_code=409, detail=f"Only APPROVED tickets can be executed. This ticket is {current['status']}.")
                    await connection.execute(
                        """UPDATE public.approval_decisions
                           SET execution_status='dispatched', execution_details=$2::jsonb, execution_updated_at=now()
                           WHERE id = (
                             SELECT id FROM public.approval_decisions
                             WHERE organization_id=$1::uuid AND ticket_id=$3::uuid AND decision='approve'
                             ORDER BY created_at DESC LIMIT 1
                           )""",
                        actor.organization_id,
                        json.dumps({"mode": os.environ.get("ACTION_EXECUTOR_MODE", "dry_run"), "dispatched": True, "attempt": "in_progress"}, separators=(",", ":")),
                        current["id"],
                    )

                execution_key = idempotency_key or str(current["id"])
                reply_text = payload["reply"] or ticket_for_execution["proposed_reply"]
                action_name = payload["action"] or ticket_for_execution["proposed_action"]
                exec_payload = {
                    "event": "resolveops.action.approved", "ticket_id": str(current["id"]),
                    "ticket": {"id": current["code"], "subject": ticket_for_execution["subject"],
                               "customer_email": ticket_for_execution["customer_email"], "order_id": ticket_for_execution["order_id"]},
                    "action": action_name, "reply": reply_text, "actor_id": actor.id,
                }
                resolved = await resolve_organization_executor(connection, actor.organization_id)
                executor = resolved.executor if resolved else request.app.state.action_executor
                mode_label = (
                    resolved.mode if resolved
                    else getattr(executor, "mode", None) or os.environ.get("ACTION_EXECUTOR_MODE", "dry_run").strip().lower()
                )
                integration_id = resolved.integration_id if resolved else None
                delivery_provider = mode_label if mode_label in ("resend", "webhook") else None
                delivery_id: str | None = None
                existing_delivery: dict[str, Any] | None = None
                if delivery_provider:
                    delivery_id, existing_delivery = await claim_action_delivery(
                        connection,
                        organization_id=actor.organization_id,
                        ticket_id=str(current["id"]),
                        integration_id=integration_id,
                        provider=delivery_provider,
                        idempotency_key=execution_key,
                        recipient=str(ticket_for_execution["customer_email"] or ""),
                        subject=str(ticket_for_execution["subject"] or ""),
                    )

                result: ExecutionResult | None = None
                if existing_delivery:
                    replay: dict[str, Any] = {
                        "mode": delivery_provider, "provider": delivery_provider, "simulated": False,
                        "idempotent_replay": True, "dispatched": existing_delivery.get("status") != "pending",
                    }
                    if existing_delivery.get("status") == "sent":
                        replay.update({"delivery_status": "sent", "delivered": True})
                        if isinstance(existing_delivery.get("provider_message_id"), str):
                            replay["provider_message_id"] = existing_delivery["provider_message_id"]
                        result = ExecutionResult("succeeded", replay)
                    else:
                        error_code = existing_delivery.get("error_code") or (
                            "delivery_in_progress" if existing_delivery.get("status") == "pending" else "delivery_failed"
                        )
                        replay.update({
                            "delivery_status": "failed", "delivered": False, "error_code": error_code,
                            "message": existing_delivery.get("error_message") or "The previous delivery attempt did not complete and was not retried.",
                        })
                        result = ExecutionResult("failed", replay)
                else:
                    try:
                        result = await executor.execute(exec_payload, idempotency_key=execution_key)
                    except ExecutionFailure as error:
                        result = ExecutionResult("failed", {
                            "mode": mode_label, "provider": delivery_provider or mode_label,
                            "delivery_status": "failed", "delivered": False, "simulated": False,
                            "error_code": error.code, "message": str(error), **error.details,
                        })
                    except Exception as error:
                        result = ExecutionResult("failed", {
                            "mode": mode_label, "provider": delivery_provider or mode_label,
                            "delivery_status": "failed", "delivered": False, "simulated": False,
                            "error": type(error).__name__,
                            "message": "Execution failed; inspect the configured receiver logs.",
                        })
                exec_status, exec_details = result.status, result.details

                if delivery_id and delivery_provider:
                    if exec_status == "succeeded":
                        provider_message_id = exec_details.get("provider_message_id")
                        await finish_action_delivery(
                            connection, organization_id=actor.organization_id, delivery_id=delivery_id,
                            status="sent",
                            provider_message_id=provider_message_id if isinstance(provider_message_id, str) else None,
                        )
                        await update_integration_outcome(
                            connection, organization_id=actor.organization_id, integration_id=integration_id,
                            status="active", message=f"{delivery_provider} delivery confirmed for {current['code']}.",
                        )
                    else:
                        await finish_action_delivery(
                            connection, organization_id=actor.organization_id, delivery_id=delivery_id,
                            status="failed",
                            error_code=str(exec_details.get("error_code") or "delivery_failed"),
                            error_message=str(exec_details.get("message") or "Delivery failed."),
                        )
                        await update_integration_outcome(
                            connection, organization_id=actor.organization_id, integration_id=integration_id,
                            status="failed", message=str(exec_details.get("message") or "Delivery failed."),
                        )
                final_status = "EXECUTED" if exec_status == "succeeded" else "FAILED"
                decision = "execution_succeeded" if exec_status == "succeeded" else "execution_failed"

                async with connection.transaction():
                    updated = await connection.fetchrow(
                        """UPDATE public.tickets SET status=$1, updated_at=now()
                           WHERE id=$2::uuid AND organization_id=$3::uuid AND status='EXECUTING'
                           RETURNING id, code, status""",
                        final_status, current["id"], actor.organization_id,
                    )
                    if not updated:
                        raise HTTPException(status_code=409, detail="Ticket changed while execution was running. Refresh and reconcile the execution state.")
                    await _record_decision(
                        connection, organization_id=actor.organization_id, ticket_id=str(current["id"]),
                        actor_id=actor.id, decision=decision, action=action_name, reply=reply_text,
                        previous_state="EXECUTING", next_state=final_status,
                        idempotency_key=f"{execution_key}:{decision}",
                        execution_status=exec_status, execution_details=exec_details,
                    )
                    await connection.execute(
                        """UPDATE public.approval_decisions
                           SET execution_status=$1, execution_details=$2::jsonb, execution_updated_at=now()
                           WHERE id = (
                             SELECT id FROM public.approval_decisions
                             WHERE organization_id=$3::uuid AND ticket_id=$4::uuid AND decision='approve'
                             ORDER BY created_at DESC LIMIT 1
                           )""",
                        exec_status, json.dumps(exec_details, separators=(",", ":")),
                        actor.organization_id, current["id"],
                    )
                    await _append_audit(
                        connection, organization_id=actor.organization_id, actor_id=actor.id,
                        action="execution_" + exec_status, ticket_id=str(current["id"]),
                        previous_state="EXECUTING", next_state=final_status,
                        idempotency_key=execution_key,
                        payload={"decision": decision, "action": action_name, "execution_status": exec_status, "execution_details": exec_details},
                    )
                return {
                    "id": updated["code"], "status": updated["status"],
                    "executionStatus": exec_status, "executionDetails": exec_details,
                }
            return await execute_idempotently(
                connection, organization_id=actor.organization_id, key=idempotency_key,
                endpoint_scope=f"POST:/tickets/{ticket_id}/execute", actor_id=actor.id,
                payload=payload, operation=execute_operation,
            )

    @app.post("/tickets/{ticket_id}/triage", response_model=TriageOut, tags=["triage"])
    async def triage_ticket(
        ticket_id: str, request: Request,
        actor: Actor = Depends(require_operator),
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ) -> dict[str, Any]:
        async with request.app.state.pool.acquire() as connection:
            async with connection.transaction():
                async def triage() -> dict[str, Any]:
                    current = await _fetch_ticket(connection, ticket_id, actor.organization_id, for_update=True)
                    if current["status"] != "NEW":
                        raise HTTPException(status_code=409, detail=f"Triage can only run on NEW tickets. This ticket is {current['status']}.")
                    updated, result, steps = await _run_triage(
                        connection, current, request.app.state.model,
                        organization_id=actor.organization_id, actor_id=actor.id, idempotency_key=idempotency_key,
                    )
                    return {
                        "ticket": _ticket_out(updated), "status": "TRIAGED",
                        "classification": result["classification"], "proposedAction": result["proposed_action"],
                        "proposedReply": result["proposed_reply"], "trace": steps,
                    }
                return await execute_idempotently(
                    connection, organization_id=actor.organization_id, key=idempotency_key,
                    endpoint_scope=f"POST:/tickets/{ticket_id}/triage", actor_id=actor.id,
                    payload={}, operation=triage,
                )

    @app.post("/tickets/{ticket_id}/score", response_model=ScoreOut, tags=["metrics"])
    async def score_ticket(
        ticket_id: str, request: Request,
        actor: Actor = Depends(require_operator),
        idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ) -> dict[str, Any]:
        async with request.app.state.pool.acquire() as connection:
            async with connection.transaction():
                async def score() -> dict[str, Any]:
                    current = await _fetch_ticket(connection, ticket_id, actor.organization_id, for_update=True)
                    result = request.app.state.model.score(dict(current))
                    await connection.execute(
                        """UPDATE public.tickets SET ml_escalation_risk=$1, ml_resolution_hours=$2,
                           ml_top_drivers=$3::jsonb, updated_at=now()
                           WHERE id=$4::uuid AND organization_id=$5::uuid""",
                        result["risk"], result["resolution_hours"], json.dumps(result["drivers"]),
                        current["id"], actor.organization_id,
                    )
                    await _append_audit(
                        connection, organization_id=actor.organization_id, actor_id=actor.id, action="risk_scored",
                        ticket_id=str(current["id"]), previous_state=current["status"], next_state=current["status"],
                        idempotency_key=idempotency_key,
                        payload={"risk": result["risk"], "resolution_hours": result["resolution_hours"], "model": result["model"], "source": result["source"]},
                    )
                    return {"id": current["code"], "status": current["status"], "score": result}
                return await execute_idempotently(
                    connection, organization_id=actor.organization_id, key=idempotency_key,
                    endpoint_scope=f"POST:/tickets/{ticket_id}/score", actor_id=actor.id,
                    payload={}, operation=score,
                )

    @app.post("/public/intake/triage", response_model=TriageOut, tags=["public"])
    async def public_intake_triage(request: Request, response: Response) -> dict[str, Any]:
        raw_body = await request.body()
        _verify_internal_signature(request, raw_body)
        try:
            body = json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise HTTPException(status_code=400, detail="Request body must be valid JSON.") from exc
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Request body must be a JSON object.")
        ticket_code = body.get("ticketCode")
        organization_slug = body.get("organizationSlug")
        if not isinstance(ticket_code, str) or not isinstance(organization_slug, str) or not ticket_code or not organization_slug:
            raise HTTPException(status_code=400, detail="ticketCode and organizationSlug are required.")
        async with request.app.state.pool.acquire() as connection:
            async with connection.transaction():
                row = await connection.fetchrow(
                    f"""SELECT {TICKET_COLUMNS} FROM public.tickets t
                        JOIN public.organizations o ON o.id = t.organization_id
                        WHERE t.code = $1 AND o.slug = $2 LIMIT 1 FOR UPDATE OF t""",
                    ticket_code, organization_slug,
                )
                if not row:
                    raise HTTPException(status_code=404, detail="Ticket not found for this organization.")
                if row["status"] != "NEW":
                    raise HTTPException(status_code=409, detail=f"Ticket {ticket_code} is already {row['status']}.")
                updated, result, steps = await _run_triage(
                    connection, row, request.app.state.model,
                    organization_id=str(row["organization_id"]), actor_id="resolveops-intake",
                    idempotency_key=f"public-intake:{row['id']}",
                    extra_audit={"channel": "public_intake", "organization_slug": organization_slug},
                )
        response.headers["Cache-Control"] = "no-store"
        return {
            "ticket": _ticket_out(updated), "status": "TRIAGED",
            "classification": result["classification"], "proposedAction": result["proposed_action"],
            "proposedReply": result["proposed_reply"], "trace": steps,
        }

    return app


app = create_app()
