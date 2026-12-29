export type MemberRole = 'owner' | 'admin' | 'operator'

export type WorkspaceOrganization = { id: string; name: string; slug: string }

export type WorkspaceContext =
  | { authenticated: false }
  | {
      authenticated: true
      user: { id: string; email: string; name: string }
      organization: WorkspaceOrganization | null
      role: MemberRole | null
      canClaimLegacyWorkspace: boolean
    }

export type ActiveWorkspaceContext = {
  authenticated: true
  user: { id: string; email: string; name: string }
  organization: WorkspaceOrganization
  role: MemberRole
  canClaimLegacyWorkspace: boolean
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
  inviteUrl?: string
}

export type TeamResponse = {
  organization: WorkspaceOrganization
  role: MemberRole
  canManage: boolean
  members: TeamMember[]
  invitations: TeamInvitation[]
}
