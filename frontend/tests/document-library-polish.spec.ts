import { freshTest as test, expect } from './shared-workspace-fixture'
import type { APIRequestContext } from '@playwright/test'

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

test('library filters retain context, return focus, and restore after reload', async ({ page, request }) => {
  await seed(request)
  await page.goto('/')
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  const panel = page.getByRole('complementary', { name: 'Documents', exact: true })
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

test('create from a filtered mobile library opens a saved editable document', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seed(request)
  await page.goto('/')
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  const panel = page.getByRole('complementary', { name: 'Documents', exact: true })
  await panel.getByRole('searchbox', { name: 'Search documents' }).fill('not present')
  await expect(panel).toContainText('No matching documents.')
  await panel.getByRole('button', { name: 'New document', exact: true }).click()
  await expect(panel).toBeHidden()
  const writing = page.locator('.markdown-body [contenteditable]').first()
  await writing.fill('A new thought from the document library.')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(page.locator('.markdown-body')).toContainText('A new thought from the document library.')
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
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
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  const panel = page.getByRole('complementary', { name: 'Documents', exact: true })
  await panel.getByRole('button', { name: 'Document filters', exact: true }).click()
  await expect(panel.getByRole('combobox', { name: 'Filter by folder' })).toBeInViewport()
  await expect(panel.getByRole('button', { name: 'Done', exact: true })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.keyboard.press('Escape')
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: 'Close documents', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeInViewport()
})
