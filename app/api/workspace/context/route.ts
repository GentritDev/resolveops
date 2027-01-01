import { ensureDatabase, errorResponse } from '@/src/lib/server/resolveops'
import { getWorkspaceContext, isAuthConfigured } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    if (!isAuthConfigured()) {
      return Response.json({ authenticated: false }, { headers: { 'Cache-Control': 'no-store' } })
    }
    const sql = await ensureDatabase()
    return Response.json(await getWorkspaceContext(sql), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
