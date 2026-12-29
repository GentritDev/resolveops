import type { IntegrationTestResponse } from '@/src/lib/integration-types'
import { testIntegration } from '@/src/lib/server/integrations'
import { ensureDatabase, errorResponse } from '@/src/lib/server/resolveops'
import { requireMembership } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(_request: Request, context: { params: Promise<{ provider: string }> }) {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql)
    const { provider } = await context.params
    const result: IntegrationTestResponse = await testIntegration(sql, membership, provider)
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
