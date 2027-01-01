'use client'

import { useState } from 'react'
import Link from 'next/link'
import { UserButton } from '@clerk/nextjs'
import { Activity, ArrowRight, Building2, Check, Copy, LoaderCircle, Mail, ShieldCheck, UserPlus } from 'lucide-react'
import {
  RESEND_FALLBACK_FROM_EMAIL,
  RESEND_VERIFIED_DOMAIN,
} from '@/src/lib/resend-preset'

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

export function WorkspaceLoading({ error }: { error?: string }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <span className="grid size-10 place-items-center rounded-xl bg-foreground text-background">
          <Activity size={20} strokeWidth={2.4} />
        </span>
        {error ? (
          <>
            <p className="text-sm font-semibold">Workspace could not be loaded</p>
            <p className="text-pretty text-xs leading-relaxed text-muted-foreground">{error}</p>
          </>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="animate-spin" size={16} /> Loading your workspace...
          </p>
        )}
      </div>
    </main>
  )
}

export default function WorkspaceOnboarding({
  user,
  canClaimLegacyWorkspace,
  onReady,
}: {
  user: { email: string; name: string }
  canClaimLegacyWorkspace: boolean
  onReady: () => unknown
}) {
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [slugEdited, setSlugEdited] = useState(false)
  const [busy, setBusy] = useState<'create' | 'claim' | null>(null)
  const [error, setError] = useState('')
  const [senderCopied, setSenderCopied] = useState(false)
  const effectiveSlug = slugEdited ? slug : slugify(name)

  async function copySandboxSender() {
    try {
      await navigator.clipboard.writeText(RESEND_FALLBACK_FROM_EMAIL)
      setSenderCopied(true)
      window.setTimeout(() => setSenderCopied(false), 1800)
    } catch {
      setSenderCopied(false)
    }
  }

  async function createWorkspace(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError('')
    setBusy('create')
    try {
      const response = await fetch('/api/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, slug: effectiveSlug }),
      })
      const data = (await response.json().catch(() => null)) as { error?: string } | null
      if (!response.ok) throw new Error(data?.error ?? 'Could not create your workspace.')
      await onReady()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create your workspace.')
      setBusy(null)
    }
  }

  async function claimLegacyWorkspace() {
    if (busy) return
    setError('')
    setBusy('claim')
    try {
      const response = await fetch('/api/workspace/claim-default', { method: 'POST' })
      const data = (await response.json().catch(() => null)) as { error?: string } | null
      if (!response.ok) throw new Error(data?.error ?? 'Could not claim the existing workspace.')
      await onReady()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not claim the existing workspace.')
      setBusy(null)
    }
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="flex h-[62px] items-center justify-between border-b border-border bg-card px-4 sm:px-7">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 place-items-center rounded-lg bg-foreground text-background">
            <Activity size={18} strokeWidth={2.4} />
          </span>
          <span className="text-lg font-bold tracking-tight">
            resolve<span className="font-normal text-muted-foreground">ops</span>
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="hidden sm:inline">{user.email || user.name}</span>
          <UserButton />
        </div>
      </header>

      <div className="mx-auto grid max-w-5xl gap-8 px-4 py-10 sm:px-7 md:grid-cols-[minmax(0,1fr)_minmax(0,420px)] md:items-start md:py-16">
        <section className="max-w-md space-y-4">
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-primary">Workspace setup</p>
          <h1 className="text-balance text-3xl font-semibold leading-tight tracking-tight">Create your company workspace</h1>
          <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
            ResolveOps keeps every ticket, approval decision, and audit event scoped to a single organization. You will be
            its owner and can invite admins and operators from the Team page.
          </p>
          <ul className="space-y-2.5 pt-2 text-sm">
            <li className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />
              <span>Tenant-isolated ticket queue, audit log, and approvals.</span>
            </li>
            <li className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />
              <span>
                A public support portal at{' '}
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">/support/{'<slug>'}</code> where customers
                can submit requests.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />
              <span>Secure, expiring invite links for teammates.</span>
            </li>
          </ul>
        </section>

        <section className="rounded-xl border border-border bg-card p-5 sm:p-6">
          <form onSubmit={createWorkspace} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="workspace-name" className="text-xs font-semibold">
                Company name
              </label>
              <input
                id="workspace-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                minLength={2}
                maxLength={80}
                autoComplete="organization"
                placeholder="Northwind Labs"
                className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="workspace-slug" className="text-xs font-semibold">
                Workspace URL
              </label>
              <div className="flex h-10 items-center rounded-lg border border-input bg-background px-3 focus-within:border-primary">
                <span className="text-xs text-muted-foreground">/support/</span>
                <input
                  id="workspace-slug"
                  value={effectiveSlug}
                  onChange={(event) => {
                    setSlugEdited(true)
                    setSlug(slugify(event.target.value))
                  }}
                  required
                  minLength={3}
                  maxLength={40}
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-describedby="workspace-slug-help"
                  placeholder="northwind-labs"
                  className="h-full flex-1 bg-transparent pl-1 font-mono text-sm outline-none"
                />
              </div>
              <p id="workspace-slug-help" className="text-xs leading-relaxed text-muted-foreground">
                Lowercase letters, numbers, and hyphens. This becomes your public support portal address.
              </p>
            </div>

            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy !== null || name.trim().length < 2}
              className="btn-ink inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold"
            >
              {busy === 'create' ? <LoaderCircle className="animate-spin" size={16} /> : <ArrowRight size={16} />}
              Create workspace
            </button>
          </form>

          {canClaimLegacyWorkspace && (
            <div className="mt-6 space-y-3 border-t border-border pt-5">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Building2 size={15} /> Existing workspace found
              </h2>
              <p className="text-pretty text-xs leading-relaxed text-muted-foreground">
                This project already has a Default Workspace containing prior tickets and audit history. Claim it as owner to
                keep working with that data instead of starting fresh.
              </p>
              <button
                type="button"
                onClick={() => void claimLegacyWorkspace()}
                disabled={busy !== null}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-border bg-background px-4 text-sm font-semibold transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'claim' ? <LoaderCircle className="animate-spin" size={16} /> : <UserPlus size={16} />}
                Claim Default Workspace
              </button>
            </div>
          )}

          <div className="mt-5 rounded-lg border border-border bg-background p-4">
            <h2 className="flex items-center gap-2 text-xs font-semibold">
              <Mail size={14} className="text-primary" aria-hidden="true" /> Email delivery quick start
            </h2>
            <p className="mt-1 text-pretty text-[11px] leading-relaxed text-muted-foreground">
              Approved replies are sent from your Resend-verified domain. This is the default sender unless{' '}
              <span className="font-mono text-[10px]">RESEND_FROM_EMAIL</span> overrides it.
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <code className="rounded-md border border-border bg-card px-2 py-1 font-mono text-[11px] text-foreground">
                {RESEND_FALLBACK_FROM_EMAIL}
              </code>
              <button
                type="button"
                onClick={() => void copySandboxSender()}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[11px] font-semibold text-foreground hover:bg-muted"
              >
                {senderCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                {senderCopied ? 'Copied' : 'Copy sender'}
              </button>
            </div>
            <p className="mt-2 text-pretty text-[11px] leading-relaxed text-muted-foreground">
              Delivery requires <span className="font-mono text-[10px]">{RESEND_VERIFIED_DOMAIN}</span>{' '}
              DNS (SPF/DKIM) to be verified. After your workspace is created, apply this sender from the sender field on{' '}
              <Link href="/integrations" className="font-semibold text-primary underline underline-offset-2">
                Integrations
              </Link>
              .
            </p>
          </div>
        </section>
      </div>
    </main>
  )
}
