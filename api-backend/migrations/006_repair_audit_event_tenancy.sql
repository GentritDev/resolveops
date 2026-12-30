-- Repair audit-event tenancy and ensure trigger inserts inherit the linked
-- ticket's organization when an older caller supplied no organization_id.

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

DO $$
DECLARE
  default_org UUID;
BEGIN
  INSERT INTO public.organizations (id, name, slug)
  VALUES ('00000000-0000-0000-0000-000000000001', 'Default Workspace', 'default')
  ON CONFLICT (slug) DO NOTHING;

  SELECT id INTO default_org FROM public.organizations WHERE slug = 'default';

  UPDATE public.audit_events AS event
  SET organization_id = COALESCE(ticket.organization_id, default_org)
  FROM public.tickets AS ticket
  WHERE event.organization_id IS NULL
    AND ticket.id = event.ticket_id;

  UPDATE public.audit_events
  SET organization_id = default_org
  WHERE organization_id IS NULL;

  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.audit_logs'::regclass
      AND tgname = 'audit_logs_prevent_mutation'
      AND NOT tgisinternal
  ) THEN
    ALTER TABLE public.audit_logs DISABLE TRIGGER audit_logs_prevent_mutation;
  END IF;

  UPDATE public.audit_logs AS log
  SET organization_id = COALESCE(ticket.organization_id, default_org)
  FROM public.tickets AS ticket
  WHERE log.organization_id IS NULL
    AND ticket.id = log.ticket_id;

  UPDATE public.audit_logs
  SET organization_id = default_org
  WHERE organization_id IS NULL;

  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.audit_logs'::regclass
      AND tgname = 'audit_logs_prevent_mutation'
      AND NOT tgisinternal
  ) THEN
    ALTER TABLE public.audit_logs ENABLE TRIGGER audit_logs_prevent_mutation;
  END IF;
END;
$$;
