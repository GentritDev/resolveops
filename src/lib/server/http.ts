import { createHash } from 'node:crypto'

export class HttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'HttpError'
  }
}

export function errorResponse(error: unknown) {
  if (error instanceof HttpError) {
    return Response.json({ error: error.message }, { status: error.status, headers: { 'Cache-Control': 'no-store' } })
  }
  if (error instanceof Error && /DATABASE_URL is not available/i.test(error.message)) {
    return Response.json(
      { error: 'The database is not connected to this deployment. Add DATABASE_URL to the project environment and redeploy.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  return Response.json({ error: 'Unexpected server error.' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
}

export function requestHash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function safeJson(value: unknown) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError('Request body must be a JSON object.', 400)
  }
  return value as Record<string, unknown>
}

export async function readJsonObject(request: Request) {
  try {
    return safeJson(await request.json())
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError('Request body must be valid JSON.', 400)
  }
}

export function boundedString(value: unknown, field: string, maxLength: number, required = true) {
  if (typeof value !== 'string') {
    if (!required && (value === undefined || value === null)) return ''
    throw new HttpError(`${field} must be a string.`, 400)
  }
  const result = value.trim()
  if ((required && !result) || result.length > maxLength) {
    throw new HttpError(`${field} is required and must be at most ${maxLength} characters.`, 400)
  }
  return result
}

export function isEmail(value: string) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

export function requestOrigin(request: Request) {
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const host = forwardedHost || request.headers.get('host')
  if (host) {
    const protocol = forwardedProto || new URL(request.url).protocol.replace(':', '')
    return `${protocol}://${host}`
  }
  return new URL(request.url).origin
}

export function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}
