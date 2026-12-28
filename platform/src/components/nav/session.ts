// Never transmit a user ID, chart, token or destination between tabs.
export const SESSION_INVALIDATED = 'madhav:session-invalidated'
const SIGNAL = 'madhav:session-change'
// Reuse this window's receiver when publishing. A different channel instance
// in the same tab would receive our own exit and race the login redirect.
let receiver: BroadcastChannel | undefined
let observers = 0

export function broadcastSessionChange() {
  try {
    const channel = receiver ?? new BroadcastChannel(SIGNAL)
    channel.postMessage('changed')
    if (channel !== receiver) channel.close()
  } catch {
    // Storage is a fallback for contexts where channels are unavailable.
    try { localStorage.setItem(SIGNAL, String(Date.now())) } catch { /* restricted storage */ }
  }
}

export function observeSessionChange(onChange: () => void) {
  const onStorage = (e: StorageEvent) => { if (e.key === SIGNAL) onChange() }
  window.addEventListener('storage', onStorage)
  observers++
  try {
    receiver ??= new BroadcastChannel(SIGNAL)
    receiver.addEventListener('message', onChange)
  } catch { /* storage fallback */ }
  return () => {
    receiver?.removeEventListener('message', onChange)
    if (--observers === 0) {
      receiver?.close()
      receiver = undefined
    }
    window.removeEventListener('storage', onStorage)
  }
}

export interface ExitProgress {
  server: 'cleared' | 'rejected' | 'active' | 'uncertain'
  browser: 'cleared' | 'uncertain'
}

async function bounded<T>(step: (signal: AbortSignal) => Promise<T>, delay = 8000) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      step(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')) }, delay)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function clearServer(): Promise<ExitProgress['server']> {
  try {
    return await bounded(async signal => {
      const response = await fetch('/api/auth/session', {
        method: 'DELETE', cache: 'no-store', signal, redirect: 'error',
      })
      if (!response.ok) return 'rejected' as const
      return (await response.json()).ok === true ? 'cleared' as const : 'uncertain' as const
    })
  } catch {
    // A lost response may have applied the cookie change. A fresh 200 can
    // detect a still-active session. Even a 401 cannot prove removal because
    // server identity checks also fail closed on transient verification errors.
    try {
      return await bounded(async signal => {
        const check = await fetch('/api/me/role', { cache: 'no-store', signal, redirect: 'error' })
        return check.status === 200 ? 'active' as const : 'uncertain' as const
      }, 3000)
    } catch {
      return 'uncertain'
    }
  }
}

async function clearBrowser(): Promise<ExitProgress['browser']> {
  try {
    await bounded(async signal => {
      const [{ signOut }, { auth }] = await Promise.all([
        import('firebase/auth'), import('@/lib/firebase/client'),
      ])
      signal.throwIfAborted()
      await signOut(auth)
    })
    return 'cleared'
  } catch {
    return 'uncertain'
  }
}

// Both steps must be attempted even when one fails. A retry only repeats
// unfinished work, especially the server's revoking DELETE.
export async function exitSession(previous?: ExitProgress): Promise<ExitProgress> {
  const [server, browser] = await Promise.all([
    previous?.server === 'cleared' ? previous.server : clearServer(),
    previous?.browser === 'cleared' ? previous.browser : clearBrowser(),
  ])
  return { server, browser }
}
