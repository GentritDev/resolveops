import type { Metadata } from 'next'
import { cache } from 'react'
import { Activity, AlertCircle } from 'lucide-react'
import { ensureDatabase } from '@/src/lib/server/resolveops'
import { findPublicOrganization } from '@/src/lib/server/intake'
import SupportIntakeForm from '@/src/components/support-intake-form'

type PageProps = { params: Promise<{ slug: string }> }

const loadOrganization = cache(async (slug: string) => {
  try {
    const sql = await ensureDatabase()
    const organization = await findPublicOrganization(sql, slug)
    return { organization, unavailable: false }
  } catch {
    return { organization: null, unavailable: true }
  }
})

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params
  const { organization } = await loadOrganization(slug)
  if (!organization) {
    return {
      title: 'Support portal not found — ResolveOps',
      description: 'This customer support portal is not available.',
      robots: { index: false, follow: false },
    }
  }
  return {
    title: `Customer support — ${organization.name}`,
    description: `Submit a support request to ${organization.name}. You will receive a reference ID to track your request.`,
    robots: { index: false, follow: false },
  }
}

export default async function SupportPortalPage({ params }: PageProps) {
  const { slug } = await params
  const { organization, unavailable } = await loadOrganization(slug)

  if (!organization) {
    return (
      <main className="flex min-h-screen flex-col bg-background text-foreground">
        <header className="flex h-[62px] items-center border-b border-border bg-card px-4 sm:px-7">
          <span className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-lg bg-foreground text-background">
              <Activity size={18} strokeWidth={2.4} />
            </span>
            <span className="text-lg font-bold tracking-tight">
              resolve<span className="font-normal text-muted-foreground">ops</span>
            </span>
          </span>
        </header>
        <div className="flex flex-1 items-center justify-center px-4 py-12">
          <section className="max-w-md rounded-xl border border-border bg-card p-6 text-center">
            <span className="mx-auto mb-4 grid size-10 place-items-center rounded-xl bg-muted text-primary">
              <AlertCircle size={19} />
            </span>
            <h1 className="text-balance text-xl font-semibold tracking-tight">
              {unavailable ? 'Support portal is temporarily unavailable' : 'Support portal not found'}
            </h1>
            <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
              {unavailable
                ? 'We could not reach the support portal right now. Please try again in a moment.'
                : 'This support address does not match an active workspace. Check the link you received from the company, or contact them directly.'}
            </p>
          </section>
        </div>
      </main>
    )
  }

  return <SupportIntakeForm slug={organization.slug} organizationName={organization.name} />
}
