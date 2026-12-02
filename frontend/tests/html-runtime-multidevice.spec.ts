import type { APIRequestContext, Page, Route } from '@playwright/test'
import { expect, freshTest } from './shared-workspace-fixture'

const test = freshTest.extend<{ other: Page }>({
  other: async ({ browser, baseURL }, provide) => {
    const context = await browser.newContext({ baseURL, locale: 'en' })
    try { await provide(await context.newPage()) }
    finally { await context.close() }
  },
})

const initial = '<!doctype html><html><head><title>Personal report</title></head><body><h1>Personal report</h1><label>Quantity <input id="qty" value="2"></label><label>Memo <textarea id="memo">Original</textarea></label><script>document.body.dataset.ready="yes"</script></body></html>'
const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')
const stored = async (request: APIRequestContext) => (await (await request.get('/api/workspace/drafts/current')).json()).content as string

async function open(page: Page) {
  await page.goto('/')
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Personal report')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).locator('#qty')).toHaveValue('2')
}

test('two machines preserve independent interactive HTML fields on their first simultaneous save', async ({ page, other, request }) => {
  expect((await request.post('/api/workspace/drafts/current', { data: { content: initial, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
  await Promise.all([open(page), open(other)])
  let blocked = 0
  const hold = async (route: Route) => { blocked++; await route.abort('internetdisconnected') }
  await Promise.all([page, other].map(client => client.route('**/api/workspace/drafts/current/sync', hold)))
  try {
    await Promise.all([runtime(page).locator('#qty').fill('19'), runtime(other).locator('#memo').fill('Changed on my second computer')])
    await expect.poll(() => blocked).toBeGreaterThanOrEqual(2)
    for (const client of [page, other]) {
      await expect.poll(() => client.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('markword.pending.current.')).map(key => JSON.parse(localStorage.getItem(key)!).draft.content).join(''))).toContain('data-markword-saved-state')
    }
  } finally {
    await Promise.all([page, other].map(client => client.unroute('**/api/workspace/drafts/current/sync', hold)))
  }
  await expect.poll(() => stored(request)).toContain('value="19"')
  await expect.poll(() => stored(request)).toContain('Changed on my second computer')
  await Promise.all([page, other].map(async client => {
    await expect(client.locator('.save-status')).toHaveText('Saved locally')
    await client.reload()
    const frame = client.frameLocator('iframe[title="HTML page preview"]')
    await expect(frame.locator('#qty')).toHaveValue('19')
    await expect(frame.locator('#memo')).toHaveValue('Changed on my second computer')
    await client.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(runtime(client).locator('#qty')).toHaveValue('19')
    await expect(runtime(client).locator('#memo')).toHaveValue('Changed on my second computer')
  }))
  const saved = await stored(request)
  expect(saved).toMatch(/^<!doctype html><html>/)
  expect(saved.match(/data-markword-saved-state/g)).toHaveLength(2)
  expect(saved.match(/data-markword-restore-state/g)).toHaveLength(1)
})


test('simultaneous edits to one interactive field converge on one complete value and accept the next edit', async ({ page, other, request }) => {
  expect((await request.post('/api/workspace/drafts/current', { data: { content: initial, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
  await Promise.all([open(page), open(other)])
  await runtime(page).locator('#qty').fill('3')
  await expect(runtime(other).locator('#qty')).toHaveValue('3')
  let failures = 0
  const disconnect = async (route: Route) => { failures++; await route.abort('internetdisconnected') }
  await Promise.all([page, other].map(client => client.route('**/api/workspace/drafts/current/sync', disconnect)))
  await Promise.all([runtime(page).locator('#qty').fill('19'), runtime(other).locator('#qty').fill('7')])
  await expect.poll(() => failures).toBeGreaterThanOrEqual(2)
  await Promise.all([page, other].map(client => client.unroute('**/api/workspace/drafts/current/sync', disconnect)))
  await expect.poll(async () => {
    const values = await Promise.all([page, other].map(client => runtime(client).locator('#qty').inputValue()))
    return values[0] === values[1] && ['19', '7'].includes(values[0])
  }).toBe(true)
  const accepted = await runtime(page).locator('#qty').inputValue()
  await Promise.all([page.reload(), other.reload()])
  for (const client of [page, other]) {
    await expect(client.frameLocator('iframe[title="HTML page preview"]').locator('#qty')).toHaveValue(accepted)
    await client.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  }
  await runtime(other).locator('#qty').fill('23')
  await expect(runtime(page).locator('#qty')).toHaveValue('23')
  await expect.poll(() => stored(request)).toContain('value="23"')
})

test('an offline HTML interaction survives switching documents, reloading and another machine editing a different field', async ({ page, other, request }) => {
  for (const [id, content, mode] of [['current', initial, 'html'], ['notes', '# Next notes\n\nOther work.', 'markdown']]) {
    expect((await request.post('/api/workspace/drafts/' + id, { data: { content, metadata: { mode }, expectedVersion: null } })).ok()).toBe(true)
  }
  await Promise.all([open(page), open(other)])
  let failures = 0
  const disconnect = async (route: Route) => { failures++; await route.abort('internetdisconnected') }
  await page.route('**/api/workspace/drafts/current/sync', disconnect)
  await runtime(page).locator('#qty').fill('31')
  await expect.poll(() => failures).toBeGreaterThan(0)
  const documents = page.getByRole('complementary', { name: 'Documents', exact: true })
  if (!await documents.isVisible()) await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  await documents.locator('.document-list__open').filter({ hasText: 'Next notes' }).click()
  await expect(page.locator('.markdown-body')).toContainText('Other work.')
  await page.reload()
  await expect(page.locator('.markdown-body')).toContainText('Other work.')
  await runtime(other).locator('#memo').fill('Continue from another machine 中文')
  await expect.poll(() => stored(request)).toContain('Continue from another machine 中文')
  await page.unroute('**/api/workspace/drafts/current/sync', disconnect)
  await expect(runtime(other).locator('#qty')).toHaveValue('31')
  await expect(runtime(other).locator('#memo')).toHaveValue('Continue from another machine 中文')
  if (!await documents.isVisible()) await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  await documents.locator('.document-list__open').filter({ hasText: 'Personal report' }).click()
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('#qty')).toHaveValue('31')
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('#memo')).toHaveValue('Continue from another machine 中文')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await runtime(page).locator('#memo').fill('Finished after reconnecting')
  await expect(runtime(other).locator('#memo')).toHaveValue('Finished after reconnecting')
  expect((await (await request.get('/api/workspace/drafts/notes')).json()).content).toBe('# Next notes\n\nOther work.')
})
