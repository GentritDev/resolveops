import {
  parseResendSender,
  RESEND_FALLBACK_FROM,
  type ResendSender,
} from '@/src/lib/resend-preset'
import { isEmail } from './http'

export const RESEND_API_ORIGIN = 'https://api.resend.com'
export const RESEND_EMAILS_ENDPOINT = `${RESEND_API_ORIGIN}/emails`

export function resendEnvApiKey() {
  return (process.env.RESEND_API_KEY || '').trim()
}

// Single source of truth for the fallback sender: RESEND_FROM_EMAIL when set,
// otherwise "ResolveOps <notifications@mail.gentrit.me>". Accepts a display-name
// form ("Name <email>") so fromEmail/fromName stay usable by validators.
export function resendEnvSender(): ResendSender {
  const raw = (process.env.RESEND_FROM_EMAIL || '').trim() || RESEND_FALLBACK_FROM
  const parsed = parseResendSender(raw)
  return { name: parsed.name, email: parsed.email }
}

export type ResendSendResult =
  | { ok: true; providerMessageId: string | null }
  | { ok: false; errorCode: string; message: string; httpStatus?: number }

export async function sendResendEmail(input: {
  apiKey: string | null | undefined
  fromEmail: string
  fromName?: string
  to: string
  subject: string
  text: string
  idempotencyKey: string
  timeoutSeconds?: number
}): Promise<ResendSendResult> {
  const apiKey = (input.apiKey || '').trim()
  const fromEmail = (input.fromEmail || '').trim()
  const to = (input.to || '').trim()
  const text = (input.text || '').trim()

  if (!apiKey) {
    const message = 'RESEND_API_KEY is not configured. Add the server key or store a workspace API key before executing.'
    console.error('[resend] send aborted: RESEND_API_KEY is missing.', { idempotencyKey: input.idempotencyKey })
    return { ok: false, errorCode: 'resend_not_configured', message }
  }
  if (!fromEmail || !isEmail(fromEmail)) {
    const message = 'RESEND_FROM_EMAIL or a workspace sender email (valid address) is required before executing.'
    console.error('[resend] send aborted: sender address is missing or invalid.', {
      idempotencyKey: input.idempotencyKey,
      fromEmail,
    })
    return { ok: false, errorCode: 'sender_not_configured', message }
  }
  if (!to || !isEmail(to)) {
    const message = 'The ticket has no valid customer email address to send to.'
    console.error('[resend] send aborted: recipient address is missing or invalid.', {
      idempotencyKey: input.idempotencyKey,
      to,
    })
    return { ok: false, errorCode: 'invalid_recipient', message }
  }
  if (!text) {
    const message = 'The approved reply is empty. Add a customer reply before executing.'
    console.error('[resend] send aborted: reply body is empty.', { idempotencyKey: input.idempotencyKey })
    return { ok: false, errorCode: 'empty_reply', message }
  }

  const senderName = (input.fromName || '').replace(/[\r\n<>]+/g, ' ').trim()
  const from = senderName ? `${senderName} <${fromEmail}>` : fromEmail
  const timeoutSeconds = Math.min(
    30,
    Math.max(1, Number(input.timeoutSeconds ?? process.env.ACTION_EXECUTOR_TIMEOUT_SECONDS) || 10),
  )

  let response: Response
  try {
    response = await fetch(RESEND_EMAILS_ENDPOINT, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': input.idempotencyKey,
      },
      body: JSON.stringify({ from, to: [to], subject: input.subject, text }),
      signal: AbortSignal.timeout(timeoutSeconds * 1000),
    })
  } catch (error) {
    const message =
      'Resend did not confirm acceptance (timeout or network error). The delivery was not retried to prevent duplicate email.'
    console.error('[resend] send failed before confirmation.', {
      idempotencyKey: input.idempotencyKey,
      from,
      to,
      error: error instanceof Error ? error.name : 'UnknownError',
    })
    return { ok: false, errorCode: 'resend_unconfirmed', message }
  }

  const data = (await response.json().catch(() => null)) as { id?: unknown; message?: unknown } | null

  if (!response.ok) {
    const providerMessage =
      typeof data?.message === 'string' && data.message.trim() ? data.message.trim().slice(0, 200) : ''
    const errorCode = response.status === 401 || response.status === 403 ? 'resend_unauthorized' : 'resend_rejected'
    const message = providerMessage
      ? `Resend rejected the email (HTTP ${response.status}): ${providerMessage}`
      : `Resend rejected the email with HTTP ${response.status}.`
    console.error('[resend] send rejected by provider.', {
      idempotencyKey: input.idempotencyKey,
      status: response.status,
      providerMessage: providerMessage || undefined,
      from,
      to,
      subject: input.subject,
    })
    return { ok: false, errorCode, message, httpStatus: response.status }
  }

  const providerMessageId = typeof data?.id === 'string' && data.id.trim() ? data.id.trim() : null
  return { ok: true, providerMessageId }
}
