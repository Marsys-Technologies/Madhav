import type { PageName } from '@/components/journey1/Titles'
import { visibleInformationNavItems, visibleNavItems, type NavVisibility } from './role-gates'

export type Destination = Extract<PageName, 'charts' | 'btr' | 'consumption' | 'atlas' | 'generalPanchang' |
  'systemCockpit' | 'operations' | 'aiConsole' | 'myObservatory' | 'account'>

export interface PrimaryLink {
  name: Destination
  href: string
  current?: 'page' | 'location'
}

const order: [string, Destination][] = [
  ['roster', 'charts'], ['btr', 'btr'], ['usage', 'consumption'], ['atlas', 'atlas'],
  ['panchang', 'generalPanchang'], ['admin', 'operations'],
  ['ai-console', 'aiConsole'], ['account', 'account'],
]

const branches: Partial<Record<Destination, string[]>> = {
  charts: ['/clients'],
  atlas: ['/cockpit/atlas'],
  consumption: ['/usage', '/account/ai-cockpit/consumption', '/observatory'],
  operations: ['/admin', '/audit', '/performance', '/observatory', '/cockpit', '/ai-console'],
  account: ['/ai-console'],
  aiConsole: ['/account/ai-cockpit/console'],
  myObservatory: ['/account/ai-cockpit/observatory'],
}

export function primaryLinks(role: string, path: string, flags: NavVisibility = {
  aiConsoleByok: process.env.NEXT_PUBLIC_MARSYS_FLAG_AI_CONSOLE_BYOK === 'true',
  aiMetering: process.env.NEXT_PUBLIC_MARSYS_FLAG_AI_METERING_ENABLED === 'true',
}): PrimaryLink[] {
  const permitted = new Map([...visibleNavItems(role, flags), ...visibleInformationNavItems(role)]
    .map(({ key, href }) => [key, href]))
  permitted.set('account', '/account')
  const links: PrimaryLink[] = []
  let best = 0
  let active: PrimaryLink | undefined
  // Resolve against visible links only. Exact destinations win over aliases,
  // and deeper matches (personal consumption) win over a parent (/account).
  for (const [key, name] of order) {
    const href = permitted.get(key)
    if (!href) continue
    const link = { name, href }
    links.push(link)
    for (const route of [href, ...(branches[name] ?? [])]) {
      if (name === 'consumption' && route === '/observatory' && role === 'super_admin') continue
      if (path !== route && !path.startsWith(route + '/')) continue
      const rank = route.length * 2 + Number(route === href)
      if (rank > best) { active = link; best = rank }
    }
  }
  if (path === '/') active = links.find(link => link.name === 'charts')
  if (active) active.current = path === active.href ? 'page' : 'location'
  return links
}

export function onDirectoryHome(event: React.MouseEvent) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.defaultPrevented) return
  window.dispatchEvent(new Event('madhav:directory-home'))
}
