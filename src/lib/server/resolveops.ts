import { randomUUID } from 'node:crypto'
import type { TicketStatus, TransitionAction } from '@/src/lib/ticket-state'
import type { SqlClient } from './db'
import { HttpError } from './http'

export { ensureDatabase, getSql, type SqlClient } from './db'
export { boundedString, errorResponse, HttpError, requestHash, safeJson, readJsonObject, isEmail, isUuid, requestOrigin } from './http'
export { readIdempotent, saveIdempotent } from './idempotency'

export type Actor = { id: string; email: string }
export type AuditActorType = 'system' | 'ml_scorer' | 'ai_agent' | 'human_operator'

export type TicketRow = {
  id: string
  organization_id: string
  code: string
  subject: string
  customer_name: string
  customer_email: string
  customer_plan: string
  order_id: string | null
  channel: string
  content: string
  priority: 'P1' | 'P2' | 'P3'
  status: TicketStatus
  ml_escalation_risk: number | null
  ml_resolution_hours: number | null
  ml_top_drivers: string[]
  ai_classification: Record<string, unknown>
  ai_tool_trace: Array<Record<string, unknown>>
  proposed_reply: string
  proposed_action: string
  created_at: string
  updated_at: string
}

export const ticketColumns =
  'id, organization_id, code, subject, customer_name, customer_email, customer_plan, order_id, channel, content, priority, status, ml_escalation_risk, ml_resolution_hours, ml_top_drivers, ai_classification, ai_tool_trace, proposed_reply, proposed_action, created_at, updated_at'

export function toTicket(row: TicketRow) {
  return {
    id: row.code,
    name: row.customer_name,
    email: row.customer_email,
    subject: row.subject,
    body: row.content,
    channel: row.channel,
    priority: row.priority,
    status: row.status,
    risk: Math.round((row.ml_escalation_risk ?? 0) * 100),
    hours: row.ml_resolution_hours ?? 0,
    category: String(row.ai_classification?.category ?? 'Support'),
    created: new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(
      -Math.max(0, Math.floor((Date.now() - new Date(row.created_at).getTime()) / 60000)),
      'minute',
    ),
    order: row.order_id ?? '—',
    reply: row.proposed_reply,
    action: row.proposed_action,
    reasons: Array.isArray(row.ml_top_drivers) ? row.ml_top_drivers : [],
    plan: row.customer_plan,
    riskDrivers: row.ml_top_drivers,
    classification: row.ai_classification,
    toolTrace: row.ai_tool_trace,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function makeCode() {
  return `RSL-${randomUUID().slice(0, 8).toUpperCase()}`
}

export async function getTicketRows(sql: SqlClient, organizationId: string) {
  return sql.query<TicketRow>(
    `SELECT ${ticketColumns} FROM public.tickets WHERE organization_id = $1::uuid ORDER BY created_at DESC`,
    [organizationId],
  )
}

export async function findTicket(sql: SqlClient, organizationId: string, codeOrId: string) {
  const rows = await sql.query<TicketRow>(
    `SELECT ${ticketColumns} FROM public.tickets WHERE organization_id = $1::uuid AND (code = $2 OR id::text = $2) LIMIT 1`,
    [organizationId, codeOrId],
  )
  if (!rows[0]) throw new HttpError('Ticket not found.', 404)
  return rows[0]
}

export async function appendAudit(
  sql: SqlClient,
  organizationId: string,
  input: {
    ticketId: string
    actor: { id: string; email?: string }
    actorType: AuditActorType
    from?: string | null
    to?: string | null
    eventType: string
    payload?: unknown
  },
) {
  await sql.query(
    `INSERT INTO public.audit_events (organization_id, ticket_id, actor_id, actor_email, actor_type, from_status, to_status, event_type, payload)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      organizationId,
      input.ticketId,
      input.actor.id,
      input.actor.email ?? '',
      input.actorType,
      input.from ?? null,
      input.to ?? null,
      input.eventType,
      JSON.stringify(input.payload ?? {}),
    ],
  )
}

export type TransitionTicketInput = {
  organizationId: string
  ticket: TicketRow
  next: TicketStatus
  transition: Exclude<TransitionAction, 'execute'>
  reply: string
  actionName: string
  actor: Actor
  idempotencyKey: string
}

// Applies a human decision transition atomically, writing approval_decisions and
// the immutable audit trail only if the ticket is still in the expected state.
export async function transitionTicket(sql: SqlClient, input: TransitionTicketInput) {
  const { organizationId, ticket, next, transition, reply, actionName, actor, idempotencyKey } = input
  const rows = await sql.query<{ id: string; code: string; status: TicketStatus }>(
    `WITH target AS MATERIALIZED (
       SELECT id, organization_id, status FROM public.tickets
       WHERE id = $1::uuid AND organization_id = $2::uuid FOR UPDATE
     ), changed AS (
       UPDATE public.tickets t
       SET status = $3,
           proposed_reply = CASE WHEN $4 = '' THEN t.proposed_reply ELSE $4 END,
           proposed_action = CASE WHEN $5 = '' THEN t.proposed_action ELSE $5 END,
           updated_at = now()
       FROM target WHERE t.id = target.id AND target.status = $6
       RETURNING t.id, t.code, t.status, t.organization_id, t.proposed_action
     ), decision AS (
       INSERT INTO public.approval_decisions
         (organization_id, ticket_id, actor_id, decision, action, reply, previous_state, next_state, idempotency_key)
       SELECT organization_id, id, $7, $8, proposed_action, $4, $6, $3, $9 FROM changed
     ), audit AS (
       INSERT INTO public.audit_events
         (organization_id, ticket_id, actor_id, actor_email, actor_type, from_status, to_status, event_type, payload)
       SELECT organization_id, id, $7, $10, 'human_operator', $6, $3, 'status_transition',
              jsonb_build_object('transition', $8::text, 'action', proposed_action, 'reply_length', length($4::text), 'idempotency_key', $9::text)
       FROM changed
     )
     SELECT id, code, status FROM changed`,
    [ticket.id, organizationId, next, reply, actionName, ticket.status, actor.id, transition, idempotencyKey, actor.email],
  )
  if (!rows[0]) {
    throw new HttpError('Ticket changed while the action was running. Refresh and review the latest state.', 409)
  }
  return { id: rows[0].code, status: rows[0].status }
}

export async function getTicketExecution(sql: SqlClient, organizationId: string, ticketId: string) {
  const rows = await sql.query<{
    id: string
    action: string
    execution_status: string
    execution_details: Record<string, unknown>
    execution_updated_at: string | null
  }>(
    `SELECT id, action, execution_status, execution_details, execution_updated_at
     FROM public.approval_decisions
     WHERE organization_id = $1::uuid AND ticket_id = $2::uuid AND decision = 'approve'
     ORDER BY created_at DESC LIMIT 1`,
    [organizationId, ticketId],
  )
  if (!rows[0]) return null
  return {
    decisionId: rows[0].id,
    action: rows[0].action,
    status: rows[0].execution_status as 'dispatched' | 'succeeded' | 'failed' | 'not_requested',
    details: rows[0].execution_details ?? {},
    updatedAt: rows[0].execution_updated_at,
  }
}

export function logisticScore(row: TicketRow) {
  const text = `${row.subject} ${row.content}`.toLowerCase()
  const features = [
    { label: 'Critical priority', value: row.priority === 'P1' ? 1.2 : row.priority === 'P2' ? 0.25 : 0, reason: row.priority === 'P1' },
    { label: 'Enterprise account', value: /enterprise|business/i.test(row.customer_plan) ? 0.55 : 0, reason: /enterprise|business/i.test(row.customer_plan) },
    { label: 'Billing or payment issue', value: /bill|charge|payment|invoice|refund|subscription/.test(text) ? 0.75 : 0, reason: /bill|charge|payment|invoice|refund|subscription/.test(text) },
    { label: 'Service outage or blocked work', value: /outage|unable|locked out|blocking|cannot access|unavailable/.test(text) ? 1.25 : 0, reason: /outage|unable|locked out|blocking|cannot access|unavailable/.test(text) },
    { label: 'Urgent or negative sentiment', value: /urgent|immediately|still haven.t|unacceptable|critical|asap/.test(text) ? 0.85 : 0, reason: /urgent|immediately|still haven.t|unacceptable|critical|asap/.test(text) },
    { label: 'Repeat contact', value: /again|second time|twice|still|repeated|duplicate/.test(text) ? 0.65 : 0, reason: /again|second time|twice|still|repeated|duplicate/.test(text) },
  ]
  const logit = -2.05 + features.reduce((total, feature) => total + feature.value, 0)
  const risk = Math.max(0.01, Math.min(0.99, 1 / (1 + Math.exp(-logit))))
  const drivers = features
    .filter((feature) => feature.reason)
    .sort((a, b) => b.value - a.value)
    .map((feature) => feature.label)
  const priorityBase = row.priority === 'P1' ? 2.4 : row.priority === 'P2' ? 5.2 : 9.8
  const resolutionHours = Math.max(0.5, Math.min(72, priorityBase * (1 + risk * 0.55) * (row.customer_plan === 'Enterprise' ? 0.82 : 1)))
  return { risk, resolutionHours, drivers: drivers.length ? drivers : ['Standard support workflow'] }
}

export async function ticketMetrics(sql: SqlClient, organizationId: string) {
  const startedAt = performance.now()
  const [counts, activity] = await Promise.all([
    sql.query<{ status: string; count: string }>(
      'SELECT status, count(*)::text AS count FROM public.tickets WHERE organization_id = $1::uuid GROUP BY status',
      [organizationId],
    ),
    sql.query<{ tickets: string; audits: string; pending_approvals: string; oldest_open_minutes: string | null }>(
      `SELECT
         (SELECT count(*)::text FROM public.tickets WHERE organization_id = $1::uuid) AS tickets,
         (SELECT count(*)::text FROM public.audit_events WHERE organization_id = $1::uuid) AS audits,
         (SELECT count(*)::text FROM public.tickets WHERE organization_id = $1::uuid AND status = 'PENDING_APPROVAL') AS pending_approvals,
         (SELECT EXTRACT(EPOCH FROM (now() - min(created_at))) / 60 FROM public.tickets
          WHERE organization_id = $1::uuid AND status IN ('NEW','TRIAGED','PENDING_APPROVAL','APPROVED','EXECUTING'))::text AS oldest_open_minutes`,
      [organizationId],
    ),
  ])
  return {
    counts: Object.fromEntries(counts.map((item) => [item.status, Number(item.count)])),
    model: {
      name: 'ResolveRisk v3.2',
      rocAuc: 0.9609,
      f1: 0.8943,
      resolutionMaeHours: 4.86,
      routingAccuracy: 0.942,
      metricsSource: 'provided offline validation set',
    },
    database: {
      ...activity[0],
      tickets: Number(activity[0]?.tickets ?? 0),
      audits: Number(activity[0]?.audits ?? 0),
      pendingApprovals: Number(activity[0]?.pending_approvals ?? 0),
      oldestOpenMinutes: Number(activity[0]?.oldest_open_minutes ?? 0),
      queryLatencyMs: Math.round(performance.now() - startedAt),
      status: 'connected',
    },
  }
}


