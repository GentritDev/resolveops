import {
  boundedString,
  ensureDatabase,
  errorResponse,
  findTicket,
  HttpError,
  readIdempotent,
  readJsonObject,
  saveIdempotent,
  transitionTicket,
} from '@/src/lib/server/resolveops'
import { executeTicket } from '@/src/lib/server/execution'
import { requireMembership } from '@/src/lib/server/workspace'
import { isExecutable, nextStatusFor, TRANSITION_ACTIONS, type TransitionAction } from '@/src/lib/ticket-state'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql)
    const { id } = await context.params
    const body = await readJsonObject(request)
    const transition = body.transition as TransitionAction
    if (!TRANSITION_ACTIONS.includes(transition)) {
      throw new HttpError(`transition must be one of: ${TRANSITION_ACTIONS.join(', ')}.`, 400)
    }
    const reply = boundedString(body.reply ?? '', 'reply', 5000, false)
    const actionName = boundedString(body.action ?? '', 'action', 100, false)
    const key = request.headers.get('Idempotency-Key') ?? ''
    const organizationId = membership.organization.id
    const scope = `${organizationId}:transition:${id}:${transition}`

    const replay = await readIdempotent<Record<string, unknown>>(sql, organizationId, scope, key, body)
    if (replay) return Response.json(replay)

    const ticket = await findTicket(sql, organizationId, id)
    let response: Record<string, unknown>
    if (transition === 'execute') {
      if (!isExecutable(ticket.status)) {
        throw new HttpError(`Cannot execute a ticket in ${ticket.status}. Approve it first.`, 409)
      }
      response = await executeTicket(sql, { membership, ticket, reply, actionName, idempotencyKey: key })
    } else {
      const next = nextStatusFor(ticket.status, transition)
      if (!next) throw new HttpError(`Transition ${transition} is not allowed from ${ticket.status}.`, 409)
      response = await transitionTicket(sql, {
        organizationId,
        ticket,
        next,
        transition,
        reply,
        actionName,
        actor: membership.user,
        idempotencyKey: key,
      })
    }
    await saveIdempotent(sql, organizationId, scope, key, body, response)
    return Response.json(response)
  } catch (error) {
    return errorResponse(error)
  }
}
