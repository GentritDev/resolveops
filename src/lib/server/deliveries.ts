import type { SqlClient } from './db'

export type DeliveryStatus = 'pending' | 'sent' | 'failed'
export type DeliveryProvider = 'resend' | 'webhook'

export type DeliveryRow = {
  id: string
  status: DeliveryStatus
  provider: DeliveryProvider
  recipient: string
  subject: string
  provider_message_id: string | null
  error_code: string | null
  error_message: string | null
}

const deliveryColumns =
  'id, status, provider, recipient, subject, provider_message_id, error_code, error_message'

// Atomically claims the single delivery attempt allowed for an idempotency key.
// A row is first persisted as `pending`; only the caller that inserted it may
// contact the provider and move it to `sent` or `failed`.
export async function claimDelivery(
  sql: SqlClient,
  input: {
    organizationId: string
    ticketId: string
    integrationId: string | null
    provider: DeliveryProvider
    idempotencyKey: string
    recipient: string
    subject: string
  },
): Promise<{ claimed: boolean; row: DeliveryRow }> {
  const inserted = await sql.query<DeliveryRow>(
    `INSERT INTO public.action_deliveries
       (organization_id, ticket_id, integration_id, provider, idempotency_key, status, recipient, subject)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, 'pending', $6, $7)
     ON CONFLICT (organization_id, idempotency_key) DO NOTHING
     RETURNING ${deliveryColumns}`,
    [
      input.organizationId,
      input.ticketId,
      input.integrationId,
      input.provider,
      input.idempotencyKey,
      input.recipient.slice(0, 254),
      input.subject.slice(0, 240),
    ],
  )
  if (inserted[0]) return { claimed: true, row: inserted[0] }
  const existing = await sql.query<DeliveryRow>(
    `SELECT ${deliveryColumns} FROM public.action_deliveries
     WHERE organization_id = $1::uuid AND idempotency_key = $2 LIMIT 1`,
    [input.organizationId, input.idempotencyKey],
  )
  if (!existing[0]) throw new Error('Delivery state could not be read after an idempotency conflict.')
  return { claimed: false, row: existing[0] }
}

export async function getDelivery(sql: SqlClient, id: string): Promise<DeliveryRow | null> {
  const rows = await sql.query<DeliveryRow>(
    `SELECT ${deliveryColumns} FROM public.action_deliveries WHERE id = $1::uuid LIMIT 1`,
    [id],
  )
  return rows[0] ?? null
}

// Stores the provider message id only after the provider confirmed acceptance.
export async function markDeliverySent(
  sql: SqlClient,
  id: string,
  providerMessageId: string | null,
): Promise<DeliveryRow | null> {
  const rows = await sql.query<DeliveryRow>(
    `UPDATE public.action_deliveries
     SET status = 'sent', provider_message_id = $2, error_code = NULL, error_message = NULL, updated_at = now()
     WHERE id = $1::uuid AND status = 'pending'
     RETURNING ${deliveryColumns}`,
    [id, providerMessageId],
  )
  return rows[0] ?? null
}

export async function markDeliveryFailed(
  sql: SqlClient,
  id: string,
  errorCode: string,
  errorMessage: string,
): Promise<DeliveryRow | null> {
  const rows = await sql.query<DeliveryRow>(
    `UPDATE public.action_deliveries
     SET status = 'failed', error_code = $2, error_message = $3, updated_at = now()
     WHERE id = $1::uuid AND status = 'pending'
     RETURNING ${deliveryColumns}`,
    [id, errorCode.slice(0, 80), errorMessage.slice(0, 500)],
  )
  return rows[0] ?? null
}

// A concurrent request that lost the claim may briefly observe `pending`.
// Poll for a short window so it can replay the confirmed outcome instead of
// treating the delivery as failed.
export async function waitForDelivery(
  sql: SqlClient,
  id: string,
  timeoutMs = 4000,
): Promise<DeliveryRow | null> {
  const deadline = Date.now() + timeoutMs
  let row = await getDelivery(sql, id)
  while (row && row.status === 'pending' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 400))
    row = await getDelivery(sql, id)
  }
  return row
}
