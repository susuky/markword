import { freshTest as test, expect } from './shared-workspace-fixture'
import type { APIRequestContext, Page } from '@playwright/test'

async function seed(request: APIRequestContext) {
  for (const [id, name, folder, tags] of [
    ['current', 'Product notes', 'Research', 'Design'],
    ['doc-reading', 'A long document title that should stay readable in the library', 'Reading', 'Notes'],
  ]) {
    expect((await request.post('/api/workspace/drafts/' + id, {
      data: { content: '# ' + name + '\n\nKeep this saved paragraph.', metadata: { mode: 'markdown', name, folder, tags }, expectedVersion: null },
    })).ok()).toBe(true)
  }
}

async function openLibrary(page: Page) {
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  return page.getByRole('complementary', { name: 'Documents', exact: true })
}

test('library filters retain context, return focus, and restore after reload', async ({ page, request }) => {
  await seed(request)
  await page.goto('/')
  const panel = await openLibrary(page)
  const trigger = panel.getByRole('button', { name: 'Document filters', exact: true })
  await trigger.click()
  await expect(panel.getByRole('combobox', { name: 'Filter by folder' })).toBeFocused()
  await panel.getByRole('combobox', { name: 'Filter by folder' }).selectOption('Reading')
  await panel.getByRole('combobox', { name: 'Filter by tag' }).selectOption('Notes')
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(panel).toBeVisible()
  await expect(panel.locator('.document-list__open')).toHaveCount(1)
  await expect(trigger).toContainText('2')
  await page.reload()
  await expect(panel.locator('.document-list__open')).toHaveCount(1)
  await expect(trigger).toContainText('2')
  await trigger.click()
  await expect(panel.getByRole('combobox', { name: 'Filter by folder' })).toHaveValue('Reading')
  await expect(panel.getByRole('combobox', { name: 'Filter by tag' })).toHaveValue('Notes')
  await panel.getByRole('button', { name: 'Done', exact: true }).click()
  await panel.locator('footer').getByRole('button', { name: 'Clear filters', exact: true }).click()
  await expect(panel.locator('.document-list__open')).toHaveCount(2)
  expect((await (await request.get('/api/workspace/drafts/current')).json()).content).toContain('Keep this saved paragraph.')
})

for (const action of ['new document', 'duplicate current', 'duplicate other']) {
  test(`retry opens the draft already created before a failed read (${action})`, async ({ page, request }) => {
    await seed(request)
    await page.goto('/')
    const panel = await openLibrary(page)
    const search = panel.getByRole('searchbox')
    const query = action === 'duplicate other' ? 'long document' : 'Product notes'
    await search.fill(query)
    let createdId = ''
    let failedRead = false
    await page.route('**/api/workspace/drafts/doc-*', async (route) => {
      const req = route.request()
      if (req.method() === 'POST' && !createdId) createdId = req.url().split('/').pop()!
      if (!createdId || failedRead || req.method() !== 'GET' || !req.url().endsWith('/' + createdId)) return route.continue()
      failedRead = true
      await route.fulfill({ status: 503, json: { detail: 'Read temporarily unavailable' } })
    })
    if (action === 'new document') {
      await panel.getByRole('button', { name: 'New document', exact: true }).click()
    } else {
      await panel.locator('.document-list__actions summary').click()
      await panel.getByRole('button', { name: 'Duplicate', exact: true }).click()
    }
    await expect(panel.getByRole('alert')).toBeVisible()
    await expect(search).toHaveValue(query)
    await panel.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(page).toHaveURL('/?document=' + createdId)
    await expect(panel.getByRole('alert')).toHaveCount(0)
    await expect(search).toHaveValue(action === 'new document' ? '' : query)
    const drafts = await (await request.get('/api/workspace/drafts')).json()
    expect(drafts).toHaveLength(3)
    const draft = await (await request.get('/api/workspace/drafts/' + createdId)).json()
    if (action === 'new document') expect(draft.content).toBe('')
    else expect(draft.content).toContain(query)
  })
}

test('creating with the library closed leaves the new note visible after reload', async ({ page, request }) => {
  await seed(request)
  await page.goto('/')
  const panel = await openLibrary(page)
  await panel.getByRole('button', { name: 'Favorites', exact: true }).click()
  await panel.getByRole('searchbox').fill('No matches')
  await panel.getByRole('button', { name: 'Close documents', exact: true }).click()
  await page.locator('.activity-rail').getByRole('button', { name: 'New document', exact: true }).click()
  await expect(page).toHaveURL(/\?document=doc-/)
  await page.reload()
  await openLibrary(page)
  await expect(panel.getByRole('searchbox')).toHaveValue('')
  await expect(panel.getByRole('button', { name: 'Documents', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(panel.locator('.document-list__open[aria-current="page"]')).toContainText('Untitled document')
})

for (const entry of ['navigation rail', 'command palette']) {
  test(`creating from the ${entry} clears the library search and filters`, async ({ page, request }) => {
    await seed(request)
    await page.goto('/')
    const panel = await openLibrary(page)
    const search = panel.getByRole('searchbox', { name: 'Search documents' })
    await search.fill('long document')
    await panel.getByRole('button', { name: 'Document filters', exact: true }).click()
    await panel.getByRole('combobox', { name: 'Filter by folder' }).selectOption('Reading')
    await panel.getByRole('combobox', { name: 'Filter by tag' }).selectOption('Notes')
    await panel.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(panel.locator('.document-list__open')).toHaveCount(1)
    if (entry === 'navigation rail') {
      await page.locator('.activity-rail').getByRole('button', { name: 'New document', exact: true }).click()
    } else {
      await page.keyboard.press('Control+k')
      await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill('New document')
      await page.keyboard.press('Enter')
    }
    await expect(search).toHaveValue('')
    await expect(panel.locator('.document-list__open')).toHaveCount(3)
    await expect(panel.locator('.document-list__open[aria-current="page"]')).toContainText('Untitled document')
  })
}

test('create from a filtered mobile library opens a saved editable document', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seed(request)
  await page.goto('/')
  const panel = await openLibrary(page)
  await panel.getByRole('searchbox', { name: 'Search documents' }).fill('not present')
  await expect(panel).toContainText('No matching documents.')
  await panel.getByRole('button', { name: 'New document', exact: true }).click()
  await expect(panel).toBeHidden()
  const writing = page.locator('.markdown-body [contenteditable]').first()
  await writing.fill('A new thought from the document library.')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(page.locator('.markdown-body')).toContainText('A new thought from the document library.')
  await openLibrary(page)
  await expect(panel.getByRole('searchbox', { name: 'Search documents' })).toHaveValue('')
  await expect(panel.locator('.document-list__open')).toHaveCount(3)
  expect((await (await request.get('/api/workspace/drafts/current')).json()).content).toContain('Keep this saved paragraph.')
})

test('short phone library keeps filters reachable and Paste HTML remains available', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await seed(request)
  await page.goto('/')
  await page.getByRole('button', { name: 'More tools', exact: true }).click()
  await page.getByRole('dialog', { name: 'More tools', exact: true }).getByRole('button', { name: 'Paste HTML', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Paste HTML', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  const panel = await openLibrary(page)
  await panel.getByRole('button', { name: 'Document filters', exact: true }).click()
  await expect(panel.getByRole('combobox', { name: 'Filter by folder' })).toBeInViewport()
  await expect(panel.getByRole('button', { name: 'Done', exact: true })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.keyboard.press('Escape')
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: 'Close documents', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeInViewport()
})
