import type { Metadata } from 'next'
import { getClerkServerConfig } from '@/src/lib/clerk-config'
import IntegrationsSettings from '@/src/components/integrations-settings'

export const metadata: Metadata = {
  title: 'Integrations — ResolveOps',
  description: 'Configure organization-scoped email and signed webhook delivery for approved ResolveOps actions.',
}

export default async function IntegrationsPage() {
  const { publishableKey } = await getClerkServerConfig()
  return <IntegrationsSettings publishableKey={publishableKey} />
}
