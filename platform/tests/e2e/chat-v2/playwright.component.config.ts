import { defineConfig, devices } from '@playwright/test'

// Production React client, local synthetic HTTP server, no Next auth or provider.
export default defineConfig({
  testDir: '.',
  testMatch: ['**/a11y/axe.spec.ts', '**/perf/*.spec.ts'],
  workers: 1,
  projects: [{
    name: 'chromium',
    use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--enable-precise-memory-info'] } },
  }],
})
