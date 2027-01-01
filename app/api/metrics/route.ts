import { ensureDatabase, errorResponse, ticketMetrics } from '@/src/lib/server/resolveops'
import { requireMembership } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql)
    return Response.json(await ticketMetrics(sql, membership.organization.id), {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    return errorResponse(error)
  }
}
