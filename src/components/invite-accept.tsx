'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ClerkProvider, SignInButton, UserButton, useAuth, useUser } from '@clerk/nextjs'
import { Activity, AlertCircle, ArrowRight, CheckCircle2, Clock3, LoaderCircle, Mail, ShieldCheck } from 'lucide-react'

export type InvitationSummaryView = {
  status: 'valid' | 'accepted' | 'expired'
  role: string
  organizationName: string
  emailMasked: string
  expiresAt: string
}

function formatDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
}

function InviteShell({ children, signedIn }: { children: React.ReactNode; signedIn?: boolean }) {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="flex h-[62px] items-center justify-between border-b border-border bg-card px-4 sm:px-7">
        <Link href="/" className="flex items-center gap-2.5 text-foreground">
          <span className="grid size-8 place-items-center rounded-lg bg-foreground text-background">
            <Activity size={18} strokeWidth={2.4} />
          </span>
          <span className="text-lg font-bold tracking-tight">
            resolve<span className="font-normal text-muted-foreground">ops</span>
          </span>
        </Link>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <Link href="/" className="rounded-md px-2 py-1.5 font-medium text-foreground hover:bg-muted">
            Workspace
          </Link>
          {signedIn && <UserButton />}
        </div>
      </header>
      <div className="mx-auto flex max-w-lg flex-col px-4 py-10 sm:py-16">{children}</div>
    </main>
  )
}

function InviteNotice({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-6">
      <span className="mb-4 grid size-10 place-items-center rounded-xl bg-muted text-primary">{icon}</span>
      <h1 className="text-balance text-xl font-semibold tracking-tight">{title}</h1>
      <div className="mt-2 space-y-3 text-pretty text-sm leading-relaxed text-muted-foreground">{children}</div>
    </section>
  )
}

function InviteContent({
  token,
  summary,
  unavailable,
}: {
  token: string
  summary: InvitationSummaryView | null
  unavailable: boolean
}) {
  const { isSignedIn, isLoaded } = useAuth()
  const { user } = useUser()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [joined, setJoined] = useState<string | null>(null)

  async function acceptInvitation() {
    if (submitting) return
    setError('')
    setSubmitting(true)
    try {
      const response = await fetch(`/api/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST' })
      const data = (await response.json().catch(() => null)) as
        | { organization?: { name?: string }; error?: string }
        | null
      if (!response.ok) throw new Error(data?.error ?? 'Could not accept the invitation.')
      setJoined(data?.organization?.name ?? summary?.organizationName ?? 'your workspace')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not accept the invitation.')
    } finally {
      setSubmitting(false)
    }
  }

  if (unavailable) {
    return (
      <InviteShell signedIn={Boolean(isSignedIn)}>
        <InviteNotice icon={<AlertCircle size={19} />} title="Invitation could not be verified">
          <p>We could not check this invitation right now. Refresh the page to try again.</p>
        </InviteNotice>
      </InviteShell>
    )
  }

  if (!summary) {
    return (
      <InviteShell signedIn={Boolean(isSignedIn)}>
        <InviteNotice icon={<AlertCircle size={19} />} title="Invitation not found">
          <p>This invite link is invalid, was revoked, or has already been replaced by a newer link.</p>
          <p>Ask a workspace admin to generate a new invite link for you.</p>
          <Link
            href="/"
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-foreground px-4 text-sm font-semibold text-background"
          >
            Go to ResolveOps
          </Link>
        </InviteNotice>
      </InviteShell>
    )
  }

  if (joined) {
    return (
      <InviteShell signedIn>
        <section className="rounded-xl border border-border bg-card p-6">
          <span className="mb-4 grid size-10 place-items-center rounded-xl bg-muted text-primary">
            <CheckCircle2 size={20} />
          </span>
          <h1 className="text-balance text-xl font-semibold tracking-tight">You are in</h1>
          <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
            Your account has joined <strong className="font-semibold text-foreground">{joined}</strong> as{' '}
            {summary.role}. The ticket queue, audit log, and team workspace are ready.
          </p>
          <Link
            href="/"
            className="mt-5 inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-foreground px-4 text-sm font-semibold text-background transition hover:opacity-90"
          >
            Open workspace <ArrowRight size={15} />
          </Link>
        </section>
      </InviteShell>
    )
  }

  if (summary.status === 'accepted') {
    return (
      <InviteShell signedIn={Boolean(isSignedIn)}>
        <InviteNotice icon={<CheckCircle2 size={19} />} title="Invitation already used">
          <p>This invite link has already been accepted. If that was you, open your workspace to continue.</p>
          <Link
            href="/"
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-foreground px-4 text-sm font-semibold text-background"
          >
            Open workspace
          </Link>
        </InviteNotice>
      </InviteShell>
    )
  }

  if (summary.status === 'expired') {
    return (
      <InviteShell signedIn={Boolean(isSignedIn)}>
        <InviteNotice icon={<Clock3 size={19} />} title="Invitation expired">
          <p>This invite link for {summary.organizationName} expired on {formatDate(summary.expiresAt)}.</p>
          <p>Ask a workspace owner or admin to generate a new invite link, then open the new link to join.</p>
        </InviteNotice>
      </InviteShell>
    )
  }

  return (
    <InviteShell signedIn={Boolean(isSignedIn)}>
      <section className="rounded-xl border border-border bg-card p-6">
        <p className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-primary">Workspace invitation</p>
        <h1 className="mt-2 text-balance text-2xl font-semibold tracking-tight">
          Join {summary.organizationName}
        </h1>
        <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
          You have been invited to operate tickets in this ResolveOps workspace. Accept the invitation to join as{' '}
          <strong className="font-semibold text-foreground">{summary.role}</strong>.
        </p>

        <dl className="mt-5 space-y-2.5 rounded-lg border border-border bg-background p-4 text-sm">
          <div className="flex items-center justify-between gap-4">
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck size={13} /> Role
            </dt>
            <dd className="font-semibold capitalize">{summary.role}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Mail size={13} /> Invited email
            </dt>
            <dd className="font-mono text-xs">{summary.emailMasked}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Clock3 size={13} /> Link expires
            </dt>
            <dd className="text-xs font-medium">{formatDate(summary.expiresAt)}</dd>
          </div>
        </dl>

        {!isLoaded ? (
          <p className="mt-5 flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="animate-spin" size={15} /> Checking your session...
          </p>
        ) : !isSignedIn ? (
          <div className="mt-5 space-y-3">
            <SignInButton mode="modal">
              <button className="btn-ink inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold">
                Sign in to accept
              </button>
            </SignInButton>
            <p className="text-pretty text-xs leading-relaxed text-muted-foreground">
              Sign in or create an account with <span className="font-mono">{summary.emailMasked}</span> to accept this
              invitation. Other email addresses cannot use this link.
            </p>
          </div>
        ) : (
          <div className="mt-5 space-y-3">
            <p className="text-xs text-muted-foreground">
              Signed in as{' '}
              <span className="font-medium text-foreground">
                {user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? 'your account'}
              </span>
            </p>
            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
            <button
              type="button"
              onClick={() => void acceptInvitation()}
              disabled={submitting}
              className="btn-ink inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold"
            >
              {submitting ? <LoaderCircle className="animate-spin" size={16} /> : <ArrowRight size={16} />}
              Accept invitation
            </button>
          </div>
        )}
      </section>
    </InviteShell>
  )
}

export default function InviteAccept({
  publishableKey,
  token,
  summary,
  unavailable,
}: {
  publishableKey?: string
  token: string
  summary: InvitationSummaryView | null
  unavailable: boolean
}) {
  if (!publishableKey) {
    return (
      <InviteShell>
        <InviteNotice icon={<AlertCircle size={19} />} title="Sign-in is not configured">
          <p>This invitation cannot be accepted in the current preview because Clerk authentication is not configured.</p>
        </InviteNotice>
      </InviteShell>
    )
  }
  return (
    <ClerkProvider publishableKey={publishableKey}>
      <InviteContent token={token} summary={summary} unavailable={unavailable} />
    </ClerkProvider>
  )
}
