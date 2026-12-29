import { createHmac } from 'node:crypto'
import type { TicketStatus } from '@/src/lib/ticket-state'
import type { SqlClient } from './db'
import {
  claimDelivery,
  markDeliveryFailed,
  markDeliverySent,
  waitForDelivery,
  type DeliveryRow,
} from './deliveries'
import { HttpError, isEmail } from './http'
import { resolveExecutionTarget, updateIntegrationStatus, type ExecutionTarget } from './integrations'
import type { TicketRow } from './resolveops'
import type { Membership } from './workspace'

export type ExecutionResult = {
  status: 'succeeded' | 'failed'
  details: Record<string, unknown>
}

const CONFIG_ERROR_CODES = new Set([
  'resend_not_configured',
  'sender_not_configured',
  'webhook_not_configured',
  'webhook_invalid_url',
  'webhook_secret_missing',
])

function replySubject(subject: string) {
  const cleaned = subject.replace(/[\r\n]+/g, ' ').trim()
  const trimmed = cleaned.replace(/^re:\s*/i, '')
  return (trimmed ? `Re: ${trimmed}` : 'Update on your support request').slice(0, 180)
}

function sentDetails(row: DeliveryRow, extra: Record<string, unknown>, replay = false): Record<string, unknown> {
  const details: Record<string, unknown> = {
    delivery_status: 'sent',
    delivered: true,
    simulated: false,
    ...extra,
  }
  if (row.provider_message_id) details.provider_message_id = row.provider_message_id
  if (replay) details.idempotent_replay = true
  return details
}

function failedDetails(
  provider: 'resend' | 'webhook',
  errorCode: string,
  message: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  // No provider_message_id is ever included for a failed delivery: the id is
  // stored only after the provider confirms acceptance.
  return {
    mode: provider,
    provider,
    delivery_status: 'failed',
    delivered: false,
    simulated: false,
    error_code: errorCode,
    message,
    ...extra,
  }
}

function fail(
  provider: 'resend' | 'webhook',
  row: DeliveryRow | null,
  errorCode: string,
  message: string,
  replay = false,
  extra: Record<string, unknown> = {},
): ExecutionResult {
  const details = failedDetails(provider, errorCode, message, {
    ...(row?.provider === 'resend' ? { recipient: row.recipient, subject: row.subject } : {}),
    ...extra,
    ...(replay ? { idempotent_replay: true } : {}),
  })
  return { status: 'failed', details }
}

async function runResend(
  input: {
    sql: SqlClient
    organizationId: string
    ticket: TicketRow
    reply: string
    idempotencyKey: string
    target: Extract<ExecutionTarget, { mode: 'resend' }>
  },
): Promise<ExecutionResult> {
  const { sql, organizationId, ticket, reply, idempotencyKey } = input
  const target = input.target
  const recipient = ticket.customer_email.trim()
  const subject = replySubject(ticket.subject)

  const { claimed, row } = await claimDelivery(sql, {
    organizationId,
    ticketId: ticket.id,
    integrationId: target.integrationId,
    provider: 'resend',
    idempotencyKey,
    recipient,
    subject,
  })

  if (!claimed) {
    const current = row.status === 'pending' ? ((await waitForDelivery(sql, row.id)) ?? row) : row
    if (current.status === 'sent') {
      return {
        status: 'succeeded',
        details: {
          ...sentDetails(
            current,
            { mode: 'resend', provider: 'resend', recipient: current.recipient, subject: current.subject, from: target.fromEmail },
            true,
          ),
        },
      }
    }
    if (current.status === 'failed') {
      return fail(
        'resend',
        current,
        current.error_code ?? 'delivery_failed',
        current.error_message ?? 'The previous delivery attempt failed and was not retried.',
        true,
        { from: target.fromEmail },
      )
    }
    return fail(
      'resend',
      current,
      'delivery_in_progress',
      'Another delivery attempt for this action is still in progress. The duplicate send was suppressed; wait a moment and refresh the ticket.',
      true,
      { recipient, subject, from: target.fromEmail },
    )
  }

  const abortWithFailure = async (
    errorCode: string,
    message: string,
    extra: Record<string, unknown> = {},
  ): Promise<ExecutionResult> => {
    await markDeliveryFailed(sql, row.id, errorCode, message)
    await updateIntegrationStatus(
      sql,
      organizationId,
      target.integrationId,
      'failed',
      `Email to ${recipient || 'customer'} failed: ${message}`,
    )
    return fail('resend', row, errorCode, message, false, {
      recipient,
      subject,
      from: target.fromEmail,
      ...extra,
    })
  }

  if (!target.apiKey) {
    return abortWithFailure(
      'resend_not_configured',
      'RESEND_API_KEY is not configured. Add the server key or store a workspace API key before executing.',
    )
  }
  if (!target.fromEmail || !isEmail(target.fromEmail)) {
    return abortWithFailure(
      'sender_not_configured',
      'RESEND_FROM_EMAIL or a workspace sender email (valid address) is required before executing.',
    )
  }
  if (!recipient || !isEmail(recipient)) {
    return abortWithFailure('invalid_recipient', 'The ticket has no valid customer email address to send to.')
  }
  const bodyText = reply.trim()
  if (!bodyText) {
    return abortWithFailure('empty_reply', 'The approved reply is empty. Add a customer reply before executing.')
  }

  const senderName = target.fromName.replace(/[\r\n<>]+/g, ' ').trim()
  const body = JSON.stringify({
    from: senderName ? `${senderName} <${target.fromEmail}>` : target.fromEmail,
    to: [recipient],
    subject,
    text: bodyText,
  })
  const timeoutSeconds = Math.min(30, Math.max(1, Number(process.env.ACTION_EXECUTOR_TIMEOUT_SECONDS) || 10))

  let response: Response
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${target.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body,
      signal: AbortSignal.timeout(timeoutSeconds * 1000),
    })
  } catch {
    return abortWithFailure(
      'resend_unconfirmed',
      'Resend did not confirm acceptance (timeout or network error). The delivery was not retried to prevent duplicate email.',
    )
  }

  const data = (await response.json().catch(() => null)) as
    | { id?: unknown; message?: unknown }
    | null
  if (!response.ok) {
    const providerMessage =
      typeof data?.message === 'string' && data.message.trim() ? data.message.trim().slice(0, 200) : ''
    const errorCode = response.status === 401 || response.status === 403 ? 'resend_unauthorized' : 'resend_rejected'
    return abortWithFailure(
      errorCode,
      providerMessage
        ? `Resend rejected the email (HTTP ${response.status}): ${providerMessage}`
        : `Resend rejected the email with HTTP ${response.status}.`,
      { http_status: response.status },
    )
  }

  const providerMessageId = typeof data?.id === 'string' && data.id.trim() ? data.id.trim() : null
  const updated = await markDeliverySent(sql, row.id, providerMessageId)
  const sentRow: DeliveryRow = updated ?? { ...row, status: 'sent', provider_message_id: providerMessageId }
  await updateIntegrationStatus(
    sql,
    organizationId,
    target.integrationId,
    'active',
    `Delivered "${subject}" to ${recipient}${providerMessageId ? ` (${providerMessageId})` : ''}.`,
  )
  return {
    status: 'succeeded',
    details: sentDetails(sentRow, {
      mode: 'resend',
      provider: 'resend',
      recipient,
      subject,
      from: target.fromEmail,
    }),
  }
}

async function runWebhook(
  input: {
    sql: SqlClient
    organizationId: string
    ticket: TicketRow
    reply: string
    actionName: string
    actorId: string
    idempotencyKey: string
    target: Extract<ExecutionTarget, { mode: 'webhook' }>
  },
): Promise<ExecutionResult> {
  const { sql, organizationId, ticket, reply, actionName, actorId, idempotencyKey } = input
  const target = input.target
  const eventName = 'resolveops.action.approved'

  const { claimed, row } = await claimDelivery(sql, {
    organizationId,
    ticketId: ticket.id,
    integrationId: target.integrationId,
    provider: 'webhook',
    idempotencyKey,
    recipient: '',
    subject: eventName,
  })

  const webhookSuccess = (httpStatus: number | null, replay = false): ExecutionResult => ({
    status: 'succeeded',
    details: {
      mode: 'webhook',
      provider: 'webhook',
      delivery_status: 'sent',
      delivered: true,
      simulated: false,
      dispatched: true,
      acknowledged: true,
      signed: 'hmac-sha256',
      ...(httpStatus !== null ? { http_status: httpStatus } : {}),
      ...(replay ? { idempotent_replay: true } : {}),
    },
  })

  if (!claimed) {
    const current = row.status === 'pending' ? ((await waitForDelivery(sql, row.id)) ?? row) : row
    if (current.status === 'sent') return webhookSuccess(null, true)
    const dispatched = !CONFIG_ERROR_CODES.has(current.error_code ?? '')
    if (current.status === 'failed') {
      return fail(
        'webhook',
        current,
        current.error_code ?? 'webhook_failed',
        current.error_message ?? 'The previous webhook dispatch failed and was not retried.',
        true,
        { dispatched },
      )
    }
    return fail(
      'webhook',
      current,
      'delivery_in_progress',
      'Another webhook dispatch for this action is still in progress. The duplicate send was suppressed; wait a moment and refresh the ticket.',
      true,
      { dispatched },
    )
  }

  const abortWithFailure = async (
    errorCode: string,
    message: string,
    dispatched: boolean,
    extra: Record<string, unknown> = {},
  ): Promise<ExecutionResult> => {
    await markDeliveryFailed(sql, row.id, errorCode, message)
    await updateIntegrationStatus(
      sql,
      organizationId,
      target.integrationId,
      'failed',
      `Webhook for ${ticket.code} failed: ${message}`,
    )
    return fail('webhook', row, errorCode, message, false, { dispatched, ...extra })
  }

  if (!target.url) {
    return abortWithFailure('webhook_not_configured', 'The webhook URL is not configured.', false)
  }
  let targetUrl: URL
  try {
    targetUrl = new URL(target.url)
  } catch {
    return abortWithFailure('webhook_invalid_url', 'The webhook URL is not a valid URL.', false)
  }
  const isLocal = targetUrl.hostname === 'localhost' || targetUrl.hostname === '127.0.0.1'
  const allowLocalHttp = isLocal && process.env.NODE_ENV !== 'production'
  if (targetUrl.protocol !== 'https:' && !(targetUrl.protocol === 'http:' && allowLocalHttp)) {
    return abortWithFailure('webhook_invalid_url', 'Action webhooks must use HTTPS.', false)
  }
  if (targetUrl.username || targetUrl.password) {
    return abortWithFailure('webhook_invalid_url', 'The webhook URL must not embed credentials.', false)
  }
  if (!target.secret || target.secret.length < 32) {
    return abortWithFailure(
      'webhook_secret_missing',
      'A webhook signing secret of at least 32 characters is required.',
      false,
    )
  }

  const body = JSON.stringify({
    event: eventName,
    ticket: {
      id: ticket.code,
      subject: ticket.subject,
      customer_email: ticket.customer_email,
      order_id: ticket.order_id,
    },
    action: actionName,
    reply,
    actor_id: actorId,
  })
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const signature = createHmac('sha256', target.secret).update(`${timestamp}.${body}`).digest('hex')
  const timeoutSeconds = Math.min(30, Math.max(1, target.timeoutSeconds || 8))

  try {
    const response = await fetch(targetUrl, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-ResolveOps-Timestamp': timestamp,
        'X-ResolveOps-Signature': `sha256=${signature}`,
        'Idempotency-Key': idempotencyKey,
      },
      body,
      signal: AbortSignal.timeout(timeoutSeconds * 1000),
    })
    if (!response.ok) {
      return abortWithFailure(
        'webhook_rejected',
        `Webhook receiver returned HTTP ${response.status}.`,
        true,
        { http_status: response.status },
      )
    }
    await markDeliverySent(sql, row.id, null)
    await updateIntegrationStatus(
      sql,
      organizationId,
      target.integrationId,
      'active',
      `Receiver acknowledged the signed action for ${ticket.code} (HTTP ${response.status}).`,
    )
    return webhookSuccess(response.status)
  } catch (error) {
    return abortWithFailure(
      'webhook_unconfirmed',
      'The webhook receiver did not confirm delivery before timing out. The dispatch was not automatically retried to avoid a duplicate action.',
      true,
      { error: error instanceof Error ? error.name : 'WebhookRequestFailed' },
    )
  }
}

export async function runActionExecutor(input: {
  sql: SqlClient
  organizationId: string
  ticket: TicketRow
  reply: string
  actionName: string
  actorId: string
  idempotencyKey: string
  target: ExecutionTarget
}): Promise<ExecutionResult> {
  const { sql, organizationId, ticket, reply, actionName, actorId, idempotencyKey, target } = input
  if (target.mode === 'dry_run') {
    return {
      status: 'succeeded',
      details: {
        mode: 'dry_run',
        simulated: true,
        delivered: false,
        delivery_status: 'simulated',
        action: actionName,
        note: 'Simulated dry run — no email or webhook was sent and no provider message was created.',
      },
    }
  }
  if (target.mode === 'resend') {
    return runResend({ sql, organizationId, ticket, reply, idempotencyKey, target })
  }
  return runWebhook({ sql, organizationId, ticket, reply, actionName, actorId, idempotencyKey, target })
}

// Runs APPROVED -> EXECUTING -> EXECUTED (or FAILED). Every state change is written
// to approval_decisions and the immutable audit trail. The latest approval's
// execution_status is explicitly moved to `dispatched` before the provider is
// contacted, then to `succeeded` or `failed` once the outcome is known.
export async function executeTicket(
  sql: SqlClient,
  input: { membership: Membership; ticket: TicketRow; reply: string; actionName: string; idempotencyKey: string },
) {
  const { membership, ticket, reply, actionName, idempotencyKey } = input
  const organizationId = membership.organization.id
  const actor = { id: membership.user.id, email: membership.user.email }
  let current = ticket

  if (ticket.status === 'APPROVED') {
    const rows = await sql.query<TicketRow>(
      `WITH target AS MATERIALIZED (
         SELECT id, organization_id, status FROM public.tickets
         WHERE id = $1::uuid AND organization_id = $2::uuid FOR UPDATE
       ), changed AS (
         UPDATE public.tickets t
         SET status = 'EXECUTING',
             proposed_reply = CASE WHEN $3 = '' THEN t.proposed_reply ELSE $3 END,
             proposed_action = CASE WHEN $4 = '' THEN t.proposed_action ELSE $4 END,
             updated_at = now()
         FROM target WHERE t.id = target.id AND target.status = 'APPROVED'
         RETURNING t.*
       ), decision AS (
         INSERT INTO public.approval_decisions
           (organization_id, ticket_id, actor_id, decision, action, reply, previous_state, next_state, idempotency_key)
         SELECT organization_id, id, $5, 'execute', COALESCE(NULLIF($4, ''), proposed_action), $3, 'APPROVED', 'EXECUTING', $6
         FROM changed
       ), audit AS (
         INSERT INTO public.audit_events
           (organization_id, ticket_id, actor_id, actor_email, actor_type, from_status, to_status, event_type, payload)
         SELECT organization_id, id, $5, $7, 'human_operator', 'APPROVED', 'EXECUTING', 'status_transition',
                jsonb_build_object('transition', 'execute', 'action', COALESCE(NULLIF($4, ''), proposed_action), 'idempotency_key', $6::text)
         FROM changed
       )
       SELECT * FROM changed`,
      [ticket.id, organizationId, reply, actionName, actor.id, idempotencyKey, actor.email],
    )
    if (!rows[0]) {
      throw new HttpError('Ticket changed while execution was starting. Refresh and review the latest state.', 409)
    }
    current = rows[0]
  } else if (ticket.status !== 'EXECUTING') {
    throw new HttpError(`Only APPROVED tickets can be executed. This ticket is ${ticket.status}.`, 409)
  }

  const target = await resolveExecutionTarget(sql, organizationId)

  await sql.query(
    `UPDATE public.approval_decisions
     SET execution_status = 'dispatched', execution_details = $2::jsonb, execution_updated_at = now()
     WHERE id = (
       SELECT id FROM public.approval_decisions
       WHERE organization_id = $1::uuid AND ticket_id = $3::uuid AND decision = 'approve'
       ORDER BY created_at DESC LIMIT 1
     )`,
    [
      organizationId,
      JSON.stringify({
        mode: target.mode,
        provider: target.provider,
        dispatched: true,
        attempt: 'in_progress',
      }),
      current.id,
    ],
  )

  let result: ExecutionResult
  try {
    result = await runActionExecutor({
      sql,
      organizationId,
      ticket: current,
      reply: reply || current.proposed_reply,
      actionName: actionName || current.proposed_action,
      actorId: actor.id,
      idempotencyKey,
      target,
    })
  } catch (error) {
    // Unexpected executor failures fail closed without echoing internal details.
    result = {
      status: 'failed',
      details: failedDetails(
        target.mode === 'webhook' ? 'webhook' : 'resend',
        'executor_error',
        'The action executor could not complete. Inspect server logs before retrying.',
        {
          mode: target.mode,
          dispatched: target.mode !== 'dry_run',
          error: error instanceof Error ? error.name : 'ExecutorError',
        },
      ),
    }
  }

  const nextStatus: TicketStatus = result.status === 'succeeded' ? 'EXECUTED' : 'FAILED'
  const decision = result.status === 'succeeded' ? 'execution_succeeded' : 'execution_failed'
  const updated = await sql.query<{ id: string; code: string; status: TicketStatus }>(
    `WITH target AS MATERIALIZED (
       SELECT id, organization_id, status FROM public.tickets
       WHERE id = $1::uuid AND organization_id = $2::uuid FOR UPDATE
     ), changed AS (
       UPDATE public.tickets t SET status = $3, updated_at = now()
       FROM target WHERE t.id = target.id AND target.status = 'EXECUTING'
       RETURNING t.id, t.code, t.status, t.organization_id, t.proposed_action
     ), decision AS (
       INSERT INTO public.approval_decisions
         (organization_id, ticket_id, actor_id, decision, action, reply, previous_state, next_state,
          idempotency_key, execution_status, execution_details, execution_updated_at)
       SELECT organization_id, id, $4, $5, proposed_action, $6, 'EXECUTING', $3, $7,
              CASE WHEN $3 = 'EXECUTED' THEN 'succeeded' ELSE 'failed' END, $8::jsonb, now()
       FROM changed
     ), audit AS (
       INSERT INTO public.audit_events
         (organization_id, ticket_id, actor_id, actor_email, actor_type, from_status, to_status, event_type, payload)
       SELECT organization_id, id, $4, $9, 'system', 'EXECUTING', $3, 'status_transition',
              jsonb_build_object('transition', 'execute', 'execution_status', $10::text,
                                 'execution_details', $8::jsonb, 'idempotency_key', $7::text)
       FROM changed
     )
     SELECT id, code, status FROM changed`,
    [
      ticket.id,
      organizationId,
      nextStatus,
      actor.id,
      decision,
      reply || current.proposed_reply,
      idempotencyKey,
      JSON.stringify(result.details),
      actor.email,
      result.status,
    ],
  )
  if (!updated[0]) {
    throw new HttpError('Ticket changed while execution was running. Refresh and reconcile the execution state.', 409)
  }

  await sql.query(
    `UPDATE public.approval_decisions
     SET execution_status = $1, execution_details = $2::jsonb, execution_updated_at = now()
     WHERE id = (
       SELECT id FROM public.approval_decisions
       WHERE organization_id = $3::uuid AND ticket_id = $4::uuid AND decision = 'approve'
       ORDER BY created_at DESC LIMIT 1
     )`,
    [result.status, JSON.stringify(result.details), organizationId, ticket.id],
  )

  return {
    id: updated[0].code,
    status: updated[0].status,
    executionStatus: result.status,
    executionDetails: result.details,
  }
}
