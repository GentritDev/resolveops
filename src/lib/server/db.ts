import { neon } from '@neondatabase/serverless'

export type SqlClient = {
  query<T = Record<string, unknown>>(query: string, params?: unknown[]): Promise<T[]>
  transaction<T = Record<string, unknown>>(queries: Promise<T[]>[]): Promise<T[][]>
}

const PHASE_2_MIGRATION_VERSION = '004_integrations_delivery'

export function getSql(): SqlClient {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('Neon is connected, but DATABASE_URL is not available to this app runtime yet.')
  return neon(url) as unknown as SqlClient
}

const baseSchema = [
  `CREATE TABLE IF NOT EXISTS public.organizations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS public.organization_members (organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE, user_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','admin','operator')), email TEXT NOT NULL DEFAULT '', full_name TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (organization_id, user_id), CONSTRAINT organization_members_single_workspace UNIQUE (user_id))`,
  `CREATE TABLE IF NOT EXISTS public.organization_invitations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE, email TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'operator' CHECK (role IN ('owner','admin','operator')), token TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL, accepted_at TIMESTAMPTZ, created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS public.intake_rate_limits (bucket_key TEXT NOT NULL, window_start TIMESTAMPTZ NOT NULL, request_count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (bucket_key, window_start))`,
  `INSERT INTO public.organizations (id, name, slug) VALUES ('00000000-0000-0000-0000-000000000001', 'Default Workspace', 'default') ON CONFLICT (slug) DO NOTHING`,
  `CREATE TABLE IF NOT EXISTS public.tickets (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id), code TEXT NOT NULL UNIQUE, subject TEXT NOT NULL, customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, customer_plan TEXT NOT NULL DEFAULT 'Free', order_id TEXT, channel TEXT NOT NULL DEFAULT 'Email', content TEXT NOT NULL, priority TEXT NOT NULL CHECK (priority IN ('P1','P2','P3')), status TEXT NOT NULL CHECK (status IN ('NEW','TRIAGED','PENDING_APPROVAL','APPROVED','EXECUTING','EXECUTED','FAILED','REJECTED','ESCALATED')), ml_escalation_risk DOUBLE PRECISION CHECK (ml_escalation_risk BETWEEN 0 AND 1), ml_resolution_hours DOUBLE PRECISION, ml_top_drivers JSONB NOT NULL DEFAULT '[]'::jsonb, ai_classification JSONB NOT NULL DEFAULT '{}'::jsonb, ai_tool_trace JSONB NOT NULL DEFAULT '[]'::jsonb, proposed_reply TEXT NOT NULL DEFAULT '', proposed_action TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS public.integrations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE, provider TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT false, config JSONB NOT NULL DEFAULT '{}'::jsonb, secret_ciphertext TEXT, last_status TEXT NOT NULL DEFAULT 'not_configured', last_message TEXT NOT NULL DEFAULT '', last_checked_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), CONSTRAINT integrations_provider_check CHECK (provider IN ('resend','webhook')), CONSTRAINT integrations_last_status_check CHECK (last_status IN ('not_configured','configured','active','failed')), CONSTRAINT integrations_organization_provider_unique UNIQUE (organization_id, provider))`,
  `CREATE TABLE IF NOT EXISTS public.action_deliveries (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE, ticket_id UUID NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE, integration_id UUID REFERENCES public.integrations(id) ON DELETE SET NULL, provider TEXT NOT NULL, idempotency_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', recipient TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '', provider_message_id TEXT, error_code TEXT, error_message TEXT, attempts INTEGER NOT NULL DEFAULT 1, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), CONSTRAINT action_deliveries_provider_check CHECK (provider IN ('resend','webhook')), CONSTRAINT action_deliveries_status_check CHECK (status IN ('pending','sent','failed')), CONSTRAINT action_deliveries_org_idempotency_unique UNIQUE (organization_id, idempotency_key))`,
  `CREATE INDEX IF NOT EXISTS integrations_org_idx ON public.integrations (organization_id)`,
  `CREATE INDEX IF NOT EXISTS action_deliveries_org_created_idx ON public.action_deliveries (organization_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS action_deliveries_ticket_idx ON public.action_deliveries (ticket_id, created_at DESC)`,
  `INSERT INTO public.organizations (name, slug) VALUES ('ResolveOps Demo', 'demo') ON CONFLICT (slug) DO NOTHING`,
  `CREATE TABLE IF NOT EXISTS public.audit_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id), ticket_id UUID NOT NULL, actor_id TEXT NOT NULL, actor_email TEXT NOT NULL DEFAULT '', actor_type TEXT NOT NULL CHECK (actor_type IN ('system','ml_scorer','ai_agent','human_operator')), from_status TEXT, to_status TEXT, event_type TEXT NOT NULL, payload JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS public.audit_logs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id), source_event_id UUID UNIQUE, actor_id TEXT NOT NULL, action TEXT NOT NULL, ticket_id UUID NOT NULL, previous_state TEXT, next_state TEXT, idempotency_key TEXT, payload JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS public.idempotency_records (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id), scope TEXT NOT NULL, idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL, response_json JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(scope, idempotency_key))`,
  `CREATE TABLE IF NOT EXISTS public.idempotency_keys (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id), idempotency_key TEXT NOT NULL, endpoint_scope TEXT NOT NULL, actor_id TEXT NOT NULL, request_hash TEXT NOT NULL, response_json JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), completed_at TIMESTAMPTZ, CONSTRAINT idempotency_keys_key_scope_actor_unique UNIQUE (idempotency_key, endpoint_scope, actor_id))`,
  `CREATE TABLE IF NOT EXISTS public.triage_traces (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id), ticket_id UUID NOT NULL REFERENCES public.tickets(id), actor_id TEXT NOT NULL, model_name TEXT NOT NULL, trace JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS public.approval_decisions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id), ticket_id UUID NOT NULL REFERENCES public.tickets(id), actor_id TEXT NOT NULL, decision TEXT NOT NULL CHECK (decision IN ('triage','submit_for_review','approve','reject','escalate','execute','execution_succeeded','execution_failed')), action TEXT NOT NULL DEFAULT '', reply TEXT NOT NULL DEFAULT '', previous_state TEXT NOT NULL, next_state TEXT NOT NULL, idempotency_key TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), execution_status TEXT NOT NULL DEFAULT 'not_requested' CHECK (execution_status IN ('not_requested','dispatched','succeeded','failed')), execution_details JSONB NOT NULL DEFAULT '{}'::jsonb, execution_updated_at TIMESTAMPTZ)`,
  `CREATE TABLE IF NOT EXISTS public.resolveops_schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS tickets_status_created_idx ON public.tickets (status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS tickets_org_status_created_idx ON public.tickets (organization_id, status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS audit_events_created_idx ON public.audit_events (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS audit_events_ticket_created_idx ON public.audit_events (ticket_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS audit_events_org_created_idx ON public.audit_events (organization_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS audit_logs_org_created_idx ON public.audit_logs (organization_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS triage_traces_org_ticket_idx ON public.triage_traces (organization_id, ticket_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS approval_decisions_org_ticket_idx ON public.approval_decisions (organization_id, ticket_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idempotency_records_org_idx ON public.idempotency_records (organization_id)`,
  `CREATE INDEX IF NOT EXISTS organization_invitations_org_idx ON public.organization_invitations (organization_id, created_at DESC)`,
  `CREATE OR REPLACE FUNCTION public.resolveops_reject_audit_event_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit_events is append-only'; END; $$`,
  `CREATE OR REPLACE FUNCTION public.resolveops_reject_audit_log_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END; $$`,
  `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.audit_events'::regclass AND tgname='audit_events_prevent_mutation' AND NOT tgisinternal) THEN CREATE TRIGGER audit_events_prevent_mutation BEFORE UPDATE OR DELETE ON public.audit_events FOR EACH ROW EXECUTE FUNCTION public.resolveops_reject_audit_event_mutation(); END IF; END; $$`,
  `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.audit_logs'::regclass AND tgname='audit_logs_prevent_mutation' AND NOT tgisinternal) THEN CREATE TRIGGER audit_logs_prevent_mutation BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.resolveops_reject_audit_log_mutation(); END IF; END; $$`,
  `CREATE OR REPLACE FUNCTION public.resolveops_sync_audit_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.audit_logs (source_event_id, actor_id, action, ticket_id, previous_state, next_state, idempotency_key, payload, created_at, organization_id) VALUES (NEW.id, NEW.actor_id, NEW.event_type, NEW.ticket_id, NEW.from_status, NEW.to_status, NEW.payload->>'idempotency_key', NEW.payload, NEW.created_at, NEW.organization_id) ON CONFLICT (source_event_id) DO NOTHING; RETURN NEW; END; $$`,
  `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.audit_events'::regclass AND tgname='audit_events_sync_to_audit_logs' AND NOT tgisinternal) THEN CREATE TRIGGER audit_events_sync_to_audit_logs AFTER INSERT ON public.audit_events FOR EACH ROW EXECUTE FUNCTION public.resolveops_sync_audit_event(); END IF; END; $$`,
]

// Mirrors api-backend/migrations/003_multi_tenancy_state_machine.sql for databases
// that have not been upgraded through the Python migration runner yet.
const migrationStatements = [
  `CREATE TABLE IF NOT EXISTS public.organizations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS public.organization_members (organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE, user_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','admin','operator')), email TEXT NOT NULL DEFAULT '', full_name TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (organization_id, user_id), CONSTRAINT organization_members_single_workspace UNIQUE (user_id))`,
  `CREATE TABLE IF NOT EXISTS public.organization_invitations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE, email TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'operator' CHECK (role IN ('owner','admin','operator')), token TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL, accepted_at TIMESTAMPTZ, created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS public.intake_rate_limits (bucket_key TEXT NOT NULL, window_start TIMESTAMPTZ NOT NULL, request_count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (bucket_key, window_start))`,
  `INSERT INTO public.organizations (id, name, slug) VALUES ('00000000-0000-0000-0000-000000000001', 'Default Workspace', 'default') ON CONFLICT (slug) DO NOTHING`,
  `ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id)`,
  `ALTER TABLE public.triage_traces ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id)`,
  `ALTER TABLE public.approval_decisions ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id)`,
  `ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id)`,
  `ALTER TABLE public.idempotency_keys ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id)`,
  `ALTER TABLE public.audit_events ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id)`,
  `ALTER TABLE public.idempotency_records ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id)`,
  `CREATE OR REPLACE FUNCTION public.resolveops_sync_audit_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.audit_logs (source_event_id, actor_id, action, ticket_id, previous_state, next_state, idempotency_key, payload, created_at, organization_id) VALUES (NEW.id, NEW.actor_id, NEW.event_type, NEW.ticket_id, NEW.from_status, NEW.to_status, NEW.payload->>'idempotency_key', NEW.payload, NEW.created_at, NEW.organization_id) ON CONFLICT (source_event_id) DO NOTHING; RETURN NEW; END; $$`,
  `DO $$ DECLARE default_org UUID; BEGIN SELECT id INTO default_org FROM public.organizations WHERE slug = 'default'; UPDATE public.tickets SET organization_id = default_org WHERE organization_id IS NULL; UPDATE public.triage_traces SET organization_id = default_org WHERE organization_id IS NULL; UPDATE public.approval_decisions SET organization_id = default_org WHERE organization_id IS NULL; UPDATE public.idempotency_keys SET organization_id = default_org WHERE organization_id IS NULL; UPDATE public.idempotency_records SET organization_id = default_org WHERE organization_id IS NULL; IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.audit_events'::regclass AND tgname = 'audit_events_prevent_mutation' AND NOT tgisinternal) THEN ALTER TABLE public.audit_events DISABLE TRIGGER audit_events_prevent_mutation; UPDATE public.audit_events SET organization_id = default_org WHERE organization_id IS NULL; ALTER TABLE public.audit_events ENABLE TRIGGER audit_events_prevent_mutation; ELSE UPDATE public.audit_events SET organization_id = default_org WHERE organization_id IS NULL; END IF; IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.audit_logs'::regclass AND tgname = 'audit_logs_prevent_mutation' AND NOT tgisinternal) THEN ALTER TABLE public.audit_logs DISABLE TRIGGER audit_logs_prevent_mutation; UPDATE public.audit_logs SET organization_id = default_org WHERE organization_id IS NULL; ALTER TABLE public.audit_logs ENABLE TRIGGER audit_logs_prevent_mutation; ELSE UPDATE public.audit_logs SET organization_id = default_org WHERE organization_id IS NULL; END IF; END; $$`,
  `ALTER TABLE public.tickets ALTER COLUMN organization_id SET NOT NULL`,
  `ALTER TABLE public.triage_traces ALTER COLUMN organization_id SET NOT NULL`,
  `ALTER TABLE public.approval_decisions ALTER COLUMN organization_id SET NOT NULL`,
  `ALTER TABLE public.audit_logs ALTER COLUMN organization_id SET NOT NULL`,
  `ALTER TABLE public.idempotency_keys ALTER COLUMN organization_id SET NOT NULL`,
  `ALTER TABLE public.audit_events ALTER COLUMN organization_id SET NOT NULL`,
  `ALTER TABLE public.idempotency_records ALTER COLUMN organization_id SET NOT NULL`,
  `ALTER TABLE public.approval_decisions DROP CONSTRAINT IF EXISTS approval_decisions_decision_check`,
  `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.approval_decisions'::regclass AND conname = 'approval_decisions_decision_check') THEN ALTER TABLE public.approval_decisions ADD CONSTRAINT approval_decisions_decision_check CHECK (decision IN ('triage','submit_for_review','approve','reject','escalate','execute','execution_succeeded','execution_failed')); END IF; END; $$`,
  `ALTER TABLE public.tickets DROP CONSTRAINT IF EXISTS tickets_status_check`,
  `INSERT INTO public.audit_events (ticket_id, actor_id, actor_email, actor_type, from_status, to_status, event_type, payload, organization_id) SELECT t.id, 'resolveops-migration', '', 'system', 'APPROVED_EXECUTED', 'EXECUTED', 'status_migration', jsonb_build_object('reason', 'Migrated legacy APPROVED_EXECUTED status to EXECUTED under the strict state machine', 'migration', '003_multi_tenancy_state_machine'), t.organization_id FROM public.tickets t WHERE t.status = 'APPROVED_EXECUTED' AND NOT EXISTS (SELECT 1 FROM public.audit_events a WHERE a.ticket_id = t.id AND a.event_type = 'status_migration' AND a.from_status = 'APPROVED_EXECUTED' AND a.to_status = 'EXECUTED')`,
  `INSERT INTO public.approval_decisions (ticket_id, actor_id, decision, action, reply, previous_state, next_state, idempotency_key, organization_id) SELECT t.id, 'resolveops-migration', 'execution_succeeded', t.proposed_action, t.proposed_reply, 'APPROVED_EXECUTED', 'EXECUTED', 'migration:003:' || t.id::text, t.organization_id FROM public.tickets t WHERE t.status = 'APPROVED_EXECUTED' AND NOT EXISTS (SELECT 1 FROM public.approval_decisions d WHERE d.ticket_id = t.id AND d.idempotency_key = 'migration:003:' || t.id::text)`,
  `UPDATE public.tickets SET status = 'EXECUTED', updated_at = now() WHERE status = 'APPROVED_EXECUTED'`,
  `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tickets'::regclass AND conname = 'tickets_status_check') THEN ALTER TABLE public.tickets ADD CONSTRAINT tickets_status_check CHECK (status IN ('NEW','TRIAGED','PENDING_APPROVAL','APPROVED','EXECUTING','EXECUTED','FAILED','REJECTED','ESCALATED')); END IF; END; $$`,
  `CREATE INDEX IF NOT EXISTS tickets_org_status_created_idx ON public.tickets (organization_id, status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS triage_traces_org_ticket_idx ON public.triage_traces (organization_id, ticket_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS approval_decisions_org_ticket_idx ON public.approval_decisions (organization_id, ticket_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS audit_logs_org_created_idx ON public.audit_logs (organization_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS audit_events_org_created_idx ON public.audit_events (organization_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idempotency_keys_org_idx ON public.idempotency_keys (organization_id)`,
  `CREATE INDEX IF NOT EXISTS idempotency_records_org_idx ON public.idempotency_records (organization_id)`,
]

// Mirrors api-backend/migrations/004_integrations_delivery.sql for databases
// that have not been upgraded through the Python migration runner yet.
const integrationStatements = [
  `CREATE TABLE IF NOT EXISTS public.integrations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE, provider TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT false, config JSONB NOT NULL DEFAULT '{}'::jsonb, secret_ciphertext TEXT, last_status TEXT NOT NULL DEFAULT 'not_configured', last_message TEXT NOT NULL DEFAULT '', last_checked_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), CONSTRAINT integrations_provider_check CHECK (provider IN ('resend','webhook')), CONSTRAINT integrations_last_status_check CHECK (last_status IN ('not_configured','configured','active','failed')), CONSTRAINT integrations_organization_provider_unique UNIQUE (organization_id, provider))`,
  `CREATE INDEX IF NOT EXISTS integrations_org_idx ON public.integrations (organization_id)`,
  `CREATE TABLE IF NOT EXISTS public.action_deliveries (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE, ticket_id UUID NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE, integration_id UUID REFERENCES public.integrations(id) ON DELETE SET NULL, provider TEXT NOT NULL, idempotency_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', recipient TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '', provider_message_id TEXT, error_code TEXT, error_message TEXT, attempts INTEGER NOT NULL DEFAULT 1, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), CONSTRAINT action_deliveries_provider_check CHECK (provider IN ('resend','webhook')), CONSTRAINT action_deliveries_status_check CHECK (status IN ('pending','sent','failed')), CONSTRAINT action_deliveries_org_idempotency_unique UNIQUE (organization_id, idempotency_key))`,
  `CREATE INDEX IF NOT EXISTS action_deliveries_org_created_idx ON public.action_deliveries (organization_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS action_deliveries_ticket_idx ON public.action_deliveries (ticket_id, created_at DESC)`,
  `INSERT INTO public.organizations (name, slug) VALUES ('ResolveOps Demo', 'demo') ON CONFLICT (slug) DO NOTHING`,
]

const migrations: Array<{ version: string; statements: string[] }> = [
  { version: '003_multi_tenancy_state_machine', statements: migrationStatements },
  { version: PHASE_2_MIGRATION_VERSION, statements: integrationStatements },
]

let schemaReady: Promise<void> | undefined

async function initializeSchema(sql: SqlClient) {
  for (const statement of baseSchema) await sql.query(statement)
  for (const migration of migrations) {
    const applied = await sql.query<{ version: string }>(
      'SELECT version FROM public.resolveops_schema_migrations WHERE version = $1 LIMIT 1',
      [migration.version],
    )
    if (applied.length > 0) continue
    for (const statement of migration.statements) await sql.query(statement)
    await sql.query(
      'INSERT INTO public.resolveops_schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
      [migration.version],
    )
  }
}

export async function ensureDatabase() {
  if (!schemaReady) {
    const sql = getSql()
    schemaReady = initializeSchema(sql).catch((error) => {
      schemaReady = undefined
      throw error
    })
  }
  await schemaReady
  return getSql()
}
