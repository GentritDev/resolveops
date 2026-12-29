import { createHmac } from 'node:crypto'
import type { SqlClient } from './db'
import { boundedString, HttpError, isEmail } from './http'
import { makeCode, ticketColumns, type TicketRow } from './resolveops'
import { triageTicket } from './triage'

export const SUPPORT_CATEGORIES = ['Billing', 'Account', 'Access', 'Technical', 'Refund', 'Other'] as const

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/

type PublicOrganization = { id: string; name: string; slug: string }

export async function findPublicOrganization(sql: SqlClient, slug: string): Promise<PublicOrganization | null> {
  if (!SLUG_PATTERN.test(slug)) return null
  const rows = await sql.query<PublicOrganization>(
    'SELECT id, name, slug FROM public.organizations WHERE slug = $1 LIMIT 1',
    [slug],
  )
  return rows[0] ?? null
}

async function enforceRateLimit(sql: SqlClient, bucketKey: string, limit: number, windowSeconds: number) {
  const rows = await sql.query<{ request_count: number }>(
    `INSERT INTO public.intake_rate_limits AS limits (bucket_key, window_start, request_count)
     VALUES ($1, to_timestamp(floor(extract(epoch from now()) / $2::int) * $2::int), 1)
     ON CONFLICT (bucket_key, window_start) DO UPDATE SET request_count = limits.request_count + 1
     RETURNING request_count`,
    [bucketKey, windowSeconds],
  )
  if (Number(rows[0]?.request_count ?? 0) > limit) {
    throw new HttpError('Too many support requests from this connection. Please wait a few minutes and try again.', 429)
  }
}

async function triageViaFastApi(baseUrl: string, input: { ticketCode: string; organizationSlug: string }) {
  const secret = process.env.FASTAPI_INTERNAL_SECRET || process.env.INTERNAL_API_SECRET || ''
  if (secret.length < 32) {
    throw new HttpError('FastAPI triage is not configured with a shared secret.', 503)
  }
  const payload = JSON.stringify(input)
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const signature = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex')
  const timeoutSeconds = Math.min(30, Math.max(1, Number(process.env.FASTAPI_TRIAGE_TIMEOUT_SECONDS) || 10))
  const response = await fetch(`${baseUrl}/public/intake/triage`, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      'X-ResolveOps-Timestamp': timestamp,
      'X-ResolveOps-Signature': `sha256=${signature}`,
    },
    body: payload,
    signal: AbortSignal.timeout(timeoutSeconds * 1000),
  })
  if (!response.ok) throw new HttpError(`FastAPI triage returned HTTP ${response.status}.`, 502)
  return (await response.json()) as { classification?: Record<string, unknown> }
}

export type IntakeResult = {
  reference: string
  status: 'TRIAGED' | 'NEW'
  category: string
  triage: {
    status: 'triaged' | 'unavailable'
    provider: 'fastapi' | 'openai' | 'deterministic' | 'none'
    message: string
  }
}

export async function submitPublicIntake(
  sql: SqlClient,
  input: { slug: string; clientIp: string; body: Record<string, unknown> },
): Promise<IntakeResult> {
  const organization = await findPublicOrganization(sql, input.slug)
  if (!organization) throw new HttpError('This support portal does not exist.', 404)

  const ipKey = input.clientIp.slice(0, 80) || 'unknown'
  await enforceRateLimit(sql, `intake:ip:${organization.id}:${ipKey}`, 10, 600)
  await enforceRateLimit(sql, `intake:org:${organization.id}`, 120, 600)

  const name = boundedString(input.body.name, 'Name', 120)
  const email = boundedString(input.body.email, 'Email', 254).toLowerCase()
  if (!isEmail(email)) throw new HttpError('Enter a valid email address.', 400)
  const category = boundedString(input.body.category, 'Category', 40)
  if (!(SUPPORT_CATEGORIES as readonly string[]).includes(category)) {
    throw new HttpError(`Category must be one of: ${SUPPORT_CATEGORIES.join(', ')}.`, 400)
  }
  const subject = boundedString(input.body.subject, 'Subject', 200)
  const description = boundedString(input.body.description, 'Description', 5000)
  if (description.length < 10) throw new HttpError('Description must be at least 10 characters.', 400)

  const code = makeCode()
  const created = await sql.query<TicketRow>(
    `WITH created AS (
       INSERT INTO public.tickets
         (organization_id, code, subject, customer_name, customer_email, customer_plan, order_id,
          channel, content, priority, status, ai_classification, proposed_reply, proposed_action)
       VALUES ($1::uuid, $2, $3, $4, $5, 'Free', NULL, 'Support portal', $6, 'P2', 'NEW', $7::jsonb, '', 'investigate_request')
       RETURNING ${ticketColumns}
     ), audit AS (
       INSERT INTO public.audit_events
         (organization_id, ticket_id, actor_id, actor_email, actor_type, from_status, to_status, event_type, payload)
       SELECT created.organization_id, created.id, 'public-support-intake', $8, 'system', NULL, 'NEW',
              'support_ticket_submitted',
              jsonb_build_object('channel', 'Support portal', 'category', $9::text, 'source', 'public_support_portal')
       FROM created
     )
     SELECT * FROM created`,
    [organization.id, code, subject, name, email, description, JSON.stringify({ category }), email, category],
  )
  const ticket = created[0]
  if (!ticket) throw new HttpError('The support request could not be saved. Please try again.', 500)

  const fastApiBase = (process.env.FASTAPI_BASE_URL || '').replace(/\/$/, '')
  let triage: IntakeResult['triage'] = {
    status: 'unavailable',
    provider: 'none',
    message: 'Automated triage is temporarily unavailable. Your ticket has been saved for manual review.',
  }
  let finalStatus: IntakeResult['status'] = 'NEW'
  let finalCategory = category

  if (fastApiBase) {
    try {
      const result = await triageViaFastApi(fastApiBase, { ticketCode: code, organizationSlug: organization.slug })
      triage = {
        status: 'triaged',
        provider: 'fastapi',
        message: 'Received and triaged. Our team will follow up by email.',
      }
      finalStatus = 'TRIAGED'
      if (typeof result.classification?.category === 'string') finalCategory = result.classification.category
    } catch {
      // Ticket stays NEW so an operator can triage it manually.
    }
  } else {
    try {
      const result = await triageTicket(sql, {
        ticket: {
          id: ticket.id,
          subject,
          content: description,
          priority: 'P2',
          customer_plan: 'Free',
          customer_name: name,
          customer_email: email,
          order_id: null,
        },
        organizationId: organization.id,
        actor: { id: 'resolveops-triage', email: '', type: 'ai_agent' },
        idempotencyKey: `public-intake:${ticket.id}`,
      })
      triage = {
        status: 'triaged',
        provider: result.provider,
        message: 'Received and triaged. Our team will follow up by email.',
      }
      finalStatus = 'TRIAGED'
      if (typeof result.classification.category === 'string') finalCategory = result.classification.category
    } catch {
      // Ticket stays NEW so an operator can triage it manually.
    }
  }

  return {
    reference: code,
    status: finalStatus,
    category: finalCategory,
    triage,
  }
}
