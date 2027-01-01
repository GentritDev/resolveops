from __future__ import annotations

import json
import os

import asyncpg


def _encode_json(value: object) -> str:
    if isinstance(value, str):
        return value
    return json.dumps(value)


async def _configure_connection(connection: asyncpg.Connection) -> None:
    await connection.set_type_codec(
        "json", schema="pg_catalog", encoder=_encode_json, decoder=json.loads, format="text"
    )
    await connection.set_type_codec(
        "jsonb", schema="pg_catalog", encoder=_encode_json, decoder=json.loads, format="text"
    )


async def create_pool(database_url: str | None = None) -> asyncpg.Pool:
    dsn = database_url or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("DATABASE_URL is required for the ResolveOps API.")
    return await asyncpg.create_pool(
        dsn=dsn,
        min_size=int(os.environ.get("DB_POOL_MIN_SIZE", "1")),
        max_size=int(os.environ.get("DB_POOL_MAX_SIZE", "10")),
        command_timeout=float(os.environ.get("DB_COMMAND_TIMEOUT_SECONDS", "20")),
        init=_configure_connection,
    )
