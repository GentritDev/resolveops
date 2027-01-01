import type { IntegrationsResponse } from '@/src/lib/integration-types'
import {
  assertIntegrationAdmin,
  describeActiveExecutor,
  getIntegrationEnvStatus,
  listIntegrations,
} from '@/src/lib/server/integrations'
import { ensureDatabase, errorResponse } from '@/src/lib/server/resolveops'
import { requireMembership } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const sql = await ensureDatabase()
    const membership = await requireMembership(sql)
    assertIntegrationAdmin(membership)
    const [integrations, activeExecutor] = await Promise.all([
      listIntegrations(sql, membership.organization.id),
      describeActiveExecutor(sql, membership.organization.id),
    ])
    const payload: IntegrationsResponse = {
      organization: membership.organization,
      role: membership.role,
      canManage: true,
      activeExecutor,
      env: getIntegrationEnvStatus(),
      integrations,
    }
    return Response.json(payload, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
