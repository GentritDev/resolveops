import { ensureDatabase, errorResponse, readJsonObject } from '@/src/lib/server/resolveops'
import { createOrganization } from '@/src/lib/server/workspace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const sql = await ensureDatabase()
    const body = await readJsonObject(request)
    const result = await createOrganization(sql, body)
    return Response.json(result, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
