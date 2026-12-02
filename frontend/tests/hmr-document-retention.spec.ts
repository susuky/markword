import { createServer, type ViteDevServer } from 'vite'
import { createServer as createTcpServer, type AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import { freshTest, expect } from './shared-workspace-fixture'

const test = freshTest.extend<{ hmrServer: ViteDevServer }>({
  // This server exposes its own update channel; product files stay untouched.
  // eslint-disable-next-line no-empty-pattern
  hmrServer: async ({}, provide) => {
    const reservation = createTcpServer()
    await new Promise<void>(done => reservation.listen(0, '127.0.0.1', done))
    const port = (reservation.address() as AddressInfo).port
    await new Promise<void>((done, reject) => reservation.close(error => error ? reject(error) : done()))
    const server = await createServer({
      configFile: resolve('vite.config.ts'),
      server: {
        host: '127.0.0.1', port, strictPort: true,
        proxy: { '/api': 'http://127.0.0.1:' + (process.env.MARKWORD_TEST_API_PORT || 27862) },
      },
      logLevel: 'silent',
    })
    await server.listen()
    try { await provide(server) } finally { await server.close() }
  },
})

function origin(server: ViteDevServer) {
  return 'http://127.0.0.1:' + (server.httpServer!.address() as AddressInfo).port
}

async function refreshApp(page: Page, server: ViteDevServer) {
  await page.evaluate(() => {
    const state = window as Window & {
      __registerBeforePerformReactRefresh: (callback: () => void) => void
      __markwordTestRefreshed: boolean
    }
    state.__markwordTestRefreshed = false
    state.__registerBeforePerformReactRefresh(() => {
      requestAnimationFrame(() => requestAnimationFrame(() => { state.__markwordTestRefreshed = true }))
    })
  })
  const updated = page.waitForEvent('console', { predicate: message => message.text().includes('[vite] hot updated: /src/App.tsx') })
  server.ws.send({
    type: 'update',
    updates: [{ type: 'js-update', path: '/src/App.tsx', acceptedPath: '/src/App.tsx', timestamp: Date.now(), explicitImportRequired: false }],
  })
  await updated
  await page.waitForFunction(() => (window as Window & { __markwordTestRefreshed: boolean }).__markwordTestRefreshed)
}

test('HMR keeps edits to the original current document and its saved HTML mode', async ({ page, request, hmrServer }) => {
  const content = '<!doctype html><html><body><h1>Current note</h1><p>Initial text</p></body></html>'
  expect((await request.post('/api/workspace/drafts/current', { data: { content, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
  await page.goto(origin(hmrServer))
  const frame = page.frameLocator('iframe[title="HTML page preview"]')
  await frame.locator('p [data-markword-edit-text]').fill('Edited current text')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await expect.poll(async () => (await (await request.get('/api/workspace/drafts/current')).json()).content).toContain('Edited current text')
  const before = await (await request.get('/api/workspace/drafts/current')).json()
  const url = page.url()

  await refreshApp(page, hmrServer)

  await expect(frame.locator('p')).toHaveText('Edited current text')
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  expect(page.url()).toBe(url)
  const after = await (await request.get('/api/workspace/drafts/current')).json()
  expect(after.id).toBe('current')
  expect(after.content).toBe(before.content)
  expect(after.metadata.mode).toBe(before.metadata.mode)
  await page.reload()
  await expect(frame.locator('p')).toHaveText('Edited current text')
})

test('HMR keeps an imported document selected without restoring the old current draft', async ({ page, request, hmrServer }) => {
  const current = '# Original current draft\n\nKeep this document too.'
  expect((await request.post('/api/workspace/drafts/current', { data: { content: current, metadata: { mode: 'markdown' }, expectedVersion: null } })).ok()).toBe(true)
  await page.goto(origin(hmrServer))
  await expect(page.locator('.markdown-body h1')).toHaveText('Original current draft')
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'imported-note.html', mimeType: 'text/html',
    buffer: Buffer.from('<!doctype html><html><body><h1>Imported note</h1><p>Imported content</p></body></html>'),
  })
  const frame = page.frameLocator('iframe[title="HTML page preview"]')
  await expect(frame.locator('h1')).toHaveText('Imported note')
  await frame.locator('p [data-markword-edit-text]').fill('Edited imported content')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const url = page.url()
  const id = new URL(url).searchParams.get('document')!
  expect(id).toMatch(/^doc-/)
  await expect.poll(async () => (await (await request.get('/api/workspace/drafts/' + id)).json()).content).toContain('Edited imported content')
  const before = await (await request.get('/api/workspace/drafts/' + id)).json()

  await refreshApp(page, hmrServer)

  await expect(frame.locator('h1')).toHaveText('Imported note')
  await expect(frame.locator('p')).toHaveText('Edited imported content')
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  expect(page.url()).toBe(url)
  const after = await (await request.get('/api/workspace/drafts/' + id)).json()
  expect(after.id).toBe(id)
  expect(after.content).toBe(before.content)
  expect(after.metadata.mode).toBe('html')
  expect((await (await request.get('/api/workspace/drafts/current')).json()).content).toBe(current)
  await page.reload()
  await expect(frame.locator('h1')).toHaveText('Imported note')
  await expect(frame.locator('p')).toHaveText('Edited imported content')
})
