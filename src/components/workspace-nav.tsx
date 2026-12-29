'use client'

import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { FileText, Inbox, PlugZap, Users } from 'lucide-react'

const links = [
  { key: 'triage', label: 'Triage', href: '/workspace', icon: Inbox },
  { key: 'team', label: 'Team', href: '/team', icon: Users },
  { key: 'integrations', label: 'Integrations', href: '/integrations', icon: PlugZap },
  { key: 'audit', label: 'Audit log', href: '/workspace?view=audit', icon: FileText },
] as const

export default function WorkspaceNav() {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const view = searchParams.get('view')

  function isActive(key: (typeof links)[number]['key']) {
    if (key === 'team') return pathname === '/team'
    if (key === 'integrations') return pathname === '/integrations'
    if (key === 'audit') return pathname === '/workspace' && view === 'audit'
    return pathname === '/workspace' && view !== 'audit' && view !== 'metrics'
  }

  return (
    <nav className="top-nav" aria-label="Workspace">
      {links.map(({ key, label, href, icon: Icon }) => {
        const active = isActive(key)
        return (
          <Link
            key={key}
            href={href}
            className={`top-nav-link ${active ? 'is-active' : ''}`}
            aria-current={active ? 'page' : undefined}
            title={label}
          >
            <Icon size={14} aria-hidden="true" />
            <span>{label}</span>
          </Link>
        )
      })}
    </nav>
  )
}
