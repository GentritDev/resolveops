-- 003_multi_tenancy_state_machine.sql
-- Additive multi-tenancy + strict ticket state machine migration.
-- Preserves all existing rows and backfills them into a default workspace.

CREATE TABLE IF NOT EXISTS public.organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.organization_members (
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','operator')),
  email TEXT NOT NULL DEFAULT '',
  full_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id),
  CONSTRAINT organization_members_single_workspace UNIQUE (user_id)
);
CREATE INDEX IF NOT EXISTS organization_members_org_idx ON public.organization_members (organization_id, created_at ASC);

CREATE TABLE IF NOT EXISTS public.organization_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator' CHECK (role IN ('owner','admin','operator')),
  token TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS organization_invitations_org_idx ON public.organization_invitations (organization_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.intake_rate_limits (
  bucket_key TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_key, window_start)
);

INSERT INTO public.organizations (id, name, slug)
VALUES ('00000000-0000-0000-0000-000000000001', 'Default Workspace', 'default')
ON CONFLICT (slug) DO NOTHING;

ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id);
ALTER TABLE public.triage_traces ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id);
ALTER TABLE public.approval_decisions ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id);
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id);
ALTER TABLE public.idempotency_keys ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id);
ALTER TABLE public.audit_events ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id);
ALTER TABLE public.idempotency_records ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id);

CREATE OR REPLACE FUNCTION public.resolveops_sync_audit_event()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  resolved_organization_id UUID;
BEGIN
  SELECT organization_id INTO resolved_organization_id
  FROM public.tickets
  WHERE id = NEW.ticket_id;

  INSERT INTO public.audit_logs (
    source_event_id, actor_id, action, ticket_id, previous_state, next_state,
    idempotency_key, payload, created_at, organization_id
  ) VALUES (
    NEW.id, NEW.actor_id, NEW.event_type, NEW.ticket_id, NEW.from_status,
    NEW.to_status, NEW.payload->>'idempotency_key', NEW.payload, NEW.created_at,
    COALESCE(NEW.organization_id, resolved_organization_id)
  ) ON CONFLICT (source_event_id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- Backfill existing rows into the default workspace. audit_events/audit_logs are
-- append-only, so their mutation triggers are paused for the duration of this single update.
DO $$
DECLARE
  default_org UUID;
BEGIN
  SELECT id INTO default_org FROM public.organizations WHERE slug = 'default';

  UPDATE public.tickets SET organization_id = default_org WHERE organization_id IS NULL;
  UPDATE public.triage_traces SET organization_id = default_org WHERE organization_id IS NULL;
  UPDATE public.approval_decisions SET organization_id = default_org WHERE organization_id IS NULL;
  UPDATE public.idempotency_keys SET organization_id = default_org WHERE organization_id IS NULL;
  UPDATE public.idempotency_records SET organization_id = default_org WHERE organization_id IS NULL;

  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.audit_events'::regclass AND tgname = 'audit_events_prevent_mutation' AND NOT tgisinternal) THEN
    ALTER TABLE public.audit_events DISABLE TRIGGER audit_events_prevent_mutation;
    UPDATE public.audit_events SET organization_id = default_org WHERE organization_id IS NULL;
    ALTER TABLE public.audit_events ENABLE TRIGGER audit_events_prevent_mutation;
  ELSE
    UPDATE public.audit_events SET organization_id = default_org WHERE organization_id IS NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.audit_logs'::regclass AND tgname = 'audit_logs_prevent_mutation' AND NOT tgisinternal) THEN
    ALTER TABLE public.audit_logs DISABLE TRIGGER audit_logs_prevent_mutation;
    UPDATE public.audit_logs AS log
    SET organization_id = COALESCE(ticket.organization_id, default_org)
    FROM public.tickets AS ticket
    WHERE log.organization_id IS NULL
      AND ticket.id = log.ticket_id;
    UPDATE public.audit_logs SET organization_id = default_org WHERE organization_id IS NULL;
    ALTER TABLE public.audit_logs ENABLE TRIGGER audit_logs_prevent_mutation;
  ELSE
    UPDATE public.audit_logs AS log
    SET organization_id = COALESCE(ticket.organization_id, default_org)
    FROM public.tickets AS ticket
    WHERE log.organization_id IS NULL
      AND ticket.id = log.ticket_id;
    UPDATE public.audit_logs SET organization_id = default_org WHERE organization_id IS NULL;
  END IF;
END;
$$;

ALTER TABLE public.tickets ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.triage_traces ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.approval_decisions ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.audit_logs ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.idempotency_keys ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.audit_events ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.idempotency_records ALTER COLUMN organization_id SET NOT NULL;

ALTER TABLE public.approval_decisions DROP CONSTRAINT IF EXISTS approval_decisions_decision_check;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.approval_decisions'::regclass
      AND conname = 'approval_decisions_decision_check'
  ) THEN
    ALTER TABLE public.approval_decisions
      ADD CONSTRAINT approval_decisions_decision_check
      CHECK (decision IN ('triage','submit_for_review','approve','reject','escalate','execute','execution_succeeded','execution_failed'));
  END IF;
END;
$$;

ALTER TABLE public.tickets DROP CONSTRAINT IF EXISTS tickets_status_check;

-- Record the legacy APPROVED_EXECUTED -> EXECUTED migration in both audit trails
-- and the decision ledger before rewriting the stored status.
INSERT INTO public.audit_events (ticket_id, actor_id, actor_email, actor_type, from_status, to_status, event_type, payload, organization_id)
SELECT t.id, 'resolveops-migration', '', 'system', 'APPROVED_EXECUTED', 'EXECUTED', 'status_migration',
       jsonb_build_object('reason', 'Migrated legacy APPROVED_EXECUTED status to EXECUTED under the strict state machine', 'migration', '003_multi_tenancy_state_machine'),
       t.organization_id
FROM public.tickets t
WHERE t.status = 'APPROVED_EXECUTED'
  AND NOT EXISTS (
    SELECT 1 FROM public.audit_events a
    WHERE a.ticket_id = t.id AND a.event_type = 'status_migration' AND a.from_status = 'APPROVED_EXECUTED' AND a.to_status = 'EXECUTED'
  );

INSERT INTO public.approval_decisions (ticket_id, actor_id, decision, action, reply, previous_state, next_state, idempotency_key, organization_id)
SELECT t.id, 'resolveops-migration', 'execution_succeeded', t.proposed_action, t.proposed_reply, 'APPROVED_EXECUTED', 'EXECUTED',
       'migration:003:' || t.id::text, t.organization_id
FROM public.tickets t
WHERE t.status = 'APPROVED_EXECUTED'
  AND NOT EXISTS (
    SELECT 1 FROM public.approval_decisions d
    WHERE d.ticket_id = t.id AND d.idempotency_key = 'migration:003:' || t.id::text
  );

UPDATE public.tickets SET status = 'EXECUTED', updated_at = now() WHERE status = 'APPROVED_EXECUTED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.tickets'::regclass
      AND conname = 'tickets_status_check'
  ) THEN
    ALTER TABLE public.tickets
      ADD CONSTRAINT tickets_status_check
      CHECK (status IN ('NEW','TRIAGED','PENDING_APPROVAL','APPROVED','EXECUTING','EXECUTED','FAILED','REJECTED','ESCALATED'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS tickets_org_status_created_idx ON public.tickets (organization_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS triage_traces_org_ticket_idx ON public.triage_traces (organization_id, ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS approval_decisions_org_ticket_idx ON public.approval_decisions (organization_id, ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_org_created_idx ON public.audit_logs (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_org_created_idx ON public.audit_events (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idempotency_keys_org_idx ON public.idempotency_keys (organization_id);
CREATE INDEX IF NOT EXISTS idempotency_records_org_idx ON public.idempotency_records (organization_id);
