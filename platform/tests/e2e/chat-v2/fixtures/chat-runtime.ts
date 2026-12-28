import { test as base, expect, type Page } from '@playwright/test'
import { build } from 'esbuild'
import { readFile, readdir } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { basename, join, resolve } from 'node:path'
import postcss from 'postcss'
import tailwindcss from '@tailwindcss/postcss'

// Exercise the real transport, renderer and controls over a chunked HTTP response.
// Keep the code fence open through multiple separate frames before closing it.
async function stream(response: ServerResponse) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'x-vercel-ai-ui-message-stream': 'v1',
    'Cache-Control': 'no-store',
  })
  const send = (data: unknown) => response.write('data: ' + JSON.stringify(data) + '\n\n')
  send({ type: 'start', messageId: 'synthetic-answer' })
  send({ type: 'text-start', id: 'part' })
  const chunks = [
    'Beginning of answer\n\n',
    '```text\n', 'first line\n', 'second line\n', '```\n\n',
    ...Array.from({ length: 36 }, (_, i) => 'Paragraph ' + (i + 1) + ' of the fixture response.\n\n'),
    'End of answer',
  ]
  for (const delta of chunks) {
    if (response.destroyed) return
    send({ type: 'text-delta', id: 'part', delta })
    await new Promise(resolve => setTimeout(resolve, 65))
  }
  if (response.destroyed) return
  send({ type: 'text-end', id: 'part' })
  send({ type: 'finish', finishReason: 'stop' })
  response.end('data: [DONE]\n\n')
}

export const test = base.extend<object, { chatOrigin: string }>({
  storageState: { cookies: [], origins: [] },
  serviceWorkers: 'block',
  page: async ({ page, chatOrigin }, runFixture) => {
    await page.context().route('**/*', route =>
      new URL(route.request().url()).origin === chatOrigin ? route.continue() : route.abort(),
    )
    const errors: Error[] = []
    page.on('pageerror', error => { errors.push(error) })
    await page.goto(chatOrigin)
    await expect(page.getByTestId('v2-composer-input'), errors.map(e => e.message).join(' ')).toBeVisible()
    await runFixture(page)
    expect(errors).toEqual([])
  },
  chatOrigin: [async ({}, runFixture) => {
    const cssPath = resolve('src/app/globals.css')
    const [bundle, styles] = await Promise.all([
      build({
        entryPoints: [join(__dirname, 'chat-client.tsx')],
        bundle: true, format: 'esm', splitting: true, outdir: 'chat-assets',
        write: false, minify: true, define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"' },
      }),
      postcss([tailwindcss()]).process(await readFile(cssPath, 'utf8'), { from: cssPath }),
    ])
    const css = [
      await readFile('src/app/root-fonts.css', 'utf8'), styles.css,
      await readFile('src/app/journey1.css', 'utf8'),
      await readFile('src/styles/theme_tokens.css', 'utf8'),
      await readFile('src/lib/styles/marsys-theme.css', 'utf8'),
    ].join('\n')
    const fonts = new Map<string, Buffer>()
    for (const file of await readdir('public/brand/fonts/root')) {
      if (file.endsWith('.woff2')) fonts.set('/brand/fonts/root/' + file, await readFile('public/brand/fonts/root/' + file))
    }
    const assets = new Map(bundle.outputFiles.map(file => ['/' + basename(file.path), file.contents]))
    const server = createServer((request, response) => {
      const url = new URL(request.url!, 'http://127.0.0.1')
      const font = fonts.get(url.pathname)
      if (font) return response.writeHead(200, { 'Content-Type': 'font/woff2' }).end(font)
      const asset = assets.get(url.pathname)
      if (asset) return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(asset)
      if (url.pathname === '/chat.css') return response.writeHead(200, { 'Content-Type': 'text/css' }).end(css)
      if (url.pathname === '/') {
        return response.writeHead(200, { 'Content-Type': 'text/html' }).end(
          '<!doctype html><html lang="en" class="root-fonts dark"><head><meta charset="utf-8">' +
          '<title>Chat test</title><link rel="stylesheet" href="/chat.css"></head>' +
          '<body class="bg-background font-sans text-foreground antialiased"><div id="chat" style="height:100dvh"></div><script type="module" src="/chat-client.js"></script></body></html>',
        )
      }
      if (url.pathname === '/api/chat/consume' && request.method === 'POST') {
        request.resume()
        void stream(response)
        return
      }
      if (url.pathname === '/api/build/data-readiness') {
        return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          chart_id: url.searchParams.get('chart_id'), build_status: 'complete',
          ready: ['ga_positions'], missing: [], partial_count: 1, total_count: 1,
        }))
      }
      if (url.pathname === '/api/conversations') {
        return response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"conversations":[]}')
      }
      response.writeHead(404).end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server port')
    try {
      await runFixture('http://127.0.0.1:' + address.port)
    } finally {
      server.close()
      server.closeAllConnections()
    }
  }, { scope: 'worker' }],
})

export async function submit(page: Page) {
  await page.getByTestId('v2-composer-input').fill('Show the test response')
  const start = Date.now()
  await page.getByTestId('v2-send-btn').click()
  return start
}

export async function complete(page: Page) {
  await expect(page.getByTestId('v2-assistant-message')).toContainText('End of answer', { timeout: 15_000 })
  await expect(page.getByTestId('v2-send-btn')).toBeVisible()
}
