import { ensureDatabase, errorResponse } from '@/src/lib/server/resolveops'
import { claimLegacyWorkspace } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST() {
  try {
    const sql = await ensureDatabase()
    const result = await claimLegacyWorkspace(sql)
    return Response.json(result, { status: 200, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
