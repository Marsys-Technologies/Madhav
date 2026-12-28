'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Logo } from '@/components/brand/Logo'
import { RefreshButton } from './RefreshButton'

const NAV_LINKS = [
  { href: '/ai-console', label: 'AI Console', feature: 'aiConsole' as const },
  { href: '/admin/activity?scope=mine', label: 'Observatory' },
]

export function BuildHeader({ showAiConsole = false }: { showAiConsole?: boolean }) {
  const pathname = usePathname()
  const navLinks = NAV_LINKS.filter(link => link.feature !== 'aiConsole' || showAiConsole)

  return (
    <header className="border-b border-[#382b18] bg-[#0a0806] text-[#e8dfc9]">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-2">
        <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-4">
          <Link href="/admin" aria-current={pathname === '/admin' ? 'page' : undefined} className="flex min-h-11 items-center gap-2 shrink-0">
            <Logo size="sm" />
            <span className="text-base font-medium tracking-[0.14em] text-[#d2a23c]" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif', fontVariant: 'small-caps' }}>Operations</span>
          </Link>
          <nav aria-label="Cockpit sections" className="order-last flex w-full flex-wrap items-center gap-1 sm:order-none sm:w-auto">
            {navLinks.map(({ href, label }) => {
              const isActive = pathname.startsWith(href.split('?')[0])
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={isActive ? 'page' : undefined}
                  className={`inline-flex min-h-11 items-center rounded px-2.5 py-1 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-[#a87c2a] text-[#0a0806]'
                      : 'text-[#b8aa8d] hover:bg-[#211a10] hover:text-[#ecc56a]'
                  }`}
                >
                  {label}
                </Link>
              )
            })}
          </nav>
        </div>
        <div className="flex items-center gap-2">
          <RefreshButton />
        </div>
      </div>
    </header>
  )
}
