import { expect } from '@playwright/test'
import { test, submit, complete } from '../fixtures/chat-runtime'

const TTFT_MS = 3000
const FRAME_BUDGET_MS = 16
const FRAME_BUDGET_VIOLATIONS_MAX = 10
const MEMORY_GROWTH_MB = 50

test('an incomplete Markdown fence renders and closes without React errors', async ({ page }) => {
  const depthErrors: string[] = []
  page.on('console', msg => {
    if (msg.text().includes('Maximum update depth')) depthErrors.push(msg.text())
  })
  await submit(page)
  const answer = page.getByTestId('v2-assistant-message')
  await expect(answer).toContainText('first line')
  await expect(page.getByTestId('v2-abort-btn')).toBeVisible()
  await complete(page)
  await expect(answer.locator('code')).toContainText('second line')
  expect(depthErrors).toEqual([])
})

if (process.env.MARSYS_UPDATE_VISUALS) {
  test('visual baseline — streaming-in-progress chat state', async ({ page }) => {
    await submit(page)
    await expect(page.getByTestId('v2-abort-btn')).toBeVisible()
    await expect(page).toHaveScreenshot('streamdown-mid-stream.png', { maxDiffPixels: 200 })
    await complete(page)
    await expect(page).toHaveScreenshot('streamdown-complete.png', { maxDiffPixels: 200 })
  })
}

test('first assistant text is visible within 3 seconds of submission', async ({ page }) => {
  const start = await submit(page)
  await expect(page.getByTestId('v2-assistant-message')).toContainText('Beginning of answer', { timeout: TTFT_MS })
  const elapsed = Date.now() - start
  console.log('First visible text (ms)', elapsed)
  expect(elapsed).toBeLessThan(TTFT_MS)
  await expect(page.getByTestId('v2-abort-btn')).toBeVisible()
  await complete(page)
})

test('frame budget during streaming', async ({ page }) => {
  const observer = await page.evaluateHandle(() => {
    const durations: number[] = []
    const obs = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) durations.push(entry.duration)
    })
    if (!PerformanceObserver.supportedEntryTypes.includes('longtask')) throw new Error('Missing longtask support')
    obs.observe({ type: 'longtask' })
    return { obs, durations }
  })
  await submit(page)
  await complete(page)
  const longTasks = await observer.evaluate(({ obs, durations }) => {
    for (const entry of obs.takeRecords()) durations.push(entry.duration)
    obs.disconnect()
    return durations
  })
  console.log('Long tasks (ms)', longTasks)
  expect(longTasks.filter(d => d > FRAME_BUDGET_MS * 2).length).toBeLessThanOrEqual(FRAME_BUDGET_VIOLATIONS_MAX)
})

test('heap growth stays below 50 MB during a full stream', async ({ page }) => {
  const heap = () => page.evaluate(() =>
    (performance as Performance & { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize,
  )
  const before = await heap()
  await submit(page)
  await complete(page)
  const after = await heap()
  expect(before).toBeGreaterThan(0)
  expect(after).toBeGreaterThan(0)
  const growth = (after - before) / (1024 * 1024)
  console.log('Heap growth (MiB)', growth)
  expect(growth).toBeLessThan(MEMORY_GROWTH_MB)
})

test('scroll anchor stays within 200px of the end during the stream', async ({ page }) => {
  await submit(page)
  const viewport = page.getByTestId('v2-thread-viewport')
  await expect(page.getByTestId('v2-abort-btn')).toBeVisible()
  const samples = await viewport.evaluate(async el => {
    const distances: number[] = []
    let previousHeight = 0
    while (document.querySelector('[data-testid="v2-abort-btn"]')) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      if (el.scrollHeight <= el.clientHeight || el.scrollHeight === previousHeight) continue
      previousHeight = el.scrollHeight
      distances.push(el.scrollHeight - el.scrollTop - el.clientHeight)
    }
    return distances
  })
  expect(samples.length).toBeGreaterThanOrEqual(3)
  expect(Math.max(...samples)).toBeLessThan(200)
  await complete(page)
})
