import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

test.describe('axe-core structural smoke (no auth required)', () => {
  test('main page root has no critical violations', async ({ page }) => {
    // Test the root page — even behind a login redirect it should have valid structure
    await page.goto('/')

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze()

    const critical = results.violations.filter((v) => v.impact === 'critical')
    const criticalReport = critical
      .map((v) => `  ${v.id}: ${v.description}`)
      .join('\n')

    expect(critical, `Critical violations found:\n${criticalReport}`).toHaveLength(0)
  })
})
