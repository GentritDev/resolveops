import { randomUUID } from 'node:crypto'
import { INQUIRY_SOURCES, INQUIRY_TOPICS, type InquirySource } from '@/src/lib/inquiry-types'
import type { SqlClient } from './db'
import { boundedString, HttpError, isEmail } from './http'
import { enforceRateLimit } from './intake'
import { resendEnvApiKey, resendEnvSender, resendOwnerEmail, sendResendEmail } from './resend'

export type InquiryResult = { ok: true }

function singleLine(value: string) {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

export async function submitInquiry(
  sql: SqlClient,
  input: { clientIp: string; body: Record<string, unknown> },
): Promise<InquiryResult> {
  const ipKey = input.clientIp.slice(0, 80) || 'unknown'
  await enforceRateLimit(sql, `inquiry:ip:${ipKey}`, 5, 600)
  await enforceRateLimit(sql, 'inquiry:global', 60, 600)

  const name = singleLine(boundedString(input.body.name, 'Name', 120))
  const email = boundedString(input.body.email, 'Email', 254).toLowerCase()
  if (!isEmail(email)) throw new HttpError('Enter a valid email address.', 400)
  const company = singleLine(boundedString(input.body.company, 'Company', 160, false))
  const topic = boundedString(input.body.topic, 'Topic', 60)
  if (!(INQUIRY_TOPICS as readonly string[]).includes(topic)) {
    throw new HttpError('Choose a topic from the list.', 400)
  }
  const message = boundedString(input.body.message, 'Message', 5000)
  if (message.length < 10) throw new HttpError('Message must be at least 10 characters.', 400)
  const sourceInput = boundedString(input.body.source, 'Source', 40, false)
  const source: InquirySource = (INQUIRY_SOURCES as readonly string[]).includes(sourceInput)
    ? (sourceInput as InquirySource)
    : 'contact'

  const apiKey = resendEnvApiKey()
  const ownerEmail = resendOwnerEmail()
  if (!apiKey) {
    console.error('[inquiry] RESEND_API_KEY is not configured; inquiry was not sent.')
    throw new HttpError(`Inquiries are temporarily unavailable. Please email ${ownerEmail} directly.`, 503)
  }

  const sender = resendEnvSender()
  const subject = singleLine(`New ResolveOps inquiry — ${topic} (${name})`).slice(0, 180)
  const text = [
    'New inquiry from the ResolveOps website.',
    '',
    `Topic: ${topic}`,
    `Source: ${source}`,
    `Name: ${name}`,
    `Email: ${email}`,
    `Company: ${company || '—'}`,
    '',
    'Message:',
    message,
  ].join('\n')

  const result = await sendResendEmail({
    apiKey,
    fromEmail: sender.email,
    fromName: sender.name,
    to: ownerEmail,
    replyTo: email,
    subject,
    text,
    idempotencyKey: `inquiry-${randomUUID()}`,
  })
  if (!result.ok) {
    console.error('[inquiry] Resend rejected the inquiry email.', {
      errorCode: result.errorCode,
      httpStatus: result.httpStatus,
      message: result.message,
    })
    throw new HttpError(`Your message could not be sent right now. Please email ${ownerEmail} directly.`, 502)
  }

  return { ok: true }
}
