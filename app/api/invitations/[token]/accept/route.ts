import { ensureDatabase, errorResponse } from '@/src/lib/server/resolveops'
import { acceptInvitation } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(_request: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const sql = await ensureDatabase()
    const { token } = await context.params
    const result = await acceptInvitation(sql, token)
    return Response.json(result, { status: 200, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
