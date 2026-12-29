from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import HTTPException


Operation = Callable[[], Awaitable[dict[str, Any]]]


def request_hash(payload: Any) -> str:
    serialized = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


async def execute_idempotently(
    connection: Any,
    *,
    organization_id: str,
    key: str | None,
    endpoint_scope: str,
    actor_id: str,
    payload: Any,
    operation: Operation,
) -> dict[str, Any]:
    if not key or len(key) > 200 or len(key) < 8:
        raise HTTPException(status_code=400, detail="A valid Idempotency-Key (8–200 characters) is required.")
    if not organization_id:
        raise HTTPException(status_code=403, detail="Workspace membership is required.")
    digest = request_hash(payload)
    created = await connection.fetchrow(
        """INSERT INTO idempotency_keys (organization_id, idempotency_key, endpoint_scope, actor_id, request_hash)
           VALUES ($1::uuid, $2, $3, $4, $5)
           ON CONFLICT (idempotency_key, endpoint_scope, actor_id) DO NOTHING
           RETURNING idempotency_key""",
        organization_id, key, endpoint_scope, actor_id, digest,
    )
    if not created:
        existing = await connection.fetchrow(
            """SELECT request_hash, response_json FROM idempotency_keys
               WHERE idempotency_key=$1 AND endpoint_scope=$2 AND actor_id=$3 AND organization_id=$4::uuid FOR UPDATE""",
            key, endpoint_scope, actor_id, organization_id,
        )
        if not existing:
            raise HTTPException(status_code=409, detail="Idempotent request could not be reconciled; retry with the same key.")
        if existing["request_hash"] != digest:
            raise HTTPException(status_code=409, detail="This Idempotency-Key was already used with a different request.")
        if existing["response_json"] is None:
            raise HTTPException(status_code=409, detail="The original operation did not complete; retry with the same key.")
        return existing["response_json"]

    response = await operation()
    await connection.execute(
        """UPDATE idempotency_keys SET response_json=$4::jsonb, completed_at=now()
           WHERE idempotency_key=$1 AND endpoint_scope=$2 AND actor_id=$3""",
        key, endpoint_scope, actor_id, json.dumps(response, separators=(",", ":")),
    )
    return response
