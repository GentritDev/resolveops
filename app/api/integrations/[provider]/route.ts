import { saveIntegration } from '@/src/lib/server/integrations'
import { ensureDatabase, errorResponse, readJsonObject } from '@/src/lib/server/resolveops'
import { requireMembership } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function PUT(request: Request, context: { params: Promise<{ provider: string }> }) {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql)
    const { provider } = await context.params
    const body = await readJsonObject(request)
    const integration = await saveIntegration(sql, membership, provider, body)
    return Response.json({ integration }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
