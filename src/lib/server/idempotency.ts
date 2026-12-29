import type { SqlClient } from './db'
import { HttpError, requestHash } from './http'

export async function readIdempotent<T>(sql: SqlClient, organizationId: string, scope: string, key: string, body: unknown): Promise<T | null> {
  if (key.length < 8 || key.length > 200) throw new HttpError('A valid Idempotency-Key header (8–200 characters) is required.', 400)
  const rows = await sql.query<{ request_hash: string; response_json: T }>(
    'SELECT request_hash, response_json FROM public.idempotency_records WHERE organization_id = $1 AND scope = $2 AND idempotency_key = $3 LIMIT 1',
    [organizationId, scope, key],
  )
  if (!rows[0]) return null
  if (rows[0].request_hash !== requestHash(body)) throw new HttpError('This Idempotency-Key was already used with a different request.', 409)
  return rows[0].response_json
}

export async function saveIdempotent(sql: SqlClient, organizationId: string, scope: string, key: string, body: unknown, response: unknown) {
  await sql.query(
    'INSERT INTO public.idempotency_records (organization_id, scope, idempotency_key, request_hash, response_json) VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (scope, idempotency_key) DO NOTHING',
    [organizationId, scope, key, requestHash(body), JSON.stringify(response)],
  )
}
