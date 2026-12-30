from __future__ import annotations

import asyncio
import os
from pathlib import Path

import asyncpg

MIGRATIONS_DIR = Path(__file__).resolve().parents[1] / "migrations"

AUDIT_LOG_BACKFILL_SQL = """
DO $$
DECLARE
  default_org UUID;
BEGIN
  IF to_regclass('public.organizations') IS NULL
     OR to_regclass('public.audit_logs') IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'audit_logs'
         AND column_name = 'organization_id'
     ) THEN
    RETURN;
  END IF;

  INSERT INTO public.organizations (id, name, slug)
  VALUES ('00000000-0000-0000-0000-000000000001', 'Default Workspace', 'default')
  ON CONFLICT (slug) DO NOTHING;

  SELECT id INTO default_org FROM public.organizations WHERE slug = 'default';
  IF default_org IS NULL THEN
    RAISE EXCEPTION 'Default workspace is unavailable for audit log backfill';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.audit_logs'::regclass
      AND tgname = 'audit_logs_prevent_mutation'
      AND NOT tgisinternal
  ) THEN
    ALTER TABLE public.audit_logs DISABLE TRIGGER audit_logs_prevent_mutation;
  END IF;

  BEGIN
    IF to_regclass('public.tickets') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'tickets'
           AND column_name = 'organization_id'
       ) THEN
      UPDATE public.audit_logs AS log
      SET organization_id = COALESCE(ticket.organization_id, default_org)
      FROM public.tickets AS ticket
      WHERE log.organization_id IS NULL
        AND ticket.id = log.ticket_id;
    END IF;

    UPDATE public.audit_logs
    SET organization_id = default_org
    WHERE organization_id IS NULL;
  EXCEPTION
    WHEN OTHERS THEN
      IF EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgrelid = 'public.audit_logs'::regclass
          AND tgname = 'audit_logs_prevent_mutation'
          AND NOT tgisinternal
          AND NOT tgenabled = 'O'
      ) THEN
        ALTER TABLE public.audit_logs ENABLE TRIGGER audit_logs_prevent_mutation;
      END IF;
      RAISE;
  END;

  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.audit_logs'::regclass
      AND tgname = 'audit_logs_prevent_mutation'
      AND NOT tgisinternal
      AND NOT tgenabled = 'O'
  ) THEN
    ALTER TABLE public.audit_logs ENABLE TRIGGER audit_logs_prevent_mutation;
  END IF;
END;
$$;
"""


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
        await connection.execute(AUDIT_LOG_BACKFILL_SQL)
        for migration_file in sorted(MIGRATIONS_DIR.glob("*.sql")):
            version = migration_file.stem
            async with connection.transaction():
                applied = await connection.fetchval(
                    "SELECT EXISTS (SELECT 1 FROM public.resolveops_schema_migrations WHERE version=$1)",
                    version,
                )
                if not applied:
                    await connection.execute(migration_file.read_text(encoding="utf-8"))
                    await connection.execute(AUDIT_LOG_BACKFILL_SQL)
                    await connection.execute(
                        "INSERT INTO public.resolveops_schema_migrations(version) VALUES($1)",
                        version,
                    )
    finally:
        await connection.close()


if __name__ == "__main__":
    asyncio.run(main())
