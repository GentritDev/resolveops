import { randomBytes } from 'node:crypto'
import { auth, currentUser } from '@clerk/nextjs/server'
import { getSecretKeyCandidates } from '@/src/lib/clerk-config'
import type { SqlClient } from './db'
import { boundedString, HttpError, isEmail } from './http'

export type MemberRole = 'owner' | 'admin' | 'operator'
export const ADMIN_ROLES: MemberRole[] = ['owner', 'admin']

export type WorkspaceOrganization = { id: string; name: string; slug: string }

export type SessionUser = { id: string; email: string; name: string; legacyRole: string | null }

export type Membership = {
  user: { id: string; email: string; name: string }
  organization: WorkspaceOrganization
  role: MemberRole
}

export type WorkspaceContext =
  | { authenticated: false }
  | {
      authenticated: true
      user: { id: string; email: string; name: string }
      organization: WorkspaceOrganization | null
      role: MemberRole | null
      canClaimLegacyWorkspace: boolean
    }

const RESERVED_SLUGS = new Set([
  'default',
  'support',
  'api',
  'team',
  'invite',
  'admin',
  'login',
  'signup',
  'onboarding',
  'workspace',
  'settings',
  'health',
  'demo',
])

export function isAuthConfigured() {
  return getSecretKeyCandidates().length > 0
}

export async function getSessionUser(): Promise<SessionUser | null> {
  if (!isAuthConfigured()) throw new HttpError('Operator authentication is not configured.', 503)
  const session = await auth()
  if (!session.userId) return null
  const user = await currentUser()
  const email = user?.primaryEmailAddress?.emailAddress ?? ''
  const fullName =
    user?.fullName || [user?.firstName, user?.lastName].filter(Boolean).join(' ') || email || 'Member'
  const legacyRole = typeof user?.publicMetadata?.role === 'string' ? user.publicMetadata.role : null
  return { id: session.userId, email, name: fullName, legacyRole }
}

type MembershipRow = {
  role: MemberRole
  email: string
  full_name: string
  organization_id: string
  name: string
  slug: string
}

async function findMembershipRow(sql: SqlClient, userId: string) {
  const rows = await sql.query<MembershipRow>(
    `SELECT m.role, m.email, m.full_name, o.id AS organization_id, o.name, o.slug
     FROM public.organization_members m
     JOIN public.organizations o ON o.id = m.organization_id
     WHERE m.user_id = $1 LIMIT 1`,
    [userId],
  )
  return rows[0] ?? null
}

export async function requireMembership(sql: SqlClient, requiredRoles?: MemberRole[]): Promise<Membership> {
  const user = await getSessionUser()
  if (!user) throw new HttpError('Sign in to access this workspace.', 401)
  const row = await findMembershipRow(sql, user.id)
  if (!row) {
    throw new HttpError('Your account is not a member of a workspace yet. Create or join a workspace to continue.', 403)
  }
  if (requiredRoles && !requiredRoles.includes(row.role)) {
    const adminOnly = requiredRoles.every((role) => role === 'owner' || role === 'admin')
    throw new HttpError(adminOnly ? 'Only workspace owners or admins can manage the team.' : 'You do not have permission to perform this action.', 403)
  }
  return {
    user: {
      id: user.id,
      email: row.email || user.email,
      name: row.full_name || user.name,
    },
    organization: { id: row.organization_id, name: row.name, slug: row.slug },
    role: row.role,
  }
}

function legacyOwnerAllowlist() {
  return (process.env.DEFAULT_WORKSPACE_OWNER_EMAILS || process.env.DEFAULT_WORKSPACE_OWNER_EMAIL || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
}

async function canClaimLegacyWorkspace(sql: SqlClient, user: SessionUser) {
  const orgRows = await sql.query<{ id: string }>(
    `SELECT id FROM public.organizations WHERE slug = 'default' LIMIT 1`,
  )
  if (!orgRows[0]) return false
  const memberRows = await sql.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM public.organization_members WHERE organization_id = $1',
    [orgRows[0].id],
  )
  if (Number(memberRows[0]?.count ?? 0) > 0) return false
  const legacyOperator = user.legacyRole === 'admin' || user.legacyRole === 'operator'
  return legacyOperator || legacyOwnerAllowlist().includes(user.email.toLowerCase())
}

export async function getWorkspaceContext(sql: SqlClient): Promise<WorkspaceContext> {
  if (!isAuthConfigured()) return { authenticated: false }
  const user = await getSessionUser()
  if (!user) return { authenticated: false }
  const row = await findMembershipRow(sql, user.id)
  if (row) {
    return {
      authenticated: true,
      user: { id: user.id, email: row.email || user.email, name: row.full_name || user.name },
      organization: { id: row.organization_id, name: row.name, slug: row.slug },
      role: row.role,
      canClaimLegacyWorkspace: false,
    }
  }
  return {
    authenticated: true,
    user: { id: user.id, email: user.email, name: user.name },
    organization: null,
    role: null,
    canClaimLegacyWorkspace: await canClaimLegacyWorkspace(sql, user),
  }
}

export function normalizeSlug(input: string) {
  const slug = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug)) {
    throw new HttpError('Workspace URL must be 3–40 characters using lowercase letters, numbers, and hyphens.', 400)
  }
  if (RESERVED_SLUGS.has(slug)) throw new HttpError('That workspace URL is reserved. Choose another slug.', 400)
  return slug
}

export async function createOrganization(sql: SqlClient, body: Record<string, unknown>) {
  const user = await getSessionUser()
  if (!user) throw new HttpError('Sign in to create a workspace.', 401)
  const name = boundedString(body.name, 'Workspace name', 80)
  if (name.length < 2) throw new HttpError('Workspace name must be at least 2 characters.', 400)
  const slug = normalizeSlug(typeof body.slug === 'string' && body.slug.trim() ? body.slug : name)

  if (await findMembershipRow(sql, user.id)) {
    throw new HttpError('Your account already belongs to a workspace.', 409)
  }
  const rows = await sql.query<{ id: string; name: string; slug: string; role: MemberRole }>(
    `WITH new_org AS (
       INSERT INTO public.organizations (name, slug) VALUES ($1, $2)
       ON CONFLICT (slug) DO NOTHING
       RETURNING id, name, slug
     ), member AS (
       INSERT INTO public.organization_members (organization_id, user_id, role, email, full_name)
       SELECT id, $3, 'owner', $4, $5 FROM new_org
       ON CONFLICT (user_id) DO NOTHING
       RETURNING organization_id, role
     )
     SELECT n.id, n.name, n.slug, m.role
     FROM new_org n JOIN member m ON m.organization_id = n.id`,
    [name, slug, user.id, user.email, user.name],
  )
  if (!rows[0]) {
    const slugTaken = await sql.query(`SELECT 1 FROM public.organizations WHERE slug = $1 LIMIT 1`, [slug])
    if (slugTaken.length > 0) throw new HttpError('That workspace URL is already taken. Choose a different slug.', 409)
    throw new HttpError('Your account already belongs to a workspace.', 409)
  }
  return {
    organization: { id: rows[0].id, name: rows[0].name, slug: rows[0].slug },
    role: rows[0].role,
  }
}

export async function claimLegacyWorkspace(sql: SqlClient) {
  const user = await getSessionUser()
  if (!user) throw new HttpError('Sign in to claim this workspace.', 401)
  if (await findMembershipRow(sql, user.id)) {
    throw new HttpError('Your account already belongs to a workspace.', 409)
  }
  if (!(await canClaimLegacyWorkspace(sql, user))) {
    throw new HttpError('Only an existing ResolveOps operator or an allowlisted owner email can claim the legacy workspace.', 403)
  }
  const rows = await sql.query<{ id: string; name: string; slug: string; role: MemberRole }>(
    `WITH target AS (
       SELECT id FROM public.organizations WHERE slug = 'default' FOR UPDATE
     ), claimed AS (
       INSERT INTO public.organization_members (organization_id, user_id, role, email, full_name)
       SELECT target.id, $1, 'owner', $2, $3 FROM target
       WHERE NOT EXISTS (SELECT 1 FROM public.organization_members m WHERE m.organization_id = target.id)
       ON CONFLICT (user_id) DO NOTHING
       RETURNING organization_id, role
     )
     SELECT o.id, o.name, o.slug, c.role
     FROM claimed c JOIN public.organizations o ON o.id = c.organization_id`,
    [user.id, user.email, user.name],
  )
  if (!rows[0]) throw new HttpError('The legacy workspace has already been claimed.', 409)
  return {
    organization: { id: rows[0].id, name: rows[0].name, slug: rows[0].slug },
    role: rows[0].role,
  }
}

export type TeamMember = {
  userId: string
  email: string
  name: string
  role: MemberRole
  createdAt: string
  isSelf: boolean
}

export type TeamInvitation = {
  id: string
  email: string
  role: MemberRole
  token: string
  expiresAt: string
  createdAt: string
  status: 'pending' | 'expired'
}

export async function getTeam(sql: SqlClient, membership: Membership) {
  const canManage = membership.role === 'owner' || membership.role === 'admin'
  const memberRows = await sql.query<{ user_id: string; role: MemberRole; email: string; full_name: string; created_at: string }>(
    `SELECT user_id, role, email, full_name, created_at
     FROM public.organization_members WHERE organization_id = $1
     ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, created_at ASC`,
    [membership.organization.id],
  )
  const invitationRows = canManage
    ? await sql.query<{ id: string; email: string; role: MemberRole; token: string; expires_at: string; created_at: string }>(
        `SELECT id, email, role, token, expires_at, created_at
         FROM public.organization_invitations
         WHERE organization_id = $1 AND accepted_at IS NULL
         ORDER BY created_at DESC LIMIT 50`,
        [membership.organization.id],
      )
    : []
  const now = Date.now()
  return {
    organization: membership.organization,
    role: membership.role,
    canManage,
    members: memberRows.map((row) => ({
      userId: row.user_id,
      email: row.email,
      name: row.full_name || row.email || 'Member',
      role: row.role,
      createdAt: row.created_at,
      isSelf: row.user_id === membership.user.id,
    })) satisfies TeamMember[],
    invitations: invitationRows.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      token: row.token,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      status: new Date(row.expires_at).getTime() <= now ? 'expired' : 'pending',
    })) satisfies TeamInvitation[],
  }
}

export async function createInvitation(sql: SqlClient, membership: Membership, body: Record<string, unknown>) {
  const email = boundedString(body.email, 'Email', 254).toLowerCase()
  if (!isEmail(email)) throw new HttpError('Enter a valid email address.', 400)
  const role = body.role === undefined ? 'operator' : String(body.role)
  if (role !== 'admin' && role !== 'operator') {
    throw new HttpError('Invitation role must be admin or operator.', 400)
  }
  const existing = await sql.query(
    `SELECT 1 FROM public.organization_members WHERE organization_id = $1 AND lower(email) = lower($2) LIMIT 1`,
    [membership.organization.id, email],
  )
  if (existing.length > 0) throw new HttpError('That person is already a member of this workspace.', 409)

  const token = randomBytes(32).toString('base64url')
  await sql.query(
    `UPDATE public.organization_invitations SET expires_at = now()
     WHERE organization_id = $1 AND lower(email) = lower($2) AND accepted_at IS NULL AND expires_at > now()`,
    [membership.organization.id, email],
  )
  const rows = await sql.query<{ id: string; email: string; role: MemberRole; token: string; expires_at: string; created_at: string }>(
    `INSERT INTO public.organization_invitations (organization_id, email, role, token, expires_at, created_by)
     VALUES ($1, $2, $3, $4, now() + interval '7 days', $5)
     RETURNING id, email, role, token, expires_at, created_at`,
    [membership.organization.id, email, role, token, membership.user.id],
  )
  const row = rows[0]
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    token: row.token,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    status: 'pending' as const,
  } satisfies TeamInvitation
}

export async function revokeInvitation(sql: SqlClient, membership: Membership, invitationId: string) {
  const rows = await sql.query<{ id: string }>(
    `DELETE FROM public.organization_invitations
     WHERE id = $1::uuid AND organization_id = $2::uuid AND accepted_at IS NULL
     RETURNING id`,
    [invitationId, membership.organization.id],
  )
  if (!rows[0]) throw new HttpError('Invitation not found or already accepted.', 404)
  return { revoked: true, id: rows[0].id }
}

function isInvitationToken(token: string) {
  return /^[A-Za-z0-9_-]{32,128}$/.test(token)
}

function maskEmail(email: string) {
  const [local, domain] = email.split('@')
  if (!local || !domain) return '***'
  return `${local.slice(0, 1)}***@${domain}`
}

type InvitationRow = {
  id: string
  email: string
  role: MemberRole
  expires_at: string
  accepted_at: string | null
  organization_name: string
  organization_slug: string
}

async function findInvitationByToken(sql: SqlClient, token: string) {
  if (!isInvitationToken(token)) return null
  const rows = await sql.query<InvitationRow>(
    `SELECT i.id, i.email, i.role, i.expires_at, i.accepted_at, o.name AS organization_name, o.slug AS organization_slug
     FROM public.organization_invitations i
     JOIN public.organizations o ON o.id = i.organization_id
     WHERE i.token = $1 LIMIT 1`,
    [token],
  )
  return rows[0] ?? null
}

export async function getInvitationSummary(sql: SqlClient, token: string) {
  const row = await findInvitationByToken(sql, token)
  if (!row) return null
  const status = row.accepted_at
    ? ('accepted' as const)
    : new Date(row.expires_at).getTime() <= Date.now()
      ? ('expired' as const)
      : ('valid' as const)
  return {
    status,
    role: row.role,
    organizationName: row.organization_name,
    organizationSlug: row.organization_slug,
    emailMasked: maskEmail(row.email),
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
  }
}

export async function acceptInvitation(sql: SqlClient, token: string) {
  const user = await getSessionUser()
  if (!user) throw new HttpError('Sign in to accept this invitation.', 401)
  if (!user.email) throw new HttpError('Your Clerk account needs a primary email address to accept this invitation.', 403)
  const invite = await findInvitationByToken(sql, token)
  if (!invite) throw new HttpError('Invitation not found.', 404)
  if (invite.accepted_at) throw new HttpError('This invitation has already been used.', 409)
  if (new Date(invite.expires_at).getTime() <= Date.now()) {
    throw new HttpError('This invitation has expired. Ask a workspace admin for a new invite link.', 410)
  }
  if (invite.email.toLowerCase() !== user.email.toLowerCase()) {
    throw new HttpError(`This invitation was sent to ${maskEmail(invite.email)}. Sign in with that email address to accept it.`, 403)
  }
  if (await findMembershipRow(sql, user.id)) {
    throw new HttpError('Your account already belongs to a workspace.', 409)
  }
  const rows = await sql.query<{ id: string; name: string; slug: string; role: MemberRole }>(
    `WITH updated AS (
       UPDATE public.organization_invitations SET accepted_at = now()
       WHERE token = $1 AND accepted_at IS NULL AND expires_at > now() AND lower(email) = lower($2)
         AND NOT EXISTS (SELECT 1 FROM public.organization_members m WHERE m.user_id = $3)
       RETURNING organization_id, role
     ), member AS (
       INSERT INTO public.organization_members (organization_id, user_id, role, email, full_name)
       SELECT organization_id, $3, role, $2, $4 FROM updated
       ON CONFLICT (user_id) DO NOTHING
       RETURNING organization_id, role
     )
     SELECT o.id, o.name, o.slug, m.role
     FROM member m JOIN public.organizations o ON o.id = m.organization_id`,
    [token, user.email, user.id, user.name],
  )
  if (!rows[0]) throw new HttpError('This invitation could not be accepted. It may have been used or revoked.', 409)
  return {
    organization: { id: rows[0].id, name: rows[0].name, slug: rows[0].slug },
    role: rows[0].role,
  }
}
