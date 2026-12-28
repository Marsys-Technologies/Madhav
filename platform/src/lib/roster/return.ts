import type { FilterState } from './types'

export type SortKey = 'name' | 'buildPct' | 'activity'
export type Sort = { key: SortKey; direction: 'asc' | 'desc' }
export type ViewMode = 'grid' | 'table'
export const DEFAULT_SORT: Sort = { key: 'name', direction: 'asc' }
export const HOME = 'madhav:directory-home'
export const EXIT = 'madhav:session-invalidated'
export const VIEW_KEY = 'marsys.roster.view'

interface DirectoryReturn {
  accountId: string
  chartId: string
  filters: FilterState
  sort: Sort
  view: ViewMode
  expanded: boolean
  scrollTop: number
  scrollLeft: number
}

// One tab, one account, one handoff. Never copy chart records or put a draft
// into history, a URL or storage. Only an ordinary chart activation writes it.
let pending: DirectoryReturn | undefined

export function rememberDirectory(snapshot: DirectoryReturn) {
  if (typeof window !== 'undefined') pending = snapshot
}

export function directoryReturn(accountId?: string) {
  return accountId && pending?.accountId === accountId ? pending : undefined
}

export function forgetDirectory() {
  pending = undefined
}

export function preferredView(): ViewMode {
  try {
    return window.localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'grid'
  } catch {
    return 'grid'
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener(HOME, forgetDirectory)
  window.addEventListener(EXIT, () => {
    forgetDirectory()
    try { window.localStorage.removeItem(VIEW_KEY) } catch { /* optional preference */ }
  })
  window.addEventListener('pagehide', forgetDirectory)
}
