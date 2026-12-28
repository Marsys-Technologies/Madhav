'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Fragment, useState, type ReactNode } from 'react'
import {
  Clock, ChartLine, ChartColumn, Gauge, LayoutGrid, LogOut, Map, Moon, PanelLeftOpen, Pin,
  PinOff, Shield, SlidersHorizontal, UserRound, X,
} from 'lucide-react'
import { AccountPreferencesProvider, useAccountPreferences } from '@/components/account/AccountPreferencesProvider'
import { PAGE_NAMES, PageTitle, useTitleLanguage } from '@/components/journey1/Titles'
import { Logo } from '@/components/brand/Logo'
import { Sigil } from '@/components/brand/Sigil'
import { ExitBoundary, SessionMonitor, useSignOut } from '@/components/nav/ExitBoundary'
import { primaryLinks, onDirectoryHome } from '@/components/nav/primary'
import { MobileNavSheet, useMobileNavSheet } from './MobileNavSheet'

const icons = {
  charts: LayoutGrid, btr: Clock, consumption: ChartLine, atlas: Map, generalPanchang: Moon,
  systemCockpit: Gauge, operations: Shield, aiConsole: SlidersHorizontal,
  myObservatory: ChartColumn, account: UserRound,
}

interface RailProps {
  role: string
  mainId: 'main-content' | 'journey-main'
  identity?: string
  children: (opener: ReactNode) => ReactNode
}

export function AppShellRail(props: RailProps) {
  // An isolated shell (preview or embedded) still protects its own content.
  const exit = useSignOut()
  const content = <><SessionMonitor /><Rail {...props} /></>
  return exit ? content : <ExitBoundary>{content}</ExitBoundary>
}

export function ShellPreferences({ uid, children }: { uid: string; children: ReactNode }) {
  const account = useAccountPreferences()
  return account?.ownerId === uid ? children :
    <AccountPreferencesProvider userId={uid}>{children}</AccountPreferencesProvider>
}

function Rail({ role, mainId, identity, children }: RailProps) {
  const exit = useSignOut()
  const path = usePathname()
  const account = useAccountPreferences()
  const pinned = account?.preferences.navPinned ?? false
  const [hover, setHover] = useState(false)
  const [focusWithin, setFocusWithin] = useState(false)
  const { mobile, rail, opener, close } = useMobileNavSheet()
  const open = mobile || pinned || hover || focusWithin
  const language = useTitleLanguage()
  const links = primaryLinks(role, path)
  const pinLabel = pinned ? 'Release navigation pin' : 'Pin navigation open'
  return (
    <>
      <a inert={mobile} href={'#' + mainId}
        className="folio-shell-skip sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded focus:bg-[var(--folio-panel)] focus:p-3 focus:text-[var(--folio-ink)]">
        Skip to main content
      </a>
      <MobileNavSheet mobile={mobile} close={close} pinned={pinned} open={open}>
        <nav ref={rail} id="journey-navigation" className="j1-rail folio-nav-surface folio-nav-rail"
          aria-label="Primary navigation" data-open={open} data-mobile={mobile}
          onMouseEnter={() => { if (!mobile) setHover(true) }}
          onMouseLeave={() => setHover(false)}
          onFocus={() => { if (!mobile) setFocusWithin(true) }}
          onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocusWithin(false) }}
          onKeyDown={e => {
            if (e.key !== 'Escape') return
            setFocusWithin(false)
            setHover(false)
            close()
          }}>
          {mobile ? (
            <button type="button" className="j1-icon j1-mobile-dismiss folio-nav-control"
              aria-label="Close navigation" onClick={() => close()}><X size={20} aria-hidden /></button>
          ) : (
            <button type="button" className="j1-pin folio-nav-control" aria-label={pinLabel}
              title={pinLabel} aria-pressed={pinned} aria-expanded={open}
              onClick={() => {
                if (pinned) { setFocusWithin(false); setHover(false) }
                void account?.update({ navPinned: !pinned })
              }}>
              {pinned ? <PinOff size={20} aria-hidden /> : open ? <Pin size={20} aria-hidden /> : <PanelLeftOpen size={20} aria-hidden />}
              {open && <span>{pinned ? 'Unpin' : 'Pin open'}</span>}
            </button>
          )}
          {mainId === 'main-content' && (
            <Link href="/dashboard" className="j1-rail-brand folio-nav-control" aria-label="MARSYS-JIS — go to Jātakas"
              onClick={e => { onDirectoryHome(e); if (mobile) close(true) }}>
              {mobile ? <Sigil size={28} /> : <Logo size="sm" className="shrink-0" priority />}
              {open && <span className="folio-nav-wordmark">MARSYS-JIS</span>}
            </Link>
          )}
          {links.map(({ name, href, current }) => {
            const Icon = icons[name]
            const [sa, en] = PAGE_NAMES[name]
            const label = language === 'en' ? en + ' · ' + sa : sa + ' · ' + en
            return (
              <Fragment key={name}>
                {name === 'account' && open && identity && (
                  <span className="j1-note folio-nav-identity">
                    {identity} · {role === 'super_admin' ? 'Super Admin' : 'Guest'}
                  </span>
                )}
                <Link href={href} className="folio-nav-control" aria-label={label} title={label}
                  aria-current={current} onClick={event => {
                    if (name === 'charts') onDirectoryHome(event)
                    if (mobile) close(true)
                  }}>
                  <Icon size={22} aria-hidden />
                  {open && <PageTitle name={name} as="span" compact />}
                </Link>
              </Fragment>
            )
          })}
          <button type="button" className="j1-exit folio-nav-control" aria-label="Sign out" title="Sign out" onClick={exit}>
            <LogOut size={20} aria-hidden />{open && <span>Sign out</span>}
          </button>
        </nav>
      </MobileNavSheet>
      <div className="j1-shell-body" inert={mobile}>{children(opener)}</div>
    </>
  )
}
