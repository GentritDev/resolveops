import { createHmac, randomUUID } from 'node:crypto'
import {
  INTEGRATION_PROVIDERS,
  type ActiveExecutorSummary,
  type IntegrationConfig,
  type IntegrationProvider,
  type IntegrationStatus,
  type IntegrationView,
} from '@/src/lib/integration-types'
import type { SqlClient } from './db'
import { decryptSecret, encryptSecret, isSecretEncryptionConfigured } from './crypto'
import { boundedString, HttpError, isEmail } from './http'
import { ADMIN_ROLES, type Membership } from './workspace'
import { resendEnvApiKey, resendEnvSender, resendOwnerEmail, sendResendEmail } from './resend'

export { INTEGRATION_PROVIDERS }
export type { ActiveExecutorSummary, IntegrationConfig, IntegrationProvider, IntegrationStatus, IntegrationView }

type IntegrationRow = {
  id: string
  organization_id: string
  provider: IntegrationProvider
  enabled: boolean
  config: Record<string, unknown>
  secret_ciphertext: string | null
  last_status: IntegrationStatus
  last_message: string
  last_checked_at: string | null
  created_at: string
  updated_at: string
}

type IntegrationSummaryRow = Omit<IntegrationRow, 'secret_ciphertext'> & { has_stored_secret: boolean }

export type ExecutionTarget =
  | { mode: 'dry_run'; integrationId: null; provider: null; summary: string }
  | {
      mode: 'resend'
      integrationId: string | null
      provider: 'resend'
      apiKey: string | null
      fromEmail: string
      fromName: string
      source: 'organization' | 'environment'
    }
  | {
      mode: 'webhook'
      integrationId: string | null
      provider: 'webhook'
      url: string
      secret: string | null
      timeoutSeconds: number
      source: 'organization' | 'environment'
    }

function envResendApiKey() {
  return resendEnvApiKey()
}
function envResendFromEmail() {
  return resendEnvSender().email
}
function envWebhookUrl() {
  return (process.env.ACTION_EXECUTOR_WEBHOOK_URL || '').trim()
}
function envWebhookSecret() {
  return (process.env.ACTION_EXECUTOR_WEBHOOK_SECRET || '').trim()
}
function envWebhookTimeout() {
  const value = Number(process.env.ACTION_EXECUTOR_TIMEOUT_SECONDS)
  return Number.isFinite(value) && value >= 1 && value <= 30 ? Math.round(value) : 8
}
function envExecutorMode() {
  return (process.env.ACTION_EXECUTOR_MODE || 'dry_run').trim().toLowerCase()
}

function isProvider(value: unknown): value is IntegrationProvider {
  return typeof value === 'string' && (INTEGRATION_PROVIDERS as readonly string[]).includes(value)
}

function parseResendConfig(row: Pick<IntegrationRow, 'config'> | null): { fromEmail: string; fromName: string } {
  const config = row?.config ?? {}
  return {
    fromEmail: typeof config.fromEmail === 'string' ? config.fromEmail : '',
    fromName: typeof config.fromName === 'string' ? config.fromName : '',
  }
}

function parseWebhookConfig(row: Pick<IntegrationRow, 'config'> | null): { url: string; timeoutSeconds: number } {
  const config = row?.config ?? {}
  const timeout = Number(config.timeoutSeconds)
  return {
    url: typeof config.url === 'string' ? config.url : '',
    timeoutSeconds: Number.isInteger(timeout) && timeout >= 1 && timeout <= 30 ? timeout : envWebhookTimeout(),
  }
}

function normalizeWebhookUrl(value: string) {
  if (value.length > 2048) throw new HttpError('Webhook URL must be at most 2048 characters.', 400)
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new HttpError('Webhook URL must be a valid URL.', 400)
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  const allowLocalHttp = isLocal && process.env.NODE_ENV !== 'production'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && allowLocalHttp)) {
    throw new HttpError('Webhook URL must use HTTPS (HTTP is allowed only for localhost in development).', 400)
  }
  if (parsed.username || parsed.password) {
    throw new HttpError('Webhook URL must not embed credentials.', 400)
  }
  return parsed.toString()
}

function toIntegrationView(row: IntegrationSummaryRow | null, provider: IntegrationProvider): IntegrationView {
  if (provider === 'resend') {
    const config = parseResendConfig(row)
    const hasStoredSecret = Boolean(row?.has_stored_secret)
    const envKey = envResendApiKey()
    const secretSource = hasStoredSecret ? 'organization' : envKey ? 'environment' : 'none'
    const effectiveFrom = config.fromEmail || envResendFromEmail()
    const configured = Boolean(effectiveFrom && secretSource !== 'none')
    return {
      provider,
      enabled: Boolean(row?.enabled),
      configured,
      hasStoredSecret,
      secretSource,
      config: { fromEmail: config.fromEmail, fromName: config.fromName },
      lastStatus: row?.last_status ?? (configured ? 'configured' : 'not_configured'),
      lastMessage: row?.last_message ?? '',
      lastCheckedAt: row?.last_checked_at ?? null,
      updatedAt: row?.updated_at ?? null,
    }
  }
  const config = parseWebhookConfig(row)
  const hasStoredSecret = Boolean(row?.has_stored_secret)
  const envSecret = envWebhookSecret()
  const secretSource = hasStoredSecret ? 'organization' : envSecret.length >= 32 ? 'environment' : 'none'
  const configured = Boolean(config.url && secretSource !== 'none')
  return {
    provider,
    enabled: Boolean(row?.enabled),
    configured,
    hasStoredSecret,
    secretSource,
    config,
    lastStatus: row?.last_status ?? (configured ? 'configured' : 'not_configured'),
    lastMessage: row?.last_message ?? '',
    lastCheckedAt: row?.last_checked_at ?? null,
    updatedAt: row?.updated_at ?? null,
  }
}

function integrationSelectColumns() {
  return 'id, organization_id, provider, enabled, config, last_status, last_message, last_checked_at, created_at, updated_at, (secret_ciphertext IS NOT NULL) AS has_stored_secret'
}

export async function listIntegrations(sql: SqlClient, organizationId: string): Promise<IntegrationView[]> {
  const rows = await sql.query<IntegrationSummaryRow>(
    `SELECT ${integrationSelectColumns()} FROM public.integrations WHERE organization_id = $1::uuid`,
    [organizationId],
  )
  return INTEGRATION_PROVIDERS.map((provider) =>
    toIntegrationView(rows.find((row) => row.provider === provider) ?? null, provider),
  )
}

export function assertIntegrationAdmin(membership: Membership) {
  if (!ADMIN_ROLES.includes(membership.role)) {
    throw new HttpError('Only workspace owners or admins can manage integrations.', 403)
  }
}

async function loadIntegrationRow(sql: SqlClient, organizationId: string, provider: IntegrationProvider) {
  const rows = await sql.query<IntegrationRow>(
    `SELECT id, organization_id, provider, enabled, config, secret_ciphertext, last_status, last_message, last_checked_at, created_at, updated_at
     FROM public.integrations WHERE organization_id = $1::uuid AND provider = $2 LIMIT 1`,
    [organizationId, provider],
  )
  return rows[0] ?? null
}

function assertAllowedFields(body: Record<string, unknown>, allowed: string[]) {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw new HttpError(`Unexpected field: ${key}.`, 400)
  }
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new HttpError(`${field} must be true or false.`, 400)
  return value
}

function optionalSecret(value: unknown, field: string, minLength: number, maxLength: number) {
  if (value === undefined) return { provided: false, value: '' }
  if (typeof value !== 'string') throw new HttpError(`${field} must be a string.`, 400)
  const trimmed = value.trim()
  if (trimmed === '') return { provided: false, value: '' }
  if (trimmed.length < minLength || trimmed.length > maxLength || /\s/.test(trimmed)) {
    throw new HttpError(`${field} must be ${minLength}–${maxLength} characters with no whitespace.`, 400)
  }
  return { provided: true, value: trimmed }
}

function encryptOrFail(value: string): string {
  const encrypted = encryptSecret(value)
  if (!encrypted) {
    throw new HttpError(
      'Secret storage is not configured on the server. Set a 32+ character INTEGRATIONS_ENCRYPTION_KEY before storing provider secrets.',
      503,
    )
  }
  return encrypted
}

export async function saveIntegration(
  sql: SqlClient,
  membership: Membership,
  providerInput: string,
  body: Record<string, unknown>,
): Promise<IntegrationView> {
  if (!isProvider(providerInput)) throw new HttpError('Unknown integration provider.', 404)
  const provider = providerInput
  assertIntegrationAdmin(membership)
  const organizationId = membership.organization.id
  const existing = await loadIntegrationRow(sql, organizationId, provider)
  const removeSecret = optionalBoolean(body.removeSecret, 'removeSecret') ?? false

  let config: IntegrationConfig
  let secretCiphertext: string | null
  let enabled: boolean
  let message: string

  if (provider === 'resend') {
    assertAllowedFields(body, ['enabled', 'fromEmail', 'fromName', 'apiKey', 'removeSecret'])
    enabled = optionalBoolean(body.enabled, 'enabled') ?? existing?.enabled ?? false
    const current = parseResendConfig(existing)
    let fromEmail = current.fromEmail
    if (body.fromEmail !== undefined) {
      fromEmail = boundedString(body.fromEmail, 'Sender email', 254, false)
      if (fromEmail && !isEmail(fromEmail)) throw new HttpError('Enter a valid sender email address.', 400)
    }
    const fromName = body.fromName !== undefined ? boundedString(body.fromName, 'Sender name', 80, false) : current.fromName
    if (/[\r\n<>]/.test(fromName)) {
      throw new HttpError('Sender name must not contain line breaks or angle brackets.', 400)
    }
    const apiKey = optionalSecret(body.apiKey, 'Resend API key', 8, 300)
    if (removeSecret) secretCiphertext = null
    else if (apiKey.provided) secretCiphertext = encryptOrFail(apiKey.value)
    else secretCiphertext = existing?.secret_ciphertext ?? null
    if (enabled && !(fromEmail || envResendFromEmail())) {
      throw new HttpError('Add a sender email (or set RESEND_FROM_EMAIL) before enabling Resend.', 400)
    }
    config = { fromEmail, fromName }
    message = enabled
      ? 'Resend settings saved and enabled. Send a test to verify the connection.'
      : 'Resend settings saved. Enable Resend to deliver approved replies by email.'
  } else {
    assertAllowedFields(body, ['enabled', 'url', 'timeoutSeconds', 'signingSecret', 'removeSecret'])
    enabled = optionalBoolean(body.enabled, 'enabled') ?? existing?.enabled ?? false
    const current = parseWebhookConfig(existing)
    let url = current.url
    if (body.url !== undefined) {
      const candidate = boundedString(body.url, 'Webhook URL', 2048, false)
      url = candidate ? normalizeWebhookUrl(candidate) : ''
    }
    let timeoutSeconds = current.timeoutSeconds
    if (body.timeoutSeconds !== undefined) {
      const value = Number(body.timeoutSeconds)
      if (!Number.isInteger(value) || value < 1 || value > 30) {
        throw new HttpError('Webhook timeout must be a whole number of seconds between 1 and 30.', 400)
      }
      timeoutSeconds = value
    }
    const signingSecret = optionalSecret(body.signingSecret, 'Webhook signing secret', 32, 512)
    if (removeSecret) secretCiphertext = null
    else if (signingSecret.provided) secretCiphertext = encryptOrFail(signingSecret.value)
    else secretCiphertext = existing?.secret_ciphertext ?? null
    if (enabled && !url) throw new HttpError('Add a webhook URL before enabling the webhook integration.', 400)
    config = { url, timeoutSeconds }
    message = enabled
      ? 'Signed webhook settings saved and enabled. Send a test to verify the receiver.'
      : 'Signed webhook settings saved. Enable the webhook to dispatch approved actions.'
  }

  const upserted = await sql.query<{ id: string }>(
    `INSERT INTO public.integrations (organization_id, provider, enabled, config, secret_ciphertext, last_status, last_message)
     VALUES ($1::uuid, $2, $3, $4::jsonb, $5, 'configured', $6)
     ON CONFLICT (organization_id, provider) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       config = EXCLUDED.config,
       secret_ciphertext = EXCLUDED.secret_ciphertext,
       last_status = 'configured',
       last_message = EXCLUDED.last_message,
       updated_at = now()
     RETURNING id`,
    [organizationId, provider, enabled, JSON.stringify(config), secretCiphertext, message],
  )
  if (!upserted[0]) throw new HttpError('The integration settings could not be saved.', 500)

  if (enabled) {
    // Exactly one outbound provider is active per workspace so execution mode
    // is deterministic.
    await sql.query(
      `UPDATE public.integrations SET enabled = false, updated_at = now()
       WHERE organization_id = $1::uuid AND provider <> $2 AND enabled = true`,
      [organizationId, provider],
    )
  }

  const rows = await sql.query<IntegrationSummaryRow>(
    `SELECT ${integrationSelectColumns()} FROM public.integrations WHERE organization_id = $1::uuid AND provider = $2 LIMIT 1`,
    [organizationId, provider],
  )
  return toIntegrationView(rows[0] ?? null, provider)
}

async function persistIntegrationStatus(
  sql: SqlClient,
  organizationId: string,
  provider: IntegrationProvider,
  config: IntegrationConfig,
  secretCiphertext: string | null,
  status: IntegrationStatus,
  message: string,
) {
  await sql.query(
    `INSERT INTO public.integrations (organization_id, provider, enabled, config, secret_ciphertext, last_status, last_message, last_checked_at)
     VALUES ($1::uuid, $2, false, $3::jsonb, $4, $5, $6, now())
     ON CONFLICT (organization_id, provider) DO UPDATE SET
       last_status = EXCLUDED.last_status,
       last_message = EXCLUDED.last_message,
       last_checked_at = now(),
       updated_at = now()`,
    [organizationId, provider, JSON.stringify(config), secretCiphertext, status, message.slice(0, 600)],
  )
}

export async function testIntegration(
  sql: SqlClient,
  membership: Membership,
  providerInput: string,
): Promise<{ ok: boolean; status: IntegrationStatus; message: string; integration: IntegrationView }> {
  if (!isProvider(providerInput)) throw new HttpError('Unknown integration provider.', 404)
  const provider = providerInput
  assertIntegrationAdmin(membership)
  const organizationId = membership.organization.id
  const existing = await loadIntegrationRow(sql, organizationId, provider)

  let status: IntegrationStatus = 'failed'
  let message = ''
  let config: IntegrationConfig = {}

  if (provider === 'resend') {
    config = parseResendConfig(existing)
    const envSender = resendEnvSender()
    const apiKey = (decryptSecret(existing?.secret_ciphertext) || '').trim() || envResendApiKey()
    const fromEmail = config.fromEmail || envSender.email
    const fromName = config.fromName || (config.fromEmail ? '' : envSender.name)
    if (!apiKey) {
      message = 'RESEND_API_KEY is not configured. Store a workspace API key or set the server key, then test again.'
    } else if (!fromEmail || !isEmail(fromEmail)) {
      message = 'Set a valid sender email (or RESEND_FROM_EMAIL) before testing Resend.'
    } else {
      // Sending-access keys cannot read /domains or /api-keys, so the test
      // sends a real message through the same /emails endpoint used for delivery.
      const adminEmail = (membership.user.email || '').trim().toLowerCase()
      const testRecipient = isEmail(adminEmail) ? adminEmail : resendOwnerEmail()
      const result = await sendResendEmail({
        apiKey,
        fromEmail,
        fromName,
        to: testRecipient,
        subject: 'ResolveOps Resend connection test',
        text: [
          `This is a connection test from ${membership.organization.name || 'your ResolveOps workspace'}.`,
          '',
          `Resend accepted the API key and delivered this message from ${fromEmail}.`,
          'Approved customer replies will be delivered through this sender.',
        ].join('\n'),
        replyTo: resendOwnerEmail(),
        idempotencyKey: `resend-test-${randomUUID()}`,
        purpose: 'connection-test',
      })
      if (result.ok) {
        status = 'active'
        message = `Test email sent to ${testRecipient} from ${fromEmail}. Deliveries will use this sender.`
      } else {
        message = result.message
        console.error('[resend] connection test failed.', {
          organizationId,
          errorCode: result.errorCode,
          httpStatus: result.httpStatus,
        })
      }
    }
  } else {
    config = parseWebhookConfig(existing)
    const secret = decryptSecret(existing?.secret_ciphertext) || envWebhookSecret()
    if (!config.url) {
      message = 'Add a webhook URL before testing the integration.'
    } else if (!secret || secret.length < 32) {
      message = 'Store a 32+ character signing secret (or set ACTION_EXECUTOR_WEBHOOK_SECRET) before testing.'
    } else {
      try {
        const targetUrl = normalizeWebhookUrl(config.url)
        const body = JSON.stringify({
          event: 'resolveops.integration.test',
          organization_id: organizationId,
          sent_at: new Date().toISOString(),
        })
        const timestamp = Math.floor(Date.now() / 1000).toString()
        const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
        const response = await fetch(targetUrl, {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            'X-ResolveOps-Timestamp': timestamp,
            'X-ResolveOps-Signature': `sha256=${signature}`,
            'Idempotency-Key': `integration-test-${randomUUID()}`,
          },
          body,
          signal: AbortSignal.timeout(config.timeoutSeconds ? config.timeoutSeconds * 1000 : 8000),
        })
        if (response.ok) {
          status = 'active'
          message = `Receiver acknowledged the signed test event (HTTP ${response.status}).`
        } else {
          message = `Webhook receiver returned HTTP ${response.status}.`
        }
      } catch {
        message = 'The webhook receiver did not acknowledge the signed test event before timing out.'
      }
    }
  }

  await persistIntegrationStatus(
    sql,
    organizationId,
    provider,
    config,
    existing?.secret_ciphertext ?? null,
    status,
    message,
  )
  const rows = await sql.query<IntegrationSummaryRow>(
    `SELECT ${integrationSelectColumns()} FROM public.integrations WHERE organization_id = $1::uuid AND provider = $2 LIMIT 1`,
    [organizationId, provider],
  )
  return {
    ok: status === 'active',
    status,
    message,
    integration: toIntegrationView(rows[0] ?? null, provider),
  }
}

export async function updateIntegrationStatus(
  sql: SqlClient,
  organizationId: string,
  integrationId: string | null,
  status: IntegrationStatus,
  message: string,
) {
  if (!integrationId) return
  await sql.query(
    `UPDATE public.integrations
     SET last_status = $3, last_message = $4, last_checked_at = now(), updated_at = now()
     WHERE id = $1::uuid AND organization_id = $2::uuid`,
    [integrationId, organizationId, status, message.slice(0, 600)],
  )
}

// Resolves the single outbound executor for a workspace: an enabled workspace
// integration wins, otherwise the server-level ACTION_EXECUTOR_MODE applies.
export async function resolveExecutionTarget(sql: SqlClient, organizationId: string): Promise<ExecutionTarget> {
  const rows = await sql.query<IntegrationRow>(
    `SELECT id, organization_id, provider, enabled, config, secret_ciphertext, last_status, last_message, last_checked_at, created_at, updated_at
     FROM public.integrations
     WHERE organization_id = $1::uuid AND enabled = true
     ORDER BY CASE provider WHEN 'resend' THEN 0 ELSE 1 END
     LIMIT 1`,
    [organizationId],
  )
  const row = rows[0]
  if (row?.provider === 'resend') {
    const config = parseResendConfig(row)
    const apiKey = (decryptSecret(row.secret_ciphertext) || '').trim() || envResendApiKey()
    const envSender = resendEnvSender()
    return {
      mode: 'resend',
      integrationId: row.id,
      provider: 'resend',
      apiKey: apiKey || null,
      fromEmail: config.fromEmail || envSender.email,
      fromName: config.fromName || (config.fromEmail ? '' : envSender.name),
      source: 'organization',
    }
  }
  if (row?.provider === 'webhook') {
    const config = parseWebhookConfig(row)
    return {
      mode: 'webhook',
      integrationId: row.id,
      provider: 'webhook',
      url: config.url,
      secret: decryptSecret(row.secret_ciphertext) || envWebhookSecret() || null,
      timeoutSeconds: config.timeoutSeconds,
      source: 'organization',
    }
  }
  const mode = envExecutorMode()
  if (mode === 'resend') {
    const sender = resendEnvSender()
    return {
      mode: 'resend',
      integrationId: null,
      provider: 'resend',
      apiKey: envResendApiKey() || null,
      fromEmail: sender.email,
      fromName: sender.name,
      source: 'environment',
    }
  }
  if (mode === 'webhook') {
    return {
      mode: 'webhook',
      integrationId: null,
      provider: 'webhook',
      url: envWebhookUrl(),
      secret: envWebhookSecret() || null,
      timeoutSeconds: envWebhookTimeout(),
      source: 'environment',
    }
  }
  return {
    mode: 'dry_run',
    integrationId: null,
    provider: null,
    summary: 'Dry run — simulated only; no outbound delivery is attempted.',
  }
}

export async function describeActiveExecutor(
  sql: SqlClient,
  organizationId: string,
): Promise<ActiveExecutorSummary> {
  const target = await resolveExecutionTarget(sql, organizationId)
  if (target.mode === 'dry_run') {
    return {
      mode: 'dry_run',
      provider: null,
      detail: 'Dry run — executions are recorded as simulated and nothing leaves ResolveOps.',
    }
  }
  if (target.mode === 'resend') {
    return {
      mode: 'resend',
      provider: 'resend',
      detail: target.integrationId
        ? 'Resend email delivery using this workspace’s enabled integration.'
        : 'Resend email delivery configured through the server environment.',
    }
  }
  return {
    mode: 'webhook',
    provider: 'webhook',
    detail: target.integrationId
      ? 'Signed webhook delivery using this workspace’s enabled integration.'
      : 'Signed webhook delivery configured through the server environment.',
  }
}

export function getIntegrationEnvStatus() {
  return {
    resendApiKeyConfigured: Boolean(envResendApiKey()),
    resendFromConfigured: Boolean((process.env.RESEND_FROM_EMAIL || '').trim()),
    webhookEnvConfigured: Boolean(envWebhookUrl() && envWebhookSecret().length >= 32),
    encryptionConfigured: isSecretEncryptionConfigured(),
  }
}
