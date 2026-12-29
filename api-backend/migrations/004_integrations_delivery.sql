-- 004_integrations_delivery.sql
-- Additive Phase 2 migration: organization-scoped integrations and auditable
-- outbound delivery records. Existing tables and rows are preserved.

CREATE TABLE IF NOT EXISTS public.integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT false,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  secret_ciphertext TEXT,
  last_status TEXT NOT NULL DEFAULT 'not_configured',
  last_message TEXT NOT NULL DEFAULT '',
  last_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT integrations_provider_check CHECK (provider IN ('resend','webhook')),
  CONSTRAINT integrations_last_status_check CHECK (last_status IN ('not_configured','configured','active','failed')),
  CONSTRAINT integrations_organization_provider_unique UNIQUE (organization_id, provider)
);
CREATE INDEX IF NOT EXISTS integrations_org_idx ON public.integrations (organization_id);

CREATE TABLE IF NOT EXISTS public.action_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  ticket_id UUID NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  integration_id UUID REFERENCES public.integrations(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  recipient TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  provider_message_id TEXT,
  error_code TEXT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT action_deliveries_provider_check CHECK (provider IN ('resend','webhook')),
  CONSTRAINT action_deliveries_status_check CHECK (status IN ('pending','sent','failed')),
  CONSTRAINT action_deliveries_org_idempotency_unique UNIQUE (organization_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS action_deliveries_org_created_idx ON public.action_deliveries (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS action_deliveries_ticket_idx ON public.action_deliveries (ticket_id, created_at DESC);

-- Public demo workspace used by the landing page's /support/demo intake link.
INSERT INTO public.organizations (name, slug)
VALUES ('ResolveOps Demo', 'demo')
ON CONFLICT (slug) DO NOTHING;
