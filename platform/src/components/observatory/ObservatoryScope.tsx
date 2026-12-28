'use client'

import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { usePathname } from 'next/navigation'
import { PROBE_USER_ID } from '@/lib/metering/attribution'

type Scope = 'mine' | 'portal' | 'user'
type Period = 'today' | '7d' | '30d'
interface ObservatoryContext {
  admin: boolean
  userId: string
  scope: Scope
  setScope: (scope: Scope) => void
  selectedUserId: string
  setSelectedUserId: (id: string) => void
  period: Period
  setPeriod: (period: Period) => void
  from: string
  to: string
  endpoint: string
  scopeParams: URLSearchParams
  users: { id: string; name: string; status?: string }[]
  usersLoading: boolean
  usersError: boolean
}
const Context = createContext<ObservatoryContext | null>(null)

export function ObservatoryScope({ children, admin, userId }: { children: React.ReactNode; admin: boolean; userId: string }) {
  // Only filters and key assignment need the directory. People management
  // owns a separate query with its own refresh and mutation lifecycle.
  const path = usePathname()
  const needsDirectory = admin && (
    path === '/admin/activity' || path === '/admin/analytics' ||
    path === '/admin/mcp/keys' || path?.startsWith('/observatory')
  )
  const [scope, setScope] = useState<Scope>('mine')
  const [selectedUserId, setSelectedUserId] = useState('')
  const [period, setPeriod] = useState<Period>('30d')
  const [users, setUsers] = useState<{ id: string; name: string; status?: string }[]>([])
  const [usersLoading, setUsersLoading] = useState(admin)
  const [usersError, setUsersError] = useState(false)
  const [clock] = useState(() => Date.now())
  useEffect(() => {
    if (!needsDirectory) return
    const controller = new AbortController()
    fetch('/api/admin/users', { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw Error('Users unavailable')
      const data = await response.json() as { users?: { id: string; name: string | null; username: string | null; email: string | null; status?: string }[] }
      if (controller.signal.aborted) return
      setUsersError(false)
      setUsers((data.users ?? []).map(user => ({ id: user.id,
        name: user.id === PROBE_USER_ID ? 'System probe' : user.name || user.username || user.email || 'Member without a name',status:user.status })))
    }).catch(() => {
      if (controller.signal.aborted) return
      setUsers([])
      setUsersError(true)
    }).finally(() => { if (!controller.signal.aborted) setUsersLoading(false) })
    return () => controller.abort()
  }, [needsDirectory, userId])
  const value = useMemo(() => {
    const now = new Date(clock)
    const from = new Date(clock)
    if (period === 'today') from.setUTCHours(0, 0, 0, 0)
    else from.setUTCDate(from.getUTCDate() - (period === '7d' ? 7 : 30))
    const scopeParams = new URLSearchParams()
    if (admin) {
      if (scope === 'mine') scopeParams.set('userId', userId)
      if (scope === 'user') scopeParams.set('userId', selectedUserId || userId)
    }
    return { admin, userId, scope, setScope, selectedUserId, setSelectedUserId, period, setPeriod,
      from: from.toISOString(), to: now.toISOString(), endpoint: admin ? '/api/admin/observatory/metering' : '/api/usage',
      scopeParams, users, usersLoading, usersError }
  }, [admin, userId, scope, selectedUserId, period, clock, users, usersLoading, usersError])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useObservatoryScope() {
  const context = useContext(Context)
  if (!context) throw new Error('Observatory scope is missing')
  return context
}
