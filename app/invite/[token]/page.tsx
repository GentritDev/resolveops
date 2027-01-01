import type { Metadata } from 'next'
import { getClerkServerConfig } from '@/src/lib/clerk-config'
import { ensureDatabase } from '@/src/lib/server/resolveops'
import { getInvitationSummary } from '@/src/lib/server/workspace'
import InviteAccept, { type InvitationSummaryView } from '@/src/components/invite-accept'

export const metadata: Metadata = {
  title: 'Workspace invitation — ResolveOps',
  description: 'Accept your invitation to join a ResolveOps workspace.',
}

export const dynamic = 'force-dynamic'

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const { publishableKey } = await getClerkServerConfig()
  let summary: InvitationSummaryView | null = null
  let unavailable = false
  try {
    const sql = await ensureDatabase()
    const found = await getInvitationSummary(sql, token)
    if (found) {
      summary = {
        status: found.status,
        role: found.role,
        organizationName: found.organizationName,
        emailMasked: found.emailMasked,
        expiresAt: new Date(found.expiresAt).toISOString(),
      }
    }
  } catch {
    unavailable = true
  }
  return <InviteAccept publishableKey={publishableKey} token={token} summary={summary} unavailable={unavailable} />
}
