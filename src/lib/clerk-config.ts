// Publishable keys are public by design (they ship to the browser).
const SELECTED_PUBLISHABLE_KEY = 'pk_test_cHJvcGVyLWZlbGluZS0yNTEzLmNsZXJrLmFjY291bnRzLmRldiQ'
const CLERK_API_JWKS_URL = 'https://api.clerk.com/v1/jwks'
const JWKS_TIMEOUT_MS = 4000

export type ClerkServerConfig = { publishableKey: string; secretKey: string }

function isLivePublishableKey(key: string) {
  return key.startsWith('pk_live_')
}

export function getPreferredPublishableKey(): string {
  const fromEnv = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? ''
  return isLivePublishableKey(fromEnv) ? fromEnv : SELECTED_PUBLISHABLE_KEY
}

export function getSecretKeyCandidates(): string[] {
  const values = [
    process.env.CLERK_SECRET_KEY,
    process.env.CLERK_SECRET_KEY_2,
    process.env.CLERK_SECRET_KEY_3,
    process.env.CLERK_SECRET_KEY_4,
  ]
  return values.filter((value): value is string => typeof value === 'string' && /^sk_(test|live)_/.test(value))
}

function frontendApiFor(publishableKey: string): string {
  const payload = publishableKey.split('_')[2] ?? ''
  if (!payload) return ''
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    return atob(padded).replace(/\$$/, '')
  } catch {
    return ''
  }
}

async function fetchJwksKids(url: string, bearer?: string): Promise<string> {
  const response = await fetch(url, {
    cache: 'no-store',
    signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
    headers: bearer ? { Authorization: `Bearer ${bearer}` } : undefined,
  })
  if (!response.ok) return ''
  const body = (await response.json()) as { keys?: Array<{ kid?: string }> }
  return (body.keys ?? [])
    .map((key) => key.kid ?? '')
    .filter(Boolean)
    .sort()
    .join(',')
}

// Each Clerk instance has a unique JWKS key id, so comparing key ids proves a
// secret key belongs to the same Clerk application as the publishable key.
async function findSecretKeyForInstance(publishableKey: string, candidates: string[]): Promise<string> {
  const frontendApi = frontendApiFor(publishableKey)
  if (!frontendApi) return ''
  const frontendKids = await fetchJwksKids(`https://${frontendApi}/.well-known/jwks.json`)
  if (!frontendKids) return ''
  for (const candidate of candidates) {
    if ((await fetchJwksKids(CLERK_API_JWKS_URL, candidate)) === frontendKids) return candidate
  }
  return ''
}

let configPromise: Promise<ClerkServerConfig> | undefined

async function resolveClerkServerConfig(): Promise<ClerkServerConfig> {
  const publishableKey = getPreferredPublishableKey()
  const candidates = getSecretKeyCandidates()
  let secretKey = ''
  try {
    secretKey = await findSecretKeyForInstance(publishableKey, candidates)
  } catch {
    secretKey = ''
  }
  if (secretKey) return { publishableKey, secretKey }
  const envPublishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || publishableKey
  return { publishableKey: envPublishableKey, secretKey: candidates[0] ?? '' }
}

export function getClerkServerConfig(): Promise<ClerkServerConfig> {
  if (!configPromise) configPromise = resolveClerkServerConfig()
  return configPromise
}
