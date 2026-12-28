// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ObservatoryScope, useObservatoryScope } from '../ObservatoryScope'

const route = vi.hoisted(() => ({ path: '/admin' }))
vi.mock('next/navigation', () => ({ usePathname: () => route.path }))

function Directory() {
  const { users } = useObservatoryScope()
  return <p>{users.map(user => user.name).join(', ')}</p>
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each(['/admin/activity', '/admin/analytics', '/admin/mcp/keys'])(
  'only reads the directory when a user selector needs it on %s', async path => {
    const fetcher = vi.fn(async () => Response.json({ users: [{ id: 'fixture', name: 'Example' }] }))
    vi.stubGlobal('fetch', fetcher)
    const view = (admin: boolean) => <ObservatoryScope admin={admin} userId="sample"><Directory /></ObservatoryScope>
    route.path = '/admin'
    const { rerender } = render(view(true))
    expect(fetcher).not.toHaveBeenCalled()
    route.path = path
    rerender(view(false))
    expect(fetcher).not.toHaveBeenCalled()
    rerender(view(true))
    await screen.findByText('Example')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith('/api/admin/users', expect.objectContaining({ cache: 'no-store' }))
  },
)
