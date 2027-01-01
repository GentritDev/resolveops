import { ensureDatabase, errorResponse, readJsonObject } from '@/src/lib/server/resolveops'
import { submitInquiry } from '@/src/lib/server/inquiries'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const sql = await ensureDatabase()
    const clientIp =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      'unknown'
    const body = await readJsonObject(request)
    const result = await submitInquiry(sql, { clientIp, body })
    return Response.json(result, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return errorResponse(error)
  }
}
