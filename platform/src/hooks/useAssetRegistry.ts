'use client'

import { useState, useEffect, useCallback } from 'react'
import type { AssetRow } from '@/app/api/cockpit/registry/route'

export type { AssetRow }

export function useAssetRegistry(): {
  assets: AssetRow[]
  isLoading: boolean
  error: string | null
  refetch: () => void
} {
  const [assets, setAssets] = useState<AssetRow[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  const refetch = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    let cancelled = false

    const initialFetch = setTimeout(() => {
      setIsLoading(true)
      void (async () => {
      try {
        // On manual refresh (tick > 0), append a cache-buster so the ISR cache key
        // is unique and Next.js returns a fresh response rather than the 60s stale one.
        const url = tick > 0 ? `/api/cockpit/registry?_t=${Date.now()}` : '/api/cockpit/registry'
        const r = await fetch(url, {
          credentials: 'include',
          signal: controller.signal,
        })
        if (cancelled) return
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        const body = await r.json()
        if (cancelled) return
        if (body?.errors?.length || !Array.isArray(body?.data?.assets)) throw new Error('Invalid registry response')
        setAssets(body.data.assets)
        setError(null)
      } catch (e) {
        if (cancelled) return
        if ((e as Error)?.name === 'AbortError') return
        setError('The list of preparation assets could not be loaded.')
      } finally {
        if (!cancelled) setIsLoading(false)
      }
      })()
    }, 0)

    return () => {
      cancelled = true
      clearTimeout(initialFetch)
      controller.abort()
    }
  }, [tick])

  return { assets, isLoading, error, refetch }
}
