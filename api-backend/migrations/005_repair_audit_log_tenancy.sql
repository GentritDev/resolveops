-- Repair legacy audit_logs rows that could not be assigned during an earlier
-- tenancy migration. Preserve ticket ownership where available and use the
-- default workspace only for orphaned legacy rows.

DO $$
DECLARE
  default_org UUID;
BEGIN
  INSERT INTO public.organizations (id, name, slug)
  VALUES ('00000000-0000-0000-0000-000000000001', 'Default Workspace', 'default')
  ON CONFLICT (slug) DO NOTHING;

  SELECT id INTO default_org FROM public.organizations WHERE slug = 'default';
  IF default_org IS NULL THEN
    RAISE EXCEPTION 'Default workspace is unavailable for audit log repair';
  END IF;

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
