import type { Metadata } from 'next'
import { getClerkServerConfig } from '@/src/lib/clerk-config'
import TeamWorkspace from '@/src/components/team-workspace'

export const metadata: Metadata = {
  title: 'Team — ResolveOps',
  description: 'Manage workspace members and generate secure invite links for your ResolveOps workspace.',
}

export default async function TeamPage() {
  const { publishableKey } = await getClerkServerConfig()
  return <TeamWorkspace publishableKey={publishableKey} />
}
