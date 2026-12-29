import { ensureDatabase, errorResponse, readJsonObject } from '@/src/lib/server/resolveops'
import { submitPublicIntake } from '@/src/lib/server/intake'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  try {
    const sql = await ensureDatabase()
    const { slug } = await context.params
    const clientIp =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      'unknown'
    const body = await readJsonObject(request)
    const result = await submitPublicIntake(sql, { slug, clientIp, body })
    return Response.json(result, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
