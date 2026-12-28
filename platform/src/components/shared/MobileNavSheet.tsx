'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Menu } from 'lucide-react'

/** One navigation landmark serves as the desktop rail and the phone drawer. */
export function useMobileNavSheet() {
  const [mobile, setMobile] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const rail = useRef<HTMLElement>(null)
  const destination = useRef<'trigger' | 'rail' | 'main'>('trigger')
  function close(navigate = false) {
    destination.current = navigate ? 'main' : 'trigger'
    setMobile(false)
  }

  useEffect(() => {
    if (!window.matchMedia) return
    const desktop = window.matchMedia('(min-width: 768px)')
    const onChange = () => {
      if (desktop.matches && mobile) {
        destination.current = 'rail'
        setMobile(false)
      } else if (!desktop.matches && rail.current?.contains(document.activeElement)) {
        trigger.current?.focus()
      }
    }
    desktop.addEventListener?.('change', onChange)
    return () => desktop.removeEventListener?.('change', onChange)
  }, [mobile])

  useEffect(() => {
    if (!mobile) return
    const panel = rail.current
    panel?.querySelector('button')?.focus()
    function trap(e: KeyboardEvent) {
      if (e.key !== 'Tab') return
      const controls = panel?.querySelectorAll<HTMLElement>('button,a[href]')
      if (!controls?.length) return
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      }
    }
    document.addEventListener('keydown', trap)
    const opener = trigger.current
    return () => {
      document.removeEventListener('keydown', trap)
      const target = destination.current === 'rail'
        ? panel?.querySelector<HTMLElement>('a[aria-current]') ?? panel?.querySelector<HTMLElement>('a[href]')
        : destination.current === 'main' ? document.querySelector<HTMLElement>('#journey-main, #main-content') : opener
      target?.focus()
    }
  }, [mobile])
  const opener = (
    <button type="button" ref={trigger} className="j1-icon j1-mobile-menu folio-nav-control"
      aria-label="Open navigation" aria-expanded={mobile} aria-controls="journey-navigation"
      onClick={() => { destination.current = 'trigger'; setMobile(true) }}>
      <Menu size={20} aria-hidden />
    </button>
  )
  return { mobile, rail, opener, close }
}

export function MobileNavSheet({ mobile, close, children, open, pinned }: {
  open: boolean
  pinned: boolean
  mobile: boolean
  close: () => void
  children: ReactNode
}) {
  return (
    <>
      {mobile && <div aria-hidden="true" className="j1-veil" onClick={() => close()} />}
      <div role={mobile ? 'dialog' : undefined} aria-label={mobile ? 'Navigation' : undefined}
        aria-modal={mobile || undefined} data-open={open} data-pinned={pinned} className="j1-rail-space">
        {children}
      </div>
    </>
  )
}
