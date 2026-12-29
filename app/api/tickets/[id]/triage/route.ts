import {
  ensureDatabase,
  errorResponse,
  findTicket,
  HttpError,
  readIdempotent,
  saveIdempotent,
} from '@/src/lib/server/resolveops'
import { triageTicket } from '@/src/lib/server/triage'
import { requireMembership } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql)
    const { id } = await context.params
    const body = await request.json().catch(() => ({}))
    const key = request.headers.get('Idempotency-Key') ?? ''
    const organizationId = membership.organization.id
    const scope = `${organizationId}:triage:${id}`

    const replay = await readIdempotent<Record<string, unknown>>(sql, organizationId, scope, key, body)
    if (replay) return Response.json(replay)

    const ticket = await findTicket(sql, organizationId, id)
    if (ticket.status !== 'NEW') {
      throw new HttpError(`Triage can only run on NEW tickets. This ticket is ${ticket.status}.`, 409)
    }
    const result = await triageTicket(sql, {
      ticket: {
        id: ticket.id,
        subject: ticket.subject,
        content: ticket.content,
        priority: ticket.priority,
        customer_plan: ticket.customer_plan,
        customer_name: ticket.customer_name,
        customer_email: ticket.customer_email,
        order_id: ticket.order_id,
      },
      organizationId,
      actor: { id: membership.user.id, email: membership.user.email, type: 'ai_agent' },
      idempotencyKey: key,
    })
    const response = {
      ticket: result.ticket,
      status: result.status,
      classification: result.classification,
      proposedAction: result.proposedAction,
      proposedReply: result.proposedReply,
      trace: result.trace,
    }
    await saveIdempotent(sql, organizationId, scope, key, body, response)
    return Response.json(response)
  } catch (error) {
    return errorResponse(error)
  }
}
