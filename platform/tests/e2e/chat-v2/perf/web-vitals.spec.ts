import { expect } from '@playwright/test'
import { test } from '../fixtures/chat-runtime'

// Browser budgets for the production React component with a loopback transport.
// These do not include Next SSR, sign-in, or remote provider latency.
test('page load and paint budgets for the chat component', async ({ page }) => {
  const metrics = await page.evaluate(async () => {
    const entries = ['largest-contentful-paint', 'layout-shift', 'longtask']
    const shifts: number[] = []
    const tasks: number[] = []
    const paints: number[] = []
    const observers = entries.map(type => {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) throw new Error('Missing observer for ' + type)
      const obs = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (entry.entryType === 'largest-contentful-paint') paints.push(entry.startTime)
          if (entry.entryType === 'longtask') tasks.push(entry.duration)
          if (entry.entryType === 'layout-shift') {
            const shift = entry as PerformanceEntry & { hadRecentInput: boolean; value: number }
            if (!shift.hadRecentInput) shifts.push(shift.value)
          }
        }
      })
      obs.observe({ type, buffered: true })
      return obs
    })
    await document.fonts.ready
    await new Promise(resolve => setTimeout(resolve, 2000))
    for (const obs of observers) obs.disconnect()
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
    return {
      ttfb: nav.responseStart - nav.requestStart,
      fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
      lcp: paints.at(-1),
      cls: shifts.reduce((a, b) => a + b, 0),
      maxLongTask: Math.max(0, ...tasks),
    }
  })
  console.log('Chat component load', metrics)
  expect.soft(metrics.ttfb).toBeLessThan(800)
  expect.soft(metrics.fcp).toBeGreaterThan(0)
  expect.soft(metrics.fcp).toBeLessThan(1500)
  expect.soft(metrics.lcp).toBeGreaterThan(0)
  expect.soft(metrics.lcp).toBeLessThan(2500)
  expect.soft(metrics.cls).toBeLessThan(0.1)
  if (metrics.maxLongTask > 200) console.warn('Long task exceeded 200ms', metrics.maxLongTask)
  expect(metrics.maxLongTask).toBeLessThan(500)
})
