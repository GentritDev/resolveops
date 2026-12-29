import {
  appendAudit,
  ensureDatabase,
  errorResponse,
  findTicket,
  logisticScore,
  readIdempotent,
  saveIdempotent,
  type TicketRow,
} from '@/src/lib/server/resolveops'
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
    const scope = `${organizationId}:score:${id}`
    const replay = await readIdempotent<Record<string, unknown>>(sql, organizationId, scope, key, body)
    if (replay) return Response.json(replay)

    const ticket = await findTicket(sql, organizationId, id)
    const score = logisticScore(ticket)
    const updated = await sql.query<TicketRow>(
      `UPDATE public.tickets
       SET ml_escalation_risk = $1, ml_resolution_hours = $2, ml_top_drivers = $3::jsonb, updated_at = now()
       WHERE id = $4::uuid AND organization_id = $5::uuid RETURNING *`,
      [score.risk, score.resolutionHours, JSON.stringify(score.drivers), ticket.id, organizationId],
    )
    await appendAudit(sql, organizationId, {
      ticketId: ticket.id,
      actor: membership.user,
      actorType: 'ml_scorer',
      from: ticket.status,
      to: ticket.status,
      eventType: 'risk_scored',
      payload: {
        risk: score.risk,
        resolution_hours: score.resolutionHours,
        top_drivers: score.drivers,
        model: 'ResolveRisk v3.2',
        idempotency_key: key,
      },
    })
    const response = { ticket: updated[0], score }
    await saveIdempotent(sql, organizationId, scope, key, body, response)
    return Response.json(response)
  } catch (error) {
    return errorResponse(error)
  }
}
