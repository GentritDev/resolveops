from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any


FEATURE_PATTERNS = {
    "critical_priority": lambda ticket: 1.0 if ticket["priority"] == "P1" else 0.25 if ticket["priority"] == "P2" else 0.0,
    "enterprise_account": lambda ticket: 1.0 if re.search(r"enterprise|business", ticket["customer_plan"], re.I) else 0.0,
    "billing_issue": lambda ticket: 1.0 if re.search(r"bill|charge|payment|invoice|refund|subscription", f"{ticket['subject']} {ticket['content']}", re.I) else 0.0,
    "blocked_work": lambda ticket: 1.0 if re.search(r"outage|unable|locked out|blocking|cannot access|unavailable", f"{ticket['subject']} {ticket['content']}", re.I) else 0.0,
    "urgent_sentiment": lambda ticket: 1.0 if re.search(r"urgent|immediately|unacceptable|critical|asap", f"{ticket['subject']} {ticket['content']}", re.I) else 0.0,
    "repeat_contact": lambda ticket: 1.0 if re.search(r"again|second time|twice|still|repeated|duplicate", f"{ticket['subject']} {ticket['content']}", re.I) else 0.0,
}

DEFAULT_WEIGHTS = {
    "critical_priority": 1.2,
    "enterprise_account": 0.55,
    "billing_issue": 0.75,
    "blocked_work": 1.25,
    "urgent_sentiment": 0.85,
    "repeat_contact": 0.65,
}


@dataclass(frozen=True)
class InferenceModel:
    name: str
    source: str
    intercept: float
    weights: dict[str, float]
    resolution_base_hours: dict[str, float]

    def score(self, ticket: dict[str, Any]) -> dict[str, Any]:
        features = {name: extractor(ticket) for name, extractor in FEATURE_PATTERNS.items()}
        logit = self.intercept + sum(self.weights.get(name, 0.0) * value for name, value in features.items())
        risk = max(0.01, min(0.99, 1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, logit))))))
        priority = ticket["priority"]
        baseline = self.resolution_base_hours.get(priority, 5.2)
        hours = max(0.5, min(72.0, baseline * (1 + risk * 0.55) * (0.82 if features["enterprise_account"] else 1.0)))
        drivers = [name for name, value in sorted(features.items(), key=lambda item: self.weights.get(item[0], 0.0), reverse=True) if value]
        return {"risk": risk, "resolution_hours": hours, "drivers": drivers or ["standard_support_workflow"], "model": self.name, "source": self.source}

    def triage(self, ticket: dict[str, Any]) -> dict[str, Any]:
        text = f"{ticket['subject']} {ticket['content']}".lower()
        category = "billing" if re.search(r"bill|charge|payment|invoice|refund|subscription", text) else "access" if re.search(r"access|login|locked|sso|workspace", text) else "data" if re.search(r"export|data|record", text) else "account"
        intent = "duplicate_charge" if re.search(r"duplicate|twice", text) else "refund_request" if "refund" in text else "service_outage" if re.search(r"outage|unavailable|locked out", text) else "support_request"
        high_impact = re.search(r"duplicate.*charge|charge.*twice|refund|outage|unavailable|locked out", text) is not None
        action = "issue_refund" if re.search(r"duplicate.*charge|charge.*twice", text) else "check_refund_status" if "refund" in text else "tier_2_escalation" if re.search(r"outage|unavailable|locked out", text) else "investigate_request"
        reply = f"Thanks for reaching out about {ticket['subject'].lower()}. We’re reviewing the details and will follow up with a verified resolution."
        return {"classification": {"category": category, "intent": intent, "confidence": 0.75, "urgency": ticket["priority"], "sentiment": "neutral"}, "proposed_action": action, "proposed_reply": reply, "requires_approval": high_impact, "model": self.name, "source": self.source}


def load_model(path: str | None) -> InferenceModel:
    if path:
        model_file = Path(path)
        if not model_file.is_file():
            raise RuntimeError(f"RESOLVEOPS_MODEL_PATH does not exist: {model_file}")
        try:
            data = json.loads(model_file.read_text(encoding="utf-8"))
            weights = data["weights"]
            bases = data["resolution_base_hours"]
            if not isinstance(weights, dict) or not isinstance(bases, dict):
                raise ValueError("weights and resolution_base_hours must be objects")
            model = InferenceModel(
                name=str(data["name"]),
                source="artifact",
                intercept=float(data["intercept"]),
                weights={key: float(value) for key, value in weights.items()},
                resolution_base_hours={key: float(value) for key, value in bases.items()},
            )
            if set(model.weights) - set(FEATURE_PATTERNS) or set(model.resolution_base_hours) - {"P1", "P2", "P3"}:
                raise ValueError("model contains unsupported feature or priority names")
            return model
        except (KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
            raise RuntimeError("ResolveOps inference model artifact has an invalid schema.") from exc
    return InferenceModel(
        name="ResolveRisk heuristic baseline",
        source="heuristic-baseline",
        intercept=-2.05,
        weights=DEFAULT_WEIGHTS,
        resolution_base_hours={"P1": 2.4, "P2": 5.2, "P3": 9.8},
    )
