'use client'

import { useState } from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { ClerkProvider, SignInButton, UserButton, useAuth } from '@clerk/nextjs'
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Mail,
  PlugZap,
  ShieldCheck,
  Webhook,
  Zap,
} from 'lucide-react'
import WorkspaceNav from '@/src/components/workspace-nav'
import {
  RESEND_FALLBACK_FROM,
  RESEND_FALLBACK_FROM_EMAIL,
  RESEND_VERIFIED_DOMAIN,
} from '@/src/lib/resend-preset'
import type {
  IntegrationEnvStatus,
  IntegrationsResponse,
  IntegrationStatus,
  IntegrationTestResponse,
  IntegrationView,
} from '@/src/lib/integration-types'

async function fetchIntegrations(url: string): Promise<IntegrationsResponse> {
  const response = await fetch(url, { cache: 'no-store' })
  const data = (await response.json().catch(() => null)) as (IntegrationsResponse & { error?: string }) | null
  if (!response.ok) {
    const error = new Error(data?.error ?? 'Could not load integrations.') as Error & { status?: number }
    error.status = response.status
    throw error
  }
  return data as IntegrationsResponse
}

function formatTimestamp(value: string | null) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}

const STATUS_LABELS: Record<IntegrationStatus, string> = {
  not_configured: 'Not configured',
  configured: 'Saved · not tested',
  active: 'Verified',
  failed: 'Failed',
}

function statusTone(status: IntegrationStatus) {
  if (status === 'active') return 'bg-primary/10 text-primary'
  if (status === 'failed') return 'bg-danger/10 text-danger'
  if (status === 'configured') return 'bg-warning/10 text-warning'
  return 'bg-muted text-muted-foreground'
}

function StatusPill({ status }: { status: IntegrationStatus }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] ${statusTone(status)}`}
    >
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {STATUS_LABELS[status]}
    </span>
  )
}

function EnabledPill({ enabled }: { enabled: boolean }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] ${
        enabled ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
      }`}
    >
      {enabled ? 'Active' : 'Inactive'}
    </span>
  )
}

function ProviderStatusLine({ integration }: { integration: IntegrationView }) {
  const checked = formatTimestamp(integration.lastCheckedAt)
  return (
    <div className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted-foreground">
      <p className="text-pretty">
        <span className="font-semibold text-foreground">Last result:</span>{' '}
        {integration.lastMessage || 'No delivery or connection test has run yet.'}
      </p>
      {checked && <p className="mt-0.5">Checked {checked}</p>}
    </div>
  )
}

function CardFeedback({ error, notice }: { error: string; notice: string }) {
  if (error) {
    return (
      <p role="alert" className="form-error mx-5 mb-4">
        {error}
      </p>
    )
  }
  if (notice) {
    return (
      <p role="status" className="form-success mx-5 mb-4">
        {notice}
      </p>
    )
  }
  return null
}

const inputClass =
  'h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary'
const labelClass = 'text-xs font-semibold'

function ResendCard({
  integration,
  env,
  onChanged,
}: {
  integration: IntegrationView
  env: IntegrationEnvStatus
  onChanged: () => Promise<unknown>
}) {
  const [fromEmail, setFromEmail] = useState(String(integration.config.fromEmail ?? ''))
  const [fromName, setFromName] = useState(String(integration.config.fromName ?? ''))
  const [apiKey, setApiKey] = useState('')
  const [removeSecret, setRemoveSecret] = useState(false)
  const [enabled, setEnabled] = useState(integration.enabled)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const secretSummary = integration.hasStoredSecret
    ? `A workspace API key is stored (encrypted).${env.resendApiKeyConfigured ? ' RESEND_API_KEY is also available as a fallback.' : ''}`
    : env.resendApiKeyConfigured
      ? 'Using RESEND_API_KEY from the server environment. Store a workspace key below to override it.'
      : 'No Resend API key is available. Set RESEND_API_KEY in the environment or store a workspace key below.'

  async function save() {
    setError('')
    setNotice('')
    setSaving(true)
    try {
      const response = await fetch('/api/integrations/resend', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          fromEmail,
          fromName,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          ...(removeSecret && !apiKey.trim() ? { removeSecret: true } : {}),
        }),
      })
      const payload = (await response.json().catch(() => null)) as
        | { integration?: IntegrationView; error?: string }
        | null
      if (!response.ok || !payload?.integration) {
        throw new Error(payload?.error ?? 'Could not save Resend settings.')
      }
      setEnabled(payload.integration.enabled)
      setFromEmail(String(payload.integration.config.fromEmail ?? ''))
      setFromName(String(payload.integration.config.fromName ?? ''))
      setApiKey('')
      setRemoveSecret(false)
      setNotice('Resend settings saved.')
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save Resend settings.')
    } finally {
      setSaving(false)
    }
  }

  async function test() {
    setError('')
    setNotice('')
    setTesting(true)
    try {
      const response = await fetch('/api/integrations/resend/test', { method: 'POST' })
      const payload = (await response.json().catch(() => null)) as
        | (IntegrationTestResponse & { error?: string })
        | null
      if (!response.ok || !payload?.integration) {
        throw new Error(payload?.error ?? 'Could not test the Resend connection.')
      }
      await onChanged()
      if (payload.ok) setNotice(payload.message)
      else setError(payload.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not test the Resend connection.')
    } finally {
      setTesting(false)
    }
  }

  return (
    <section className="rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-primary">
            <Mail size={17} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              Resend email
              <EnabledPill enabled={integration.enabled} />
              <StatusPill status={integration.lastStatus} />
            </h2>
            <p className="mt-1 max-w-xl text-pretty text-xs leading-relaxed text-muted-foreground">
              Sends the approved customer reply as a real email through Resend. Delivery is idempotent, retried without
              duplicates, and recorded in the audit log with the provider message id.
            </p>
          </div>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
            className="size-4 accent-primary"
          />
          Active executor
        </label>
      </div>

      <div className="grid gap-4 px-5 py-5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor="resend-from-email" className={labelClass}>
            Sender email
          </label>
          <input
            id="resend-from-email"
            type="email"
            value={fromEmail}
            onChange={(event) => setFromEmail(event.target.value)}
            placeholder={RESEND_FALLBACK_FROM_EMAIL}
            autoComplete="off"
            aria-describedby="resend-sender-note"
            className={inputClass}
          />
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => setFromEmail(RESEND_FALLBACK_FROM_EMAIL)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-semibold transition-colors ${
                fromEmail === RESEND_FALLBACK_FROM_EMAIL
                  ? 'border-primary/40 bg-primary/10 text-primary'
                  : 'border-border bg-muted text-foreground hover:border-primary/40 hover:text-primary'
              }`}
            >
              <Zap size={12} aria-hidden="true" />
              Use {RESEND_FALLBACK_FROM_EMAIL}
            </button>
            {fromEmail === RESEND_FALLBACK_FROM_EMAIL && (
              <span role="status" className="text-[11px] font-medium text-primary">
                Domain sender applied
              </span>
            )}
          </div>
          <p
            id="resend-sender-note"
            className="rounded-md border border-border bg-muted px-2.5 py-1.5 text-pretty text-[11px] leading-relaxed text-muted-foreground"
          >
            <span className="font-semibold text-foreground">Default sender:</span>{' '}
            <span className="font-mono text-[10px]">{RESEND_FALLBACK_FROM}</span>
            {env.resendFromConfigured ? ' (RESEND_FROM_EMAIL is set on the server)' : ' when RESEND_FROM_EMAIL is unset'}.{' '}
            Delivery requires <span className="font-mono text-[10px]">{RESEND_VERIFIED_DOMAIN}</span> DNS (SPF/DKIM) to be
            verified.
          </p>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="resend-from-name" className={labelClass}>
            Sender name <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <input
            id="resend-from-name"
            value={fromName}
            onChange={(event) => setFromName(event.target.value)}
            placeholder="ResolveOps Support"
            autoComplete="off"
            className={inputClass}
          />
        </div>
      </div>

      <div className="space-y-2 border-t border-border px-5 py-4">
        <p className="flex items-center gap-1.5 text-xs font-semibold">
          <KeyRound size={13} className="text-primary" aria-hidden="true" /> Resend API key
        </p>
        <p className="text-pretty text-[11px] leading-relaxed text-muted-foreground">{secretSummary}</p>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <input
            type="password"
            value={apiKey}
            onChange={(event) => {
              setApiKey(event.target.value)
              if (event.target.value) setRemoveSecret(false)
            }}
            placeholder={
              integration.hasStoredSecret ? 'Stored — enter a new key to replace it' : 're_… (optional)'
            }
            aria-label="Resend API key"
            autoComplete="new-password"
            className={inputClass}
          />
          {integration.hasStoredSecret && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] font-medium text-muted-foreground">
              <input
                type="checkbox"
                checked={removeSecret}
                disabled={Boolean(apiKey.trim())}
                onChange={(event) => setRemoveSecret(event.target.checked)}
                className="size-4 accent-primary"
              />
              Remove stored key
            </label>
          )}
        </div>
        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <LockKeyhole size={12} aria-hidden="true" /> Keys are encrypted at rest and never returned to the browser.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background px-5 py-3.5">
        <ProviderStatusLine integration={integration} />
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void test()}
            disabled={testing || saving}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            {testing ? <LoaderCircle className="animate-spin" size={14} /> : <ShieldCheck size={14} />}
            Test connection
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || testing}
            className="btn-ink inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-semibold"
          >
            {saving ? <LoaderCircle className="animate-spin" size={14} /> : <CheckCircle2 size={14} />}
            Save Resend
          </button>
        </div>
      </div>
      <div className="pt-4">
        <CardFeedback error={error} notice={notice} />
      </div>
    </section>
  )
}

function WebhookCard({
  integration,
  env,
  onChanged,
}: {
  integration: IntegrationView
  env: IntegrationEnvStatus
  onChanged: () => Promise<unknown>
}) {
  const [url, setUrl] = useState(String(integration.config.url ?? ''))
  const [timeoutSeconds, setTimeoutSeconds] = useState(String(integration.config.timeoutSeconds ?? 8))
  const [signingSecret, setSigningSecret] = useState('')
  const [removeSecret, setRemoveSecret] = useState(false)
  const [enabled, setEnabled] = useState(integration.enabled)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const secretSummary = integration.hasStoredSecret
    ? `A signing secret is stored for this workspace (encrypted).${env.webhookEnvConfigured ? ' ACTION_EXECUTOR_WEBHOOK_SECRET is also available as a fallback.' : ''}`
    : env.webhookEnvConfigured
      ? 'Using ACTION_EXECUTOR_WEBHOOK_SECRET from the server environment. Store a workspace secret below to override it.'
      : 'No signing secret is available. Store a 32+ character secret below or set ACTION_EXECUTOR_WEBHOOK_SECRET.'

  async function save() {
    setError('')
    setNotice('')
    setSaving(true)
    try {
      const response = await fetch('/api/integrations/webhook', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          url,
          timeoutSeconds: Number(timeoutSeconds),
          ...(signingSecret.trim() ? { signingSecret: signingSecret.trim() } : {}),
          ...(removeSecret && !signingSecret.trim() ? { removeSecret: true } : {}),
        }),
      })
      const payload = (await response.json().catch(() => null)) as
        | { integration?: IntegrationView; error?: string }
        | null
      if (!response.ok || !payload?.integration) {
        throw new Error(payload?.error ?? 'Could not save webhook settings.')
      }
      setEnabled(payload.integration.enabled)
      setUrl(String(payload.integration.config.url ?? ''))
      setTimeoutSeconds(String(payload.integration.config.timeoutSeconds ?? 8))
      setSigningSecret('')
      setRemoveSecret(false)
      setNotice('Webhook settings saved.')
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save webhook settings.')
    } finally {
      setSaving(false)
    }
  }

  async function test() {
    setError('')
    setNotice('')
    setTesting(true)
    try {
      const response = await fetch('/api/integrations/webhook/test', { method: 'POST' })
      const payload = (await response.json().catch(() => null)) as
        | (IntegrationTestResponse & { error?: string })
        | null
      if (!response.ok || !payload?.integration) {
        throw new Error(payload?.error ?? 'Could not test the webhook receiver.')
      }
      await onChanged()
      if (payload.ok) setNotice(payload.message)
      else setError(payload.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not test the webhook receiver.')
    } finally {
      setTesting(false)
    }
  }

  return (
    <section className="rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-primary">
            <Webhook size={17} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              Signed webhook
              <EnabledPill enabled={integration.enabled} />
              <StatusPill status={integration.lastStatus} />
            </h2>
            <p className="mt-1 max-w-xl text-pretty text-xs leading-relaxed text-muted-foreground">
              Dispatches approved actions as HMAC-SHA256 signed JSON with a timestamp, timeout, and Idempotency-Key so
              your receiver can verify authenticity and deduplicate retries.
            </p>
          </div>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
            className="size-4 accent-primary"
          />
          Active executor
        </label>
      </div>

      <div className="grid gap-4 px-5 py-5 sm:grid-cols-[minmax(0,1fr)_9rem]">
        <div className="space-y-1.5">
          <label htmlFor="webhook-url" className={labelClass}>
            Destination URL
          </label>
          <input
            id="webhook-url"
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://hooks.yourdomain.com/resolveops"
            autoComplete="off"
            className={inputClass}
          />
          <p className="text-[11px] text-muted-foreground">HTTPS is required outside localhost.</p>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="webhook-timeout" className={labelClass}>
            Timeout (s)
          </label>
          <input
            id="webhook-timeout"
            type="number"
            min={1}
            max={30}
            step={1}
            value={timeoutSeconds}
            onChange={(event) => setTimeoutSeconds(event.target.value)}
            className={inputClass}
          />
        </div>
      </div>

      <div className="space-y-2 border-t border-border px-5 py-4">
        <p className="flex items-center gap-1.5 text-xs font-semibold">
          <KeyRound size={13} className="text-primary" aria-hidden="true" /> Signing secret
        </p>
        <p className="text-pretty text-[11px] leading-relaxed text-muted-foreground">{secretSummary}</p>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <input
            type="password"
            value={signingSecret}
            onChange={(event) => {
              setSigningSecret(event.target.value)
              if (event.target.value) setRemoveSecret(false)
            }}
            placeholder={
              integration.hasStoredSecret ? 'Stored — enter a new secret to replace it' : 'At least 32 characters'
            }
            aria-label="Webhook signing secret"
            autoComplete="new-password"
            className={inputClass}
          />
          {integration.hasStoredSecret && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] font-medium text-muted-foreground">
              <input
                type="checkbox"
                checked={removeSecret}
                disabled={Boolean(signingSecret.trim())}
                onChange={(event) => setRemoveSecret(event.target.checked)}
                className="size-4 accent-primary"
              />
              Remove stored secret
            </label>
          )}
        </div>
        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <LockKeyhole size={12} aria-hidden="true" /> Secrets are encrypted at rest and never returned to the browser.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background px-5 py-3.5">
        <ProviderStatusLine integration={integration} />
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void test()}
            disabled={testing || saving}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            {testing ? <LoaderCircle className="animate-spin" size={14} /> : <ShieldCheck size={14} />}
            Send test event
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || testing}
            className="btn-ink inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-semibold"
          >
            {saving ? <LoaderCircle className="animate-spin" size={14} /> : <CheckCircle2 size={14} />}
            Save webhook
          </button>
        </div>
      </div>
      <div className="pt-4">
        <CardFeedback error={error} notice={notice} />
      </div>
    </section>
  )
}

function Shell({ children, signedIn }: { children: React.ReactNode; signedIn?: boolean }) {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="flex min-h-[62px] flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-2.5 sm:px-7">
        <Link href="/workspace" className="flex items-center gap-2.5 text-foreground">
          <span className="grid size-8 place-items-center rounded-lg bg-foreground text-background">
            <Activity size={18} strokeWidth={2.4} aria-hidden="true" />
          </span>
          <span className="text-lg font-bold tracking-tight">
            resolve<span className="font-normal text-muted-foreground">ops</span>
          </span>
        </Link>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          {signedIn && <WorkspaceNav />}
          {signedIn && <UserButton />}
        </div>
      </header>
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-7 sm:py-10">{children}</div>
    </main>
  )
}

function IntegrationsContent() {
  const { isSignedIn, isLoaded } = useAuth()
  const { data, error, isLoading, mutate } = useSWR<IntegrationsResponse>(
    isLoaded && isSignedIn ? '/api/integrations' : null,
    fetchIntegrations,
    { revalidateOnFocus: false },
  )

  if (!isLoaded) {
    return (
      <Shell>
        <div className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
          <LoaderCircle className="animate-spin" size={16} /> Loading integrations...
        </div>
      </Shell>
    )
  }

  if (!isSignedIn) {
    return (
      <Shell>
        <section className="mx-auto max-w-md rounded-xl border border-border bg-card p-6 text-center">
          <span className="mx-auto mb-3 grid size-10 place-items-center rounded-xl bg-muted text-primary">
            <PlugZap size={19} aria-hidden="true" />
          </span>
          <h1 className="text-xl font-semibold tracking-tight">Sign in to manage integrations</h1>
          <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
            Organization delivery settings are only visible to signed-in workspace owners and admins.
          </p>
          <div className="mt-5">
            <SignInButton mode="modal" forceRedirectUrl="/integrations">
              <button className="btn-ink inline-flex h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold">
                Sign in
              </button>
            </SignInButton>
          </div>
        </section>
      </Shell>
    )
  }

  if (error && !data) {
    const status = (error as Error & { status?: number }).status
    const restricted = status === 403 && error.message.toLowerCase().includes('owners or admins')
    const notInWorkspace = status === 403 && error.message.toLowerCase().includes('not a member')
    return (
      <Shell signedIn>
        <section className="mx-auto max-w-md rounded-xl border border-border bg-card p-6 text-center">
          <span className="mx-auto mb-3 grid size-10 place-items-center rounded-xl bg-muted text-primary">
            {restricted ? (
              <LockKeyhole size={19} aria-hidden="true" />
            ) : (
              <AlertCircle size={19} aria-hidden="true" />
            )}
          </span>
          <h1 className="text-balance text-xl font-semibold tracking-tight">
            {restricted
              ? 'Owner or admin access required'
              : notInWorkspace
                ? 'Create a workspace first'
                : 'Integrations could not be loaded'}
          </h1>
          <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
            {restricted
              ? 'Only workspace owners and admins can view or change delivery integrations. Ask an owner or admin if settings need to change.'
              : notInWorkspace
                ? 'Your account is not a member of a workspace yet. Create one or accept an invite, then return to configure integrations.'
                : error.message}
          </p>
          <Link
            href="/workspace"
            className="mt-5 inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-foreground px-4 text-sm font-semibold text-background"
          >
            Go to your workspace
          </Link>
        </section>
      </Shell>
    )
  }

  if (isLoading || !data) {
    return (
      <Shell signedIn>
        <div className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
          <LoaderCircle className="animate-spin" size={16} /> Loading integrations...
        </div>
      </Shell>
    )
  }

  return (
    <Shell signedIn>
      <IntegrationsPanel data={data} onChanged={() => mutate()} />
    </Shell>
  )
}

export function IntegrationsPanel({
  data,
  onChanged,
}: {
  data: IntegrationsResponse
  onChanged: () => Promise<unknown>
}) {
  const resend = data.integrations.find((item) => item.provider === 'resend')
  const webhook = data.integrations.find((item) => item.provider === 'webhook')
  const modeTitle =
    data.activeExecutor.mode === 'resend'
      ? 'Resend email'
      : data.activeExecutor.mode === 'webhook'
        ? 'Signed webhook'
        : 'Dry run — simulated only'
  const publicPortalHref = `/support/${data.organization.slug}`

  return (
    <>
      <div className="mb-6 space-y-1.5">
        <p className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-primary">
          Workspace / Integrations
        </p>
        <h1 className="text-balance text-2xl font-semibold tracking-tight sm:text-3xl">Delivery &amp; integrations</h1>
        <p className="max-w-2xl text-pretty text-sm leading-relaxed text-muted-foreground">
          Choose how approved resolutions leave <strong className="font-semibold text-foreground">{data.organization.name}</strong>.
          Nothing executes without human approval; this page controls where approved actions are delivered. Only owners
          and admins can change these settings.
        </p>
      </div>

      <section className="mb-5 flex flex-wrap items-start gap-3 rounded-xl border border-border bg-card p-5">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-primary">
          <PlugZap size={19} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Active executor
          </p>
          <h2 className="mt-1 flex flex-wrap items-center gap-2 text-base font-semibold">
            {modeTitle}
            {data.activeExecutor.mode === 'dry_run' && (
              <span className="rounded-full bg-warning/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] text-warning">
                Simulated
              </span>
            )}
          </h2>
          <p className="mt-1 text-pretty text-xs leading-relaxed text-muted-foreground">
            {data.activeExecutor.detail}
          </p>
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Only one provider can be active at a time. Every execution writes a delivery record, updates the decision
            ledger, and appends to the immutable audit log.
          </p>
        </div>
      </section>

      <div className="grid gap-5">
        {resend && <ResendCard integration={resend} env={data.env} onChanged={onChanged} />}
        {webhook && <WebhookCard integration={webhook} env={data.env} onChanged={onChanged} />}
      </div>

      <section className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-5">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <ExternalLink size={15} className="text-primary" aria-hidden="true" /> Public support intake
          </h2>
          <p className="mt-1 max-w-xl text-pretty text-xs leading-relaxed text-muted-foreground">
            Customers can submit requests without signing in. Approved replies for those tickets are delivered through
            the active executor above.
          </p>
        </div>
        <a
          href={publicPortalHref}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs font-medium text-foreground hover:bg-muted"
        >
          {publicPortalHref} <ExternalLink size={12} aria-hidden="true" />
        </a>
      </section>
    </>
  )
}

function IntegrationsSignedOut() {
  return (
    <Shell>
      <section className="mx-auto max-w-md rounded-xl border border-border bg-card p-6 text-center">
        <h1 className="text-xl font-semibold tracking-tight">Integrations require sign-in</h1>
        <p className="mt-2 text-sm text-muted-foreground">Clerk authentication is not configured for this preview.</p>
      </section>
    </Shell>
  )
}

export default function IntegrationsSettings({ publishableKey }: { publishableKey?: string }) {
  if (!publishableKey) return <IntegrationsSignedOut />
  return (
    <ClerkProvider publishableKey={publishableKey}>
      <IntegrationsContent />
    </ClerkProvider>
  )
}
