import type { Metadata } from 'next'
import ResolveOpsDashboard from '@/src/components/resolveops-dashboard'
import { getClerkServerConfig } from '@/src/lib/clerk-config'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Triage workspace — ResolveOps',
  description: 'Review, investigate, and resolve customer requests with human-controlled execution.',
}

type PageProps = {
  searchParams: Promise<{ view?: string }>
}

export default async function WorkspacePage({ searchParams }: PageProps) {
  const { publishableKey } = await getClerkServerConfig()
  const params = await searchParams
  const initialView = params.view === 'audit' ? 'audit' : params.view === 'metrics' ? 'metrics' : 'triage'
  return <ResolveOpsDashboard publishableKey={publishableKey} initialView={initialView} />
}
