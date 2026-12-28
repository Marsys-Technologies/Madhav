import { describe, expect, it } from 'vitest'
import { primaryLinks } from '../primary'
import { isNavItemActive, visibleNavItems } from '../role-gates'

describe('AI Console shared navigation descriptor', () => {
  it('is hidden by default and while the public flag is off', () => {
    expect(visibleNavItems('super_admin').some(item => item.key === 'ai-console')).toBe(false)
    expect(visibleNavItems('guest', { aiConsoleByok: false }).some(item => item.key === 'ai-console')).toBe(false)
  })

  it('produces the exact super-admin and guest order when enabled', () => {
    expect(visibleNavItems('super_admin', { aiConsoleByok: true }).map(item => item.label)).toEqual([
      'Jātakas', 'Birth Time Rectification', 'Panchang', 'Operations',
    ])
    expect(visibleNavItems('guest', { aiConsoleByok: true }).map(item => item.label)).toEqual([
      'Jātakas', 'Birth Time Rectification', 'Panchang', 'AI Console',
    ])
  })

  it('keeps Cockpit selected for its AI Console and Observatory instruments', () => {
    expect(isNavItemActive('cockpit', '/cockpit', '/cockpit')).toBe(true)
    expect(isNavItemActive('cockpit', '/cockpit', '/ai-console')).toBe(true)
    expect(isNavItemActive('cockpit', '/cockpit', '/observatory/budgets')).toBe(true)
    expect(isNavItemActive('cockpit', '/cockpit', '/audit')).toBe(false)
  })

  it('gives guests one personal usage destination and no duplicate My Usage item', () => {
    const items = visibleNavItems('guest', { aiMetering: true })
    expect(items.filter(item => item.key === 'usage').map(item => item.label)).toEqual(['Usage & costs'])
    expect(items.some(item => item.href === '/usage')).toBe(false)
    expect(visibleNavItems('super_admin', { aiMetering: true }).some(item => item.href === '/usage')).toBe(false)
  })

  it.each(['guest', 'super_admin'])('maintains the permitted roles and features for %s', role => {
    for (const aiConsoleByok of [false, true]) for (const aiMetering of [false, true]) {
      const flags = { aiConsoleByok, aiMetering }
      const actual = primaryLinks(role, '/dashboard', flags).map(item => item.href)
      expect(actual).toEqual([
        '/dashboard', '/btr', ...(aiMetering ? ['/account/ai-cockpit/observatory'] : []),
        ...(role === 'super_admin' ? ['/information/atlas'] : []),
        '/panchang',
        ...(role === 'super_admin' ? ['/admin'] : []),
        ...(role === 'guest' && aiConsoleByok ? ['/ai-console'] : []),
        '/account',
      ])
    }
  })
})

describe('primary location selection', () => {
  it.each([
    ['/', 'charts'], ['/dashboard', 'charts'], ['/btr', 'btr'], ['/clients/new', 'charts'],
    ['/clients/chart/timeline', 'charts'], ['/clients/chart/panchang', 'charts'],
    ['/clients/chart/edit', 'charts'], ['/information/atlas', 'atlas'], ['/cockpit/atlas', 'atlas'],
    ['/panchang', 'generalPanchang'], ['/cockpit/command-center', 'operations'],
    ['/admin/analytics', 'operations'], ['/admin/users/test', 'operations'],
    ['/observatory', 'operations'], ['/audit', 'operations'], ['/performance', 'operations'],
    ['/usage', 'consumption'], ['/account/ai-cockpit/consumption', 'consumption'],
    ['/account/ai-cockpit', 'account'], ['/account/ai-cockpit/console', 'account'],
  ])('maps %s to just %s for operators', (route, expected) => {
    const links = primaryLinks('super_admin', route, { aiMetering: true, aiConsoleByok: true })
    expect(links.filter(link => link.current).map(link => link.name)).toEqual([expected])
  })
  it.each([
    ['/ai-console', 'aiConsole'], ['/account/ai-cockpit/console', 'aiConsole'],
    ['/observatory', 'consumption'], ['/account/ai-cockpit/observatory', 'consumption'],
  ])('keeps a guest at %s on %s after redirect', (route, expected) => {
    const links = primaryLinks('guest', route, { aiMetering: true, aiConsoleByok: true })
    expect(links.filter(link => link.current).map(link => link.name)).toEqual([expected])
  })
  it('does not select a prefix lookalike or expose hidden features', () => {
    expect(primaryLinks('guest', '/accounting', {}).some(link => link.current)).toBe(false)
    expect(primaryLinks('guest', '/account/ai-cockpit/consumption', {}).find(link => link.current)?.name).toBe('account')
  })
})
