import { ensureDatabase, errorResponse, findTicket, getTicketExecution } from '@/src/lib/server/resolveops'
import { requireMembership } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql)
    const { id } = await context.params
    const organizationId = membership.organization.id
    const ticket = await findTicket(sql, organizationId, id)
    const execution = await getTicketExecution(sql, organizationId, ticket.id)
    return Response.json(
      {
        ticketId: ticket.code,
        status: ticket.status,
        steps: ticket.ai_tool_trace ?? [],
        model: ticket.ai_classification?.model ?? null,
        createdAt: ticket.updated_at,
        execution,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    return errorResponse(error)
  }
}
