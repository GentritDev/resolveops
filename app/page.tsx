import type { Metadata } from 'next'
import { Archivo } from 'next/font/google'
import LandingPage from '@/src/components/landing-page'
import { getClerkServerConfig } from '@/src/lib/clerk-config'

const archivo = Archivo({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-archivo',
  display: 'swap',
})

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'ResolveOps — The machine proposes. The human approves.',
  description:
    'ResolveOps triages customer requests with AI, drafts the resolution, and stops at a human approval gate before any email or webhook is sent. Signed deliveries and an append-only audit trail are built in.',
}

export default async function HomePage() {
  const { publishableKey } = await getClerkServerConfig()
  return (
    <div className={archivo.variable}>
      <LandingPage publishableKey={publishableKey} />
    </div>
  )
}
