import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

const ALGORITHM = 'aes-256-gcm'
const AAD = Buffer.from('resolveops.integration.secret.v1', 'utf8')

// Secrets stored for workspace integrations (API keys and webhook signing
// secrets) are encrypted at rest and never returned to client components.
function encryptionKey(): Buffer | null {
  const material =
    process.env.INTEGRATIONS_ENCRYPTION_KEY ||
    process.env.CLERK_SECRET_KEY ||
    process.env.CLERK_SECRET_KEY_2 ||
    ''
  if (material.length < 32) return null
  return createHash('sha256').update(material, 'utf8').digest()
}

export function isSecretEncryptionConfigured() {
  return encryptionKey() !== null
}

export function encryptSecret(plaintext: string): string | null {
  const key = encryptionKey()
  if (!key) return null
  const iv = randomBytes(12)
  const cipher = createCipheriv(ALGORITHM, key, iv)
  cipher.setAAD(AAD)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.')
}

export function decryptSecret(payload: string | null | undefined): string | null {
  if (!payload || !payload.startsWith('v1.')) return null
  const key = encryptionKey()
  if (!key) return null
  const [version, ivPart, tagPart, dataPart] = payload.split('.')
  if (version !== 'v1' || !ivPart || !tagPart || !dataPart) return null
  try {
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivPart, 'base64url'))
    decipher.setAAD(AAD)
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'))
    return Buffer.concat([
      decipher.update(Buffer.from(dataPart, 'base64url')),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    return null
  }
}
