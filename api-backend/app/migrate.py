from __future__ import annotations

import asyncio
import os
from pathlib import Path

import asyncpg

MIGRATIONS_DIR = Path(__file__).resolve().parents[1] / "migrations"


async def main() -> None:
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise RuntimeError("DATABASE_URL is required to apply ResolveOps migrations.")
    connection = await asyncpg.connect(database_url, command_timeout=60)
    try:
        await connection.execute(
            "CREATE TABLE IF NOT EXISTS public.resolveops_schema_migrations "
            "(version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"
        )
        for migration_file in sorted(MIGRATIONS_DIR.glob("*.sql")):
            version = migration_file.stem
            async with connection.transaction():
                applied = await connection.fetchval(
                    "SELECT EXISTS (SELECT 1 FROM public.resolveops_schema_migrations WHERE version=$1)",
                    version,
                )
                if not applied:
                    await connection.execute(migration_file.read_text(encoding="utf-8"))
                    await connection.execute(
                        "INSERT INTO public.resolveops_schema_migrations(version) VALUES($1)",
                        version,
                    )
    finally:
        await connection.close()


if __name__ == "__main__":
    asyncio.run(main())
