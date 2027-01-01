import {
  boundedString,
  ensureDatabase,
  errorResponse,
  getTicketRows,
  HttpError,
  isEmail,
  makeCode,
  readIdempotent,
  readJsonObject,
  requestHash,
  toTicket,
} from '@/src/lib/server/resolveops'
import { requireMembership } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql)
    const rows = await getTicketRows(sql, membership.organization.id)
    return Response.json(rows.map(toTicket), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql)
    const organizationId = membership.organization.id
    const body = await readJsonObject(request)
    const allowedFields = new Set([
      'name', 'customer_name', 'email', 'customer_email', 'subject', 'body', 'content', 'channel',
      'priority', 'plan', 'customer_plan', 'order', 'order_id', 'reply', 'proposed_reply',
      'action', 'proposed_action', 'category',
    ])
    if (Object.keys(body).some((field) => !allowedFields.has(field))) {
      throw new HttpError('Ticket request contains unsupported fields.', 400)
    }
    const key = request.headers.get('Idempotency-Key') ?? ''
    const scope = `${organizationId}:create-ticket`
    const replay = await readIdempotent<Record<string, unknown>>(sql, organizationId, scope, key, body)
    if (replay) return Response.json(replay, { status: 201 })

    const name = boundedString(body.name ?? body.customer_name, 'customer_name', 120)
    const email = boundedString(body.email ?? body.customer_email, 'customer_email', 254)
    if (!isEmail(email)) throw new HttpError('customer_email must be a valid email address.', 400)
    const subject = boundedString(body.subject, 'subject', 240)
    const content = boundedString(body.body ?? body.content, 'content', 10000)
    const channel = boundedString(body.channel ?? 'Email', 'channel', 60)
    const priority = body.priority === undefined || body.priority === 'P2' ? 'P2' : body.priority
    if (priority !== 'P1' && priority !== 'P2' && priority !== 'P3') {
      throw new HttpError('priority must be P1, P2, or P3.', 400)
    }
    const category = boundedString(body.category ?? 'Support', 'category', 80, false) || 'Support'
    const proposedReply = boundedString(body.reply ?? body.proposed_reply ?? '', 'proposed_reply', 5000, false)
    const proposedAction =
      boundedString(body.action ?? body.proposed_action ?? 'investigate_request', 'proposed_action', 100, false) ||
      'investigate_request'
    const plan = boundedString(body.plan ?? body.customer_plan ?? 'Starter', 'customer_plan', 80)
    const orderId = boundedString(body.order ?? body.order_id ?? '', 'order_id', 120, false) || null
    const code = makeCode()
    const idempotencyHash = requestHash(body)

    const inserted = await sql.query<{ id: string; code: string; status: string }>(
      `WITH reserved AS (
         INSERT INTO public.idempotency_records (organization_id, scope, idempotency_key, request_hash)
         VALUES ($15::uuid, $16, $17, $18)
         ON CONFLICT (scope, idempotency_key) DO NOTHING
         RETURNING idempotency_key
       ), created AS (
         INSERT INTO public.tickets (organization_id, code, subject, customer_name, customer_email, customer_plan, order_id, channel, content, priority, status, ai_classification, proposed_reply, proposed_action)
         SELECT $19::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, 'NEW', $10::jsonb, $11, $12 FROM reserved
         RETURNING id, code, status, organization_id
       ), audit AS (
         INSERT INTO public.audit_events (organization_id, ticket_id, actor_id, actor_email, actor_type, from_status, to_status, event_type, payload)
         SELECT organization_id, id, $13, $14, 'human_operator', NULL, 'NEW', 'ticket_created', jsonb_build_object('idempotency_key', $17::text)
         FROM created
       ), saved AS (
         UPDATE public.idempotency_records record
         SET response_json = jsonb_build_object('id', created.code, 'status', created.status)
         FROM created
         WHERE record.scope = $16 AND record.idempotency_key = $17
       )
       SELECT id, code, status FROM created`,
      [
        code, subject, name, email, plan, orderId, channel, content, priority,
        JSON.stringify({ category, intent: proposedAction, confidence: 0.7 }), proposedReply, proposedAction,
        membership.user.id, membership.user.email, organizationId, scope, key, idempotencyHash, organizationId,
      ],
    )
    if (!inserted[0]) {
      const concurrentReplay = await readIdempotent<Record<string, unknown>>(sql, organizationId, scope, key, body)
      if (concurrentReplay) return Response.json(concurrentReplay, { status: 201 })
      throw new HttpError('Ticket creation could not be reconciled; retry with the same idempotency key.', 409)
    }
    return Response.json({ id: inserted[0].code, status: inserted[0].status }, { status: 201 })
  } catch (error) {
    return errorResponse(error)
  }
}
