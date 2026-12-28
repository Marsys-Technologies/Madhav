'use client'

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  broadcastSessionChange, exitSession, observeSessionChange, SESSION_INVALIDATED, type ExitProgress,
} from './session'

type ExitState = 'pending' | ExitProgress

function invalidate() {
  window.dispatchEvent(new Event(SESSION_INVALIDATED))
}

const ExitContext = createContext<(() => void) | undefined>(undefined)
export const useSignOut = () => useContext(ExitContext)

// Only mounted by a signed-in shell. Public and sign-in routes neither
// subscribe to auth events nor refresh in response to another tab's login.
export function SessionMonitor() {
  useEffect(() => {
    function refresh() {
      invalidate()
      document.documentElement.style.visibility = 'hidden'
      window.location.reload()
    }
    // A frozen document may survive a full navigation. Keep it masked until
    // fresh server authorization on a bfcache restore.
    function hide(e: PageTransitionEvent) {
      if (e.persisted) document.documentElement.style.visibility = 'hidden'
    }
    function show(e: PageTransitionEvent) {
      if (e.persisted) refresh()
    }
    const stop = observeSessionChange(refresh)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    return () => {
      stop()
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
    }
  }, [])
  return null
}

// Keep the shield above the route tree so an in-app Back or Forward during
// pending/uncertain sign-out cannot remount a cached private page.
export function ExitBoundary({ children, clearCache }: { children: ReactNode; clearCache?: () => void }) {
  const [state, setState] = useState<ExitState>()
  const locked = useRef(false)
  const status = useRef<HTMLHeadingElement>(null)
  useEffect(() => { status.current?.focus() }, [state])

  async function exit() {
    if (locked.current) return
    locked.current = true
    invalidate()
    setState('pending')
    clearCache?.()
    const progress = await exitSession(typeof state === 'object' ? state : undefined)
    if (progress.server === 'cleared' && progress.browser === 'cleared') {
      broadcastSessionChange()
      window.location.replace('/login')
      return
    }
    if (progress.server === 'cleared') broadcastSessionChange()
    locked.current = false
    setState(progress)
  }

  if (!state) return <ExitContext.Provider value={exit}>{children}</ExitContext.Provider>
  const failed = typeof state === 'object'
  return (
    <main className="j1 j1-session-shield">
      <SessionMonitor />
      <section className="j1-panel" role={failed ? 'alert' : 'status'}>
        <h1 ref={status} tabIndex={-1}>
          {state === 'pending' ? 'Signing out…' :
            state.server === 'rejected' ? 'Sign-out was declined' :
              state.server === 'active' ? 'Your session is still active' : 'Sign-out is unconfirmed'}
        </h1>
        {failed && <>
          <p>{state.server === 'cleared'
            ? 'The server session ended, but this browser may still be signed in.'
            : state.server === 'active' ? 'Retry sign out before leaving this device.'
              : 'Your session may still be active. Retry before leaving this device.'}</p>
          <button type="button" className="j1-btn" onClick={exit}>Retry sign out</button>
        </>}
      </section>
    </main>
  )
}
