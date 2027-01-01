import { ensureDatabase, errorResponse, readJsonObject, requestOrigin } from '@/src/lib/server/resolveops'
import { ADMIN_ROLES, createInvitation, requireMembership } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql, ADMIN_ROLES)
    const body = await readJsonObject(request)
    const invitation = await createInvitation(sql, membership, body)
    const inviteUrl = new URL(`/invite/${invitation.token}`, requestOrigin(request)).toString()
    return Response.json({ ...invitation, inviteUrl }, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
