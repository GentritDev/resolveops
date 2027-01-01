export const RESEND_FALLBACK_FROM_NAME = 'ResolveOps'
export const RESEND_FALLBACK_FROM_EMAIL = 'notifications@mail.gentrit.me'
export const RESEND_FALLBACK_FROM = `${RESEND_FALLBACK_FROM_NAME} <${RESEND_FALLBACK_FROM_EMAIL}>`
export const RESEND_VERIFIED_DOMAIN = 'mail.gentrit.me'
// Owner inbox that receives website inquiries and Reply-To for customer replies.
export const RESEND_OWNER_EMAIL = 'gentrit.a.tech@gmail.com'

export type ResendSender = { name: string; email: string }

// Accepts either "Name <email@domain>" or a bare "email@domain".
export function parseResendSender(value: string): ResendSender {
  const cleaned = value.replace(/[\r\n]+/g, ' ').trim()
  const bracket = cleaned.match(/^(.*)<([^<>]+)>\s*$/)
  if (bracket) {
    return {
      name: bracket[1].trim().replace(/^"|"$/g, '').trim(),
      email: bracket[2].trim(),
    }
  }
  return { name: '', email: cleaned }
}
