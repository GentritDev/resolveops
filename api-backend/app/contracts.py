from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator

TicketStatus = Literal[
    "NEW", "TRIAGED", "PENDING_APPROVAL", "APPROVED", "EXECUTING", "EXECUTED", "FAILED", "REJECTED", "ESCALATED"
]
Priority = Literal["P1", "P2", "P3"]


class ContractModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class TicketOut(ContractModel):
    id: str
    name: str
    email: str
    subject: str
    body: str
    channel: str
    priority: Priority
    status: TicketStatus
    risk: int = Field(ge=0, le=100)
    hours: float = Field(ge=0)
    category: str
    created: str
    order: str
    reply: str
    action: str
    reasons: list[str]
    plan: str | None = None
    risk_drivers: list[str] = Field(default_factory=list, alias="riskDrivers")
    classification: dict[str, Any] = Field(default_factory=dict)
    tool_trace: list[dict[str, Any]] = Field(default_factory=list, alias="toolTrace")
    created_at: str = Field(alias="createdAt")
    updated_at: str = Field(alias="updatedAt")


class TicketCreate(ContractModel):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=3, max_length=254)
    subject: str = Field(min_length=1, max_length=240)
    body: str = Field(min_length=1, max_length=10000)
    channel: str = Field(default="Email", min_length=1, max_length=60)
    priority: Priority = "P2"
    plan: str = Field(default="Starter", max_length=80)
    order: str | None = Field(default=None, max_length=120)
    reply: str = Field(default="", max_length=5000)
    action: str = Field(default="investigate_request", max_length=100)

    @field_validator("email")
    @classmethod
    def valid_email(cls, value: str) -> str:
        value = value.strip()
        if "@" not in value or "." not in value.rsplit("@", 1)[-1]:
            raise ValueError("email must be a valid email address")
        return value


class ActionRequest(ContractModel):
    reply: str = Field(default="", max_length=5000)
    action: str = Field(default="", max_length=100)


class ActionOut(ContractModel):
    id: str
    status: TicketStatus
    decision_id: str | None = Field(default=None, alias="decisionId")
    execution_status: str | None = Field(default=None, alias="executionStatus")
    execution_details: dict[str, Any] = Field(default_factory=dict, alias="executionDetails")


class TraceStep(ContractModel):
    tool: str
    input: dict[str, Any] = Field(default_factory=dict)
    output: dict[str, Any] = Field(default_factory=dict)


class TraceOut(ContractModel):
    ticket_id: str = Field(alias="ticketId")
    status: TicketStatus
    steps: list[dict[str, Any]]
    model: str | None = None
    created_at: str | None = Field(default=None, alias="createdAt")
    execution: dict[str, Any] | None = None


class TriageOut(ContractModel):
    ticket: TicketOut
    status: TicketStatus
    classification: dict[str, Any]
    proposed_action: str = Field(alias="proposedAction")
    proposed_reply: str = Field(alias="proposedReply")
    trace: list[dict[str, Any]]


class ScoreOut(ContractModel):
    id: str
    status: TicketStatus
    score: dict[str, Any]


class AuditOut(ContractModel):
    id: str
    ticket_id: str = Field(alias="ticketId")
    actor: str
    actor_type: str = Field(alias="actorType")
    from_state: str = Field(alias="from")
    to_state: str = Field(alias="to")
    event_type: str = Field(alias="eventType")
    time: str
    idempotency_key: str | None = Field(default=None, alias="idempotencyKey")
    payload: dict[str, Any] = Field(default_factory=dict)


class ModelMetrics(ContractModel):
    name: str
    source: str
    roc_auc: float = Field(alias="rocAuc")
    f1: float
    resolution_mae_hours: float = Field(alias="resolutionMaeHours")
    routing_accuracy: float = Field(alias="routingAccuracy")
    metrics_source: str = Field(alias="metricsSource")


class DatabaseMetrics(ContractModel):
    tickets: int
    audits: int
    pending_approvals: int = Field(alias="pendingApprovals")
    oldest_open_minutes: float = Field(alias="oldestOpenMinutes")
    query_latency_ms: int = Field(alias="queryLatencyMs")
    status: str


class MetricsOut(ContractModel):
    counts: dict[str, int]
    model: ModelMetrics
    database: DatabaseMetrics


class ErrorOut(ContractModel):
    error: str
    detail: Any | None = None
