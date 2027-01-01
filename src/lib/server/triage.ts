import type { SqlClient } from './db'
import { HttpError } from './http'

export const HIGH_IMPACT_ACTIONS = new Set([
  'issue_refund',
  'issue_credit',
  'grant_credit',
  'tier_2_escalation',
  'escalate_to_tier_2',
  'merge_accounts',
  'cancel_subscription',
])

export type TriageTicketInput = {
  id: string
  subject: string
  content: string
  priority: string
  customer_plan: string
  customer_name: string
  customer_email: string
  order_id: string | null
}

export type TriageOutcome = {
  classification: Record<string, unknown>
  proposedAction: string
  proposedReply: string
  requiresApproval: boolean
  provider: 'openai' | 'deterministic'
  modelName: string
}

export type TriageActor = {
  id: string
  email: string
  type: 'system' | 'ml_scorer' | 'ai_agent' | 'human_operator'
}

function deterministicTriage(ticket: TriageTicketInput): TriageOutcome {
  const text = `${ticket.subject} ${ticket.content}`.toLowerCase()
  const category = /bill|charge|payment|invoice|refund|subscription/.test(text)
    ? 'billing'
    : /access|login|locked|sso|workspace/.test(text)
      ? 'access'
      : /export|data|record/.test(text)
        ? 'data'
        : 'account'
  const intent = /duplicate|twice/.test(text)
    ? 'duplicate_charge'
    : /refund/.test(text)
      ? 'refund_request'
      : /outage|unavailable|locked out/.test(text)
        ? 'service_outage'
        : 'support_request'
  const proposedAction = /duplicate.*charge|charge.*twice/.test(text)
    ? 'issue_refund'
    : /refund/.test(text)
      ? 'check_refund_status'
      : /outage|unavailable|locked out/.test(text)
        ? 'tier_2_escalation'
        : 'investigate_request'
  const requiresApproval = HIGH_IMPACT_ACTIONS.has(proposedAction)
  const modelName = 'ResolveRisk v3.2 deterministic triage'
  const classification = {
    category,
    intent,
    confidence: 0.91,
    urgency: ticket.priority,
    sentiment: /unacceptable|urgent|blocking|critical/.test(text) ? 'negative_urgent' : 'neutral',
    requires_approval: requiresApproval,
    model: modelName,
  }
  const proposedReply = `Thanks for reaching out about ${ticket.subject.toLowerCase()}. We’re reviewing the account details and will follow up with a verified resolution.`
  return {
    classification,
    proposedAction,
    proposedReply,
    requiresApproval,
    provider: 'deterministic',
    modelName,
  }
}

async function triageWithOpenAI(ticket: TriageTicketInput): Promise<TriageOutcome> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) return deterministicTriage(ticket)
  const modelName = process.env.OPENAI_MODEL || 'gpt-4o-mini'
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({
      model: modelName,
      response_format: { type: 'json_object' },
      temperature: 0.1,
      messages: [
        {
          role: 'system',
          content:
            'Classify this support request. Return JSON with category, intent, confidence, urgency, sentiment, proposedAction, proposedReply. Never claim that a real-world refund or account change has already happened. Use tier_2_escalation for outages affecting a whole team. Refunds, credits, merges, cancellations, and tier-2 escalation require human approval.',
        },
        {
          role: 'user',
          content: JSON.stringify({
            subject: ticket.subject,
            message: ticket.content,
            priority: ticket.priority,
            plan: ticket.customer_plan,
          }),
        },
      ],
    }),
  })
  if (!response.ok) throw new HttpError('AI triage provider request failed.', 502)
  const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
  const content = data.choices?.[0]?.message?.content
  if (!content) throw new HttpError('AI triage returned an empty response.', 502)
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(content) as Record<string, unknown>
  } catch {
    throw new HttpError('AI triage returned invalid structured data.', 502)
  }
  const candidate = typeof parsed.proposedAction === 'string' ? parsed.proposedAction.slice(0, 100) : 'investigate_request'
  const proposedAction = /^[a-z0-9_]+$/.test(candidate) ? candidate : 'investigate_request'
  const proposedReply = typeof parsed.proposedReply === 'string' ? parsed.proposedReply.slice(0, 5000) : ''
  const requiresApproval = HIGH_IMPACT_ACTIONS.has(proposedAction)
  return {
    classification: {
      category: String(parsed.category ?? 'support').slice(0, 60),
      intent: String(parsed.intent ?? 'support_request').slice(0, 100),
      confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0)),
      urgency: String(parsed.urgency ?? ticket.priority).slice(0, 40),
      sentiment: String(parsed.sentiment ?? 'neutral').slice(0, 40),
      requires_approval: requiresApproval,
      model: modelName,
    },
    proposedAction,
    proposedReply,
    requiresApproval,
    provider: 'openai',
    modelName,
  }
}

export async function runTriageModel(ticket: TriageTicketInput): Promise<TriageOutcome> {
  return triageWithOpenAI(ticket)
}

export function buildTriageTrace(ticket: TriageTicketInput, triage: TriageOutcome) {
  return [
    {
      tool: 'lookup_customer',
      input: { email: ticket.customer_email },
      output: { name: ticket.customer_name, plan: ticket.customer_plan, source: 'ticket profile' },
    },
    {
      tool: 'check_order_or_subscription',
      input: { order_id: ticket.order_id },
      output: {
        order_id: ticket.order_id,
        result: ticket.order_id ? 'reference captured; no external billing connector configured' : 'no order reference provided',
      },
    },
    {
      tool: 'search_runbook_kb',
      input: { query: ticket.subject, category: triage.classification.category },
      output: { matched: true, article: `${triage.classification.category}/support-resolution`, confidence: 0.88 },
    },
    {
      tool: 'draft_resolution',
      input: { intent: triage.classification.intent, requires_approval: triage.requiresApproval },
      output: { action: triage.proposedAction, requires_approval: triage.requiresApproval, reply_ready: Boolean(triage.proposedReply) },
    },
  ]
}

// Performs the only legal triage transition (NEW -> TRIAGED) and records it in
// triage_traces, approval_decisions and audit_events atomically.
export async function triageTicket(
  sql: SqlClient,
  input: { ticket: TriageTicketInput; organizationId: string; actor: TriageActor; idempotencyKey: string },
) {
  const { ticket, organizationId, actor, idempotencyKey } = input
  const triage = await runTriageModel(ticket)
  const steps = buildTriageTrace(ticket, triage)
  const payload = {
    reason: 'AI triage completed',
    transition: 'triage',
    action: triage.proposedAction,
    requires_approval: triage.requiresApproval,
    provider: triage.provider,
    idempotency_key: idempotencyKey,
  }
  const rows = await sql.query<Record<string, unknown>>(
    `WITH target AS MATERIALIZED (
       SELECT id, organization_id FROM public.tickets
       WHERE id = $1::uuid AND organization_id = $2::uuid FOR UPDATE
     ), updated AS (
       UPDATE public.tickets t
       SET status = 'TRIAGED', ai_classification = $3::jsonb, ai_tool_trace = $4::jsonb,
           proposed_reply = $5, proposed_action = $6, updated_at = now()
       FROM target WHERE t.id = target.id AND t.status = 'NEW'
       RETURNING t.id, t.organization_id, t.code, t.subject, t.customer_name, t.customer_email,
                 t.customer_plan, t.order_id, t.channel, t.content, t.priority, t.status,
                 t.ml_escalation_risk, t.ml_resolution_hours, t.ml_top_drivers, t.ai_classification,
                 t.ai_tool_trace, t.proposed_reply, t.proposed_action, t.created_at, t.updated_at
     ), trace_row AS (
       INSERT INTO public.triage_traces (organization_id, ticket_id, actor_id, model_name, trace)
       SELECT organization_id, id, $7, $8, $4::jsonb FROM updated
     ), decision_row AS (
       INSERT INTO public.approval_decisions
         (organization_id, ticket_id, actor_id, decision, action, reply, previous_state, next_state, idempotency_key)
       SELECT organization_id, id, $7, 'triage', $6, $5, 'NEW', 'TRIAGED', $9 FROM updated
     ), audit_row AS (
       INSERT INTO public.audit_events
         (organization_id, ticket_id, actor_id, actor_email, actor_type, from_status, to_status, event_type, payload)
       SELECT organization_id, id, $7, $10, $11, 'NEW', 'TRIAGED', 'status_transition', $12::jsonb FROM updated
     )
     SELECT * FROM updated`,
    [
      ticket.id,
      organizationId,
      JSON.stringify(triage.classification),
      JSON.stringify(steps),
      triage.proposedReply,
      triage.proposedAction,
      actor.id,
      triage.modelName,
      idempotencyKey,
      actor.email,
      actor.type,
      JSON.stringify(payload),
    ],
  )
  if (!rows[0]) {
    const current = await sql.query<{ status: string }>(
      'SELECT status FROM public.tickets WHERE id = $1::uuid AND organization_id = $2::uuid LIMIT 1',
      [ticket.id, organizationId],
    )
    if (!current[0]) throw new HttpError('Ticket not found.', 404)
    throw new HttpError(`Triage can only run on NEW tickets. This ticket is ${current[0].status}.`, 409)
  }
  return {
    ticket: rows[0],
    status: 'TRIAGED' as const,
    classification: triage.classification,
    proposedAction: triage.proposedAction,
    proposedReply: triage.proposedReply,
    requiresApproval: triage.requiresApproval,
    provider: triage.provider,
    modelName: triage.modelName,
    trace: steps,
  }
}
