import { ensureDatabase, errorResponse, HttpError, isUuid } from '@/src/lib/server/resolveops'
import { ADMIN_ROLES, requireMembership, revokeInvitation } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql, ADMIN_ROLES)
    const { id } = await context.params
    if (!isUuid(id)) throw new HttpError('Invitation not found.', 404)
    const result = await revokeInvitation(sql, membership, id)
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
