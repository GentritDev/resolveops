CREATE TABLE IF NOT EXISTS public.tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  subject TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_plan TEXT NOT NULL DEFAULT 'Free',
  order_id TEXT,
  channel TEXT NOT NULL DEFAULT 'Email',
  content TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('P1','P2','P3')),
  status TEXT NOT NULL CHECK (status IN ('NEW','TRIAGED','PENDING_APPROVAL','APPROVED_EXECUTED','REJECTED','ESCALATED')),
  ml_escalation_risk DOUBLE PRECISION CHECK (ml_escalation_risk BETWEEN 0 AND 1),
  ml_resolution_hours DOUBLE PRECISION,
  ml_top_drivers JSONB NOT NULL DEFAULT '[]'::jsonb,
  ai_classification JSONB NOT NULL DEFAULT '{}'::jsonb,
  ai_tool_trace JSONB NOT NULL DEFAULT '[]'::jsonb,
  proposed_reply TEXT NOT NULL DEFAULT '',
  proposed_action TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tickets_status_created_idx ON public.tickets (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  actor_email TEXT NOT NULL DEFAULT '',
  actor_type TEXT NOT NULL CHECK (actor_type IN ('system','ml_scorer','ai_agent','human_operator')),
  from_status TEXT,
  to_status TEXT,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_events_created_idx ON public.audit_events (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_ticket_created_idx ON public.audit_events (ticket_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.resolveops_reject_audit_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.audit_events'::regclass
      AND tgname = 'audit_events_prevent_mutation'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER audit_events_prevent_mutation
      BEFORE UPDATE OR DELETE ON public.audit_events
      FOR EACH ROW EXECUTE FUNCTION public.resolveops_reject_audit_event_mutation();
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.idempotency_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (scope, idempotency_key)
);

CREATE TABLE IF NOT EXISTS public.triage_traces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES public.tickets(id),
  actor_id TEXT NOT NULL,
  model_name TEXT NOT NULL,
  trace JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS triage_traces_ticket_created_idx ON public.triage_traces (ticket_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.approval_decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES public.tickets(id),
  actor_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject','escalate')),
  action TEXT NOT NULL DEFAULT '',
  reply TEXT NOT NULL DEFAULT '',
  previous_state TEXT NOT NULL,
  next_state TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS approval_decisions_ticket_created_idx ON public.approval_decisions (ticket_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_event_id UUID UNIQUE,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  ticket_id UUID NOT NULL,
  previous_state TEXT,
  next_state TEXT,
  idempotency_key TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_ticket_created_idx ON public.audit_logs (ticket_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.resolveops_reject_audit_log_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.audit_logs'::regclass
      AND tgname = 'audit_logs_prevent_mutation'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER audit_logs_prevent_mutation
      BEFORE UPDATE OR DELETE ON public.audit_logs
      FOR EACH ROW EXECUTE FUNCTION public.resolveops_reject_audit_log_mutation();
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolveops_sync_audit_event()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.audit_logs (
    source_event_id, actor_id, action, ticket_id, previous_state, next_state,
    idempotency_key, payload, created_at
  ) VALUES (
    NEW.id, NEW.actor_id, NEW.event_type, NEW.ticket_id, NEW.from_status,
    NEW.to_status, NEW.payload->>'idempotency_key', NEW.payload, NEW.created_at
  ) ON CONFLICT (source_event_id) DO NOTHING;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.audit_events'::regclass
      AND tgname = 'audit_events_sync_to_audit_logs'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER audit_events_sync_to_audit_logs
      AFTER INSERT ON public.audit_events
      FOR EACH ROW EXECUTE FUNCTION public.resolveops_sync_audit_event();
  END IF;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'audit_logs'
      AND column_name = 'organization_id'
  ) THEN
    INSERT INTO public.audit_logs (
      source_event_id, actor_id, action, ticket_id, previous_state, next_state,
      idempotency_key, payload, created_at, organization_id
    )
    SELECT e.id, e.actor_id, e.event_type, e.ticket_id, e.from_status, e.to_status,
           e.payload->>'idempotency_key', e.payload, e.created_at,
           COALESCE(
             e.organization_id,
             t.organization_id,
             (SELECT id FROM public.organizations WHERE slug = 'default' LIMIT 1)
           )
    FROM public.audit_events e
    LEFT JOIN public.tickets t ON t.id = e.ticket_id
    ON CONFLICT (source_event_id) DO NOTHING;
  ELSE
    INSERT INTO public.audit_logs (
      source_event_id, actor_id, action, ticket_id, previous_state, next_state,
      idempotency_key, payload, created_at
    )
    SELECT e.id, e.actor_id, e.event_type, e.ticket_id, e.from_status, e.to_status,
           e.payload->>'idempotency_key', e.payload, e.created_at
    FROM public.audit_events e
    ON CONFLICT (source_event_id) DO NOTHING;
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL,
  endpoint_scope TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT idempotency_keys_key_scope_actor_unique
    UNIQUE (idempotency_key, endpoint_scope, actor_id)
);
CREATE INDEX IF NOT EXISTS idempotency_keys_created_idx ON public.idempotency_keys (created_at DESC);
