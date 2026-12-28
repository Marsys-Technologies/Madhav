import { expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { test, submit, complete } from '../fixtures/chat-runtime'
import { readFileSync } from 'fs'
import { join } from 'path'

const V2_SRC = readFileSync(
  join(process.cwd(), 'src/components/consume/ConsumeChatV2.tsx'),
  'utf8',
)
const DRAWER_SRC = readFileSync(
  join(process.cwd(), 'src/components/chat/PerMessageDetailsDrawer.tsx'),
  'utf8',
)

test.describe('γ8: ConsumeChatV2 WCAG 2.1 AA — source attribute assertions', () => {
  test('page has exactly one main landmark (outer <main>, not thread root)', () => {
    // The outer <main> at the ConsumeChatV2 layout level provides the landmark.
    // ThreadPrimitive.Root must NOT carry role="main" (would be a nested duplicate).
    expect(V2_SRC).toContain('<main ')
    // ThreadPrimitive.Root should not carry role="main"
    expect(V2_SRC).not.toMatch(/ThreadPrimitive\.Root[^>]*role="main"/)
  })

  test('thread viewport is a live region with role=log', () => {
    expect(V2_SRC).toContain('role="log"')
    expect(V2_SRC).toContain('aria-live="polite"')
    expect(V2_SRC).toContain('aria-atomic="false"')
    expect(V2_SRC).toContain('aria-label="Conversation messages"')
  })

  test('composer input has accessible label and multiline declaration', () => {
    expect(V2_SRC).toContain('aria-label="Message input"')
    expect(V2_SRC).toContain('aria-multiline="true"')
  })

  test('all icon-only action buttons have accessible names', () => {
    expect(V2_SRC).toContain('aria-label="Scroll to bottom"')
    expect(V2_SRC).toContain('aria-label="Stop generating response"')
    // R10 edit-while-streaming branch: text+icon button with explicit aria-label
    expect(V2_SRC).toContain('aria-label="Stop and edit"')
    expect(V2_SRC).toContain('aria-label="Send message"')
    expect(V2_SRC).toContain('aria-label="Attach image or PDF file"')
  })

  test('decorative SVG icons are hidden from assistive technology', () => {
    // Count aria-hidden="true" occurrences on SVG elements (one per icon button)
    const matches = V2_SRC.match(/aria-hidden="true"/g)
    expect(matches).not.toBeNull()
    expect((matches ?? []).length).toBeGreaterThanOrEqual(4)
  })

  test('details drawer declares dialog role and is modal', () => {
    expect(DRAWER_SRC).toContain('role="dialog"')
    expect(DRAWER_SRC).toContain('aria-modal="true"')
    expect(DRAWER_SRC).toContain('aria-label="Message details"')
    expect(DRAWER_SRC).toContain('aria-label="Close details"')
  })

  test('details drawer backdrop hides from assistive technology', () => {
    expect(DRAWER_SRC).toContain('aria-hidden="true"')
  })

  test('details drawer traps focus: tabIndex and Escape handler present', () => {
    expect(DRAWER_SRC).toContain('tabIndex={-1}')
    expect(DRAWER_SRC).toContain("e.key === 'Escape'")
    // focus() called on drawerRef when opened
    expect(DRAWER_SRC).toContain('drawerRef.current?.focus()')
  })
})


async function scan(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(results.passes.length).toBeGreaterThan(0)
  const blocking = results.violations.filter(v => v.impact === 'critical' || v.impact === 'serious')
  expect(blocking.map(v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])])).toEqual([])
}

test('empty chat passes WCAG 2.1 AA axe audit', async ({ page }) => {
  await expect(page.getByText(/on your mind/)).toBeVisible()
  await scan(page)
})

test('composer is labelled and exposes a multiline textbox', async ({ page }) => {
  await expect(page.getByRole('textbox', { name: 'Message input' })).toHaveAttribute('aria-multiline', 'true')
})

test('send and abort buttons have accessible names', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible()
  await submit(page)
  await expect(page.getByRole('button', { name: 'Stop generating response' })).toBeVisible()
  await complete(page)
})

test('no duplicate landmark roles @visual', async ({ page }) => {
  await expect(page.getByRole('main')).toHaveCount(1)
  const results = await new AxeBuilder({ page }).withRules(['landmark-unique']).analyze()
  expect(results.violations).toHaveLength(0)
})

test('populated chat passes WCAG 2.1 AA axe audit including the message log', async ({ page }) => {
  await submit(page)
  await complete(page)
  await expect(page.getByRole('log', { name: 'Conversation messages' })).toContainText('End of answer')
  await scan(page)
})
