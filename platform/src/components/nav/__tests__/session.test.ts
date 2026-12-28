import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { broadcastSessionChange, exitSession, observeSessionChange } from '../session'

const signOut = vi.hoisted(() => vi.fn())
vi.mock('firebase/auth', () => ({ signOut }))
vi.mock('@/lib/firebase/client', () => ({ auth: {} }))

describe('local exit', () => {
  const request = vi.fn()
  beforeEach(() => {
    vi.stubGlobal('fetch', request.mockReset().mockResolvedValue(Response.json({ ok: true })))
    signOut.mockReset().mockResolvedValue(undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('requires both confirmations', async () => {
    expect(await exitSession()).toEqual({ server: 'cleared', browser: 'cleared' })
    expect(request).toHaveBeenCalledWith('/api/auth/session', expect.objectContaining({ method: 'DELETE' }))
    expect(signOut).toHaveBeenCalledOnce()
  })
  it('keeps server rejection separate and retries only that step', async () => {
    request.mockResolvedValueOnce(Response.json({}, { status: 503 }))
    const result = await exitSession()
    expect(result).toEqual({ server: 'rejected', browser: 'cleared' })
    expect((await exitSession(result)).server).toBe('cleared')
    expect(signOut).toHaveBeenCalledOnce()
  })
  it('does not repeat a revoking server request when browser cleanup fails', async () => {
    signOut.mockRejectedValueOnce(new Error('failed'))
    const result = await exitSession()
    expect(result).toEqual({ server: 'cleared', browser: 'uncertain' })
    expect((await exitSession(result)).browser).toBe('cleared')
    expect(request).toHaveBeenCalledOnce()
  })
  it.each([401, 403, 200, 500])('rechecks a lost response with a fresh session probe (%i)', async status => {
    request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({}, { status }))
    expect((await exitSession()).server).toBe(status === 200 ? 'active' : 'uncertain')
    expect(request).toHaveBeenCalledWith('/api/me/role', expect.objectContaining({ cache: 'no-store' }))
  })
  it('treats an invalid acknowledgment as uncertain', async () => {
    request.mockResolvedValueOnce(Response.json({ ok: false }))
    expect((await exitSession()).server).toBe('uncertain')
  })
  it('bounds both a stalled exit and a stalled recheck', async () => {
    vi.useFakeTimers()
    request.mockReturnValue(new Promise(() => {}))
    signOut.mockReturnValue(new Promise(() => {}))
    const attempt = exitSession()
    await vi.advanceTimersByTimeAsync(11001)
    expect(await attempt).toEqual({ server: 'uncertain', browser: 'uncertain' })
  })
  it('does not receive its own success signal and race the login redirect', () => {
    const channels = new Set<EventTarget>()
    class Channel extends EventTarget {
      constructor() { super(); channels.add(this) }
      postMessage() {
        for (const other of channels) if (other !== this) other.dispatchEvent(new Event('message'))
      }
      close() { channels.delete(this) }
    }
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('BroadcastChannel', Channel)
    const changed = vi.fn()
    const stop = observeSessionChange(changed)
    broadcastSessionChange()
    expect(changed).not.toHaveBeenCalled()
    const other = new Channel()
    other.postMessage()
    expect(changed).toHaveBeenCalledOnce()
    other.close()
    stop()
    expect(channels.size).toBe(0)
  })
  it('notifies another tab without identifiers and cleans up listeners', () => {
    const changed = vi.fn()
    vi.stubGlobal('BroadcastChannel', undefined)
    vi.stubGlobal('window', new EventTarget())
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', { setItem: data.set.bind(data), getItem: data.get.bind(data), removeItem: data.delete.bind(data) })
    const stop = observeSessionChange(changed)
    broadcastSessionChange()
    const key = 'madhav:session-change'
    expect(localStorage.getItem(key)).toMatch(/^\d+$/)
    window.dispatchEvent(Object.assign(new Event('storage'), { key }))
    stop()
    window.dispatchEvent(Object.assign(new Event('storage'), { key }))
    expect(changed).toHaveBeenCalledOnce()
    localStorage.removeItem(key)
  })
})
