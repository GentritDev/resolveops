'use client'

import { useState } from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { ClerkProvider, SignInButton, UserButton, useAuth } from '@clerk/nextjs'
import {
  Activity,
  AlertCircle,
  Check,
  Clock3,
  Copy,
  ExternalLink,
  LoaderCircle,
  Mail,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react'
import type { TeamInvitation, TeamResponse } from '@/src/lib/workspace-types'
import WorkspaceNav from '@/src/components/workspace-nav'

async function fetchTeam(url: string): Promise<TeamResponse> {
  const response = await fetch(url, { cache: 'no-store' })
  const data = (await response.json().catch(() => null)) as (TeamResponse & { error?: string }) | null
  if (!response.ok) {
    const error = new Error(data?.error ?? 'Could not load the team.') as Error & { status?: number }
    error.status = response.status
    throw error
  }
  return data as TeamResponse
}

function formatDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
}

function initials(member: { name: string; email: string }) {
  const source = member.name || member.email
  const parts = source.replace(/[._-]+/g, ' ').split(' ').filter(Boolean)
  return (parts[0]?.[0] ?? '?').concat(parts[1]?.[0] ?? '').toUpperCase()
}

function Shell({ children, signedIn }: { children: React.ReactNode; signedIn?: boolean }) {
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
          {signedIn && <WorkspaceNav />}
          {signedIn && <UserButton />}
        </div>
      </header>
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-7 sm:py-10">{children}</div>
    </main>
  )
}

function TeamContent() {
  const { isSignedIn, isLoaded } = useAuth()
  const { data, error, isLoading, mutate } = useSWR<TeamResponse>(
    isLoaded && isSignedIn ? '/api/team' : null,
    fetchTeam,
    { revalidateOnFocus: false },
  )
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<'admin' | 'operator'>('operator')
  const [inviting, setInviting] = useState(false)
  const [inviteError, setInviteError] = useState('')
  const [latestInvite, setLatestInvite] = useState<TeamInvitation | null>(null)
  const [copiedId, setCopiedId] = useState('')
  const [actionError, setActionError] = useState('')

  async function copyInvite(invitation: TeamInvitation) {
    const url = invitation.inviteUrl || `${window.location.origin}/invite/${invitation.token}`
    try {
      await navigator.clipboard?.writeText(url)
      setCopiedId(invitation.id)
      window.setTimeout(() => setCopiedId(''), 2000)
    } catch {
      setActionError('Copy failed. Select the link and copy it manually.')
    }
  }

  async function createInvite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inviting) return
    setInviteError('')
    setLatestInvite(null)
    setInviting(true)
    try {
      const response = await fetch('/api/team/invitations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      })
      const payload = (await response.json().catch(() => null)) as (TeamInvitation & { error?: string }) | null
      if (!response.ok) throw new Error(payload?.error ?? 'Could not create the invitation.')
      setLatestInvite(payload)
      setInviteEmail('')
      await mutate()
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Could not create the invitation.')
    } finally {
      setInviting(false)
    }
  }

  async function revokeInvite(invitation: TeamInvitation) {
    setActionError('')
    try {
      const response = await fetch(`/api/team/invitations/${encodeURIComponent(invitation.id)}`, {
        method: 'DELETE',
      })
      const payload = (await response.json().catch(() => null)) as { error?: string } | null
      if (!response.ok) throw new Error(payload?.error ?? 'Could not revoke the invitation.')
      if (latestInvite?.id === invitation.id) setLatestInvite(null)
      await mutate()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not revoke the invitation.')
    }
  }

  if (!isLoaded) {
    return (
      <Shell>
        <div className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
          <LoaderCircle className="animate-spin" size={16} /> Loading your team...
        </div>
      </Shell>
    )
  }

  if (!isSignedIn) {
    return (
      <Shell>
        <section className="mx-auto max-w-md rounded-xl border border-border bg-card p-6 text-center">
          <span className="mx-auto mb-3 grid size-10 place-items-center rounded-xl bg-muted text-primary">
            <Users size={19} />
          </span>
          <h1 className="text-xl font-semibold tracking-tight">Sign in to manage your team</h1>
          <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
            Team members and invite links are only visible to signed-in members of a workspace.
          </p>
          <div className="mt-5">
            <SignInButton mode="modal">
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
    const notInWorkspace = error.message.toLowerCase().includes('not a member')
    return (
      <Shell signedIn>
        <section className="mx-auto max-w-md rounded-xl border border-border bg-card p-6 text-center">
          <span className="mx-auto mb-3 grid size-10 place-items-center rounded-xl bg-muted text-primary">
            <AlertCircle size={19} />
          </span>
          <h1 className="text-xl font-semibold tracking-tight">
            {notInWorkspace ? 'Create a workspace first' : 'Team could not be loaded'}
          </h1>
          <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
            {notInWorkspace
              ? 'Your account is not a member of a workspace yet. Create one or accept an invite, then come back to manage the team.'
              : error.message}
          </p>
          <Link
            href="/"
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
          <LoaderCircle className="animate-spin" size={16} /> Loading your team...
        </div>
      </Shell>
    )
  }

  const { organization, canManage, members, invitations } = data

  return (
    <Shell signedIn>
      <div className="mb-7 space-y-1.5">
        <p className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-primary">
          Workspace / Team
        </p>
        <h1 className="text-balance text-2xl font-semibold tracking-tight sm:text-3xl">Team &amp; access</h1>
        <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
          Manage who can operate <strong className="font-semibold text-foreground">{organization.name}</strong> and
          invite teammates with single-use links.
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-start">
        <section className="rounded-xl border border-border bg-card">
          <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
            <div>
              <h2 className="text-sm font-semibold">Members</h2>
              <p className="text-xs text-muted-foreground">
                {members.length} {members.length === 1 ? 'person' : 'people'} in this workspace
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-[11px] font-semibold text-muted-foreground">
              <ShieldCheck size={12} className="text-primary" /> Tenant isolated
            </span>
          </div>
          <ul className="divide-y divide-border">
            {members.map((member) => (
              <li key={member.userId} className="flex items-center gap-3 px-5 py-3.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-xs font-bold text-foreground">
                  {initials(member)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 truncate text-sm font-medium">
                    {member.name}
                    {member.isSelf && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        You
                      </span>
                    )}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">{member.email || 'No email on file'}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] text-foreground">
                    {member.role}
                  </span>
                  <span className="text-[11px] text-muted-foreground">Joined {formatDate(member.createdAt)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <div className="space-y-5">
          {canManage ? (
            <section className="rounded-xl border border-border bg-card p-5">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <UserPlus size={15} className="text-primary" /> Invite a teammate
              </h2>
              <p className="mt-1.5 text-pretty text-xs leading-relaxed text-muted-foreground">
                Generates a single-use link that expires in 7 days. Only the person signed in with the invited email can
                accept it.
              </p>
              <form onSubmit={createInvite} className="mt-4 space-y-3">
                <div className="space-y-1.5">
                  <label htmlFor="invite-email" className="text-xs font-semibold">
                    Email address
                  </label>
                  <div className="flex h-10 items-center rounded-lg border border-input bg-background px-3 focus-within:border-primary">
                    <Mail size={15} className="text-muted-foreground" />
                    <input
                      id="invite-email"
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(event) => setInviteEmail(event.target.value)}
                      placeholder="teammate@company.com"
                      autoComplete="off"
                      className="h-full flex-1 bg-transparent pl-2 text-sm outline-none"
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="invite-role" className="text-xs font-semibold">
                    Role
                  </label>
                  <select
                    id="invite-role"
                    value={inviteRole}
                    onChange={(event) => setInviteRole(event.target.value as 'admin' | 'operator')}
                    className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
                  >
                    <option value="operator">Operator — triage, approve, and execute tickets</option>
                    <option value="admin">Admin — operator access plus team management</option>
                  </select>
                </div>
                {inviteError && (
                  <p role="alert" className="form-error">
                    {inviteError}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={inviting}
                  className="btn-ink inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold"
                >
                  {inviting ? <LoaderCircle className="animate-spin" size={16} /> : <UserPlus size={16} />}
                  Generate invite link
                </button>
              </form>

              {latestInvite && latestInvite.inviteUrl && (
                <div className="mt-4 space-y-2 rounded-lg border border-border bg-background p-3">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                    <Check size={13} /> Invite link ready for {latestInvite.email}
                  </p>
                  <div className="flex items-center gap-2">
                    <input
                      readOnly
                      aria-label="Invite link"
                      value={latestInvite.inviteUrl}
                      onFocus={(event) => event.currentTarget.select()}
                      className="h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-2.5 font-mono text-[11px] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void copyInvite(latestInvite)}
                      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-semibold hover:bg-muted"
                    >
                      {copiedId === latestInvite.id ? <Check size={13} /> : <Copy size={13} />}
                      {copiedId === latestInvite.id ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    <Clock3 size={12} className="mt-0.5 shrink-0" /> Expires {formatDate(latestInvite.expiresAt)}. Share
                    it only with {latestInvite.email}.
                  </p>
                </div>
              )}
            </section>
          ) : (
            <section className="rounded-xl border border-border bg-card p-5">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <ShieldCheck size={15} className="text-primary" /> Invite links
              </h2>
              <p className="mt-1.5 text-pretty text-xs leading-relaxed text-muted-foreground">
                Only workspace owners and admins can invite teammates. Ask an owner or admin if someone needs access.
              </p>
            </section>
          )}

          {canManage && (
            <section className="rounded-xl border border-border bg-card p-5">
              <h2 className="text-sm font-semibold">Pending invitations</h2>
              {actionError && (
                <p role="alert" className="form-error mt-3">
                  {actionError}
                </p>
              )}
              {invitations.length === 0 ? (
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  No pending invitations. Generated links appear here until they are accepted, revoked, or expire.
                </p>
              ) : (
                <ul className="mt-3 space-y-2.5">
                  {invitations.map((invitation) => {
                    const expired = invitation.status === 'expired'
                    return (
                      <li
                        key={invitation.id}
                        className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background px-3 py-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium">{invitation.email}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {invitation.role} · {expired ? 'Expired' : `Expires ${formatDate(invitation.expiresAt)}`}
                          </p>
                        </div>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                            expired ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary'
                          }`}
                        >
                          {invitation.status}
                        </span>
                        <button
                          type="button"
                          onClick={() => void copyInvite(invitation)}
                          disabled={expired}
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {copiedId === invitation.id ? <Check size={12} /> : <Copy size={12} />}
                          {copiedId === invitation.id ? 'Copied' : 'Copy link'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void revokeInvite(invitation)}
                          aria-label={`Revoke invitation for ${invitation.email}`}
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] font-semibold text-foreground hover:bg-muted"
                        >
                          <Trash2 size={12} /> Revoke
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          )}

          <section className="rounded-xl border border-border bg-card p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <ExternalLink size={15} className="text-primary" /> Public support portal
            </h2>
            <p className="mt-1.5 text-pretty text-xs leading-relaxed text-muted-foreground">
              Customers can submit requests without signing in. New tickets land in your queue under this workspace.
            </p>
            <a
              href={`/support/${organization.slug}`}
              target="_blank"
              rel="noreferrer"
              className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs font-medium text-foreground hover:bg-muted"
            >
              /support/{organization.slug} <ExternalLink size={12} />
            </a>
          </section>
        </div>
      </div>
    </Shell>
  )
}

function TeamSignedOut() {
  return (
    <Shell>
      <section className="mx-auto max-w-md rounded-xl border border-border bg-card p-6 text-center">
        <h1 className="text-xl font-semibold tracking-tight">Team management requires sign-in</h1>
        <p className="mt-2 text-sm text-muted-foreground">Clerk authentication is not configured for this preview.</p>
      </section>
    </Shell>
  )
}

export default function TeamWorkspace({ publishableKey }: { publishableKey?: string }) {
  if (!publishableKey) return <TeamSignedOut />
  return (
    <ClerkProvider publishableKey={publishableKey}>
      <TeamContent />
    </ClerkProvider>
  )
}
