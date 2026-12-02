import { expect, test } from './shared-workspace-fixture'
import { type Page } from '@playwright/test'

const library = (page: Page) => page.locator('#workspace-documents')
const source = (page: Page) => page.locator('.editor-host .cm-line').allTextContents().then((lines) => lines.join('\n'))

async function insert(page: Page, text: string, position: 'start' | 'end' = 'end') {
  await page.locator('.cm-content').focus()
  await page.keyboard.press(position === 'start' ? 'Control+Home' : 'Control+End')
  await page.keyboard.insertText(text)
}

test('a synchronized tab can save identical content and continue without duplicating text', async ({ page, context }) => {
  await page.goto('/')
  await page.locator('.cm-content').fill('# Shared note')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const other = await context.newPage()
  await other.goto('/')
  await expect(other.locator('.save-status')).toHaveText('Saved locally')
  const identical = '# Shared note\n\nThe same edit in both tabs.'
  await page.locator('.cm-content').fill(identical)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await expect.poll(() => source(other)).toBe(identical)
  await other.locator('.cm-content').fill(identical)
  await expect(other.locator('.save-status')).toHaveText('Saved locally')
  await other.locator('.cm-content').fill(identical + '\n\nA later edit.')
  await expect(other.locator('.save-status')).toHaveText('Saved locally')
  await other.reload()
  await expect.poll(() => source(other)).toBe(identical + '\n\nA later edit.')
})

test('retrying a failed new-document action saves the latest edits before switching', async ({ page }) => {
  let failWrites = false
  await page.route('**/api/workspace/drafts/**', async (route) => {
    if (failWrites && route.request().method() === 'POST') {
      await route.fulfill({ status: 507, json: { detail: 'Workspace storage is full' } })
    } else await route.continue()
  })
  await page.goto('/')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  failWrites = true
  await page.locator('.cm-content').fill('# Pending note\n\nKeep this edit.')
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  await page.locator('.activity-rail').getByRole('button', { name: 'New document', exact: true }).click()
  await expect(page.locator('.toast')).toContainText('Could not save your current document')
  await page.locator('.cm-content').fill('# Pending note\n\nThe latest edit after failure.')
  failWrites = false
  await page.locator('.activity-rail').getByRole('button', { name: 'New document', exact: true }).click()
  await expect(library(page)).toBeVisible()
  await expect.poll(() => source(page)).toBe('')
  await library(page).locator('.document-list__open').filter({ hasText: 'Pending note' }).click()
  await expect.poll(() => source(page)).toBe('# Pending note\n\nThe latest edit after failure.')
})

test('canceling a failed rename clears the pending retry', async ({ page }) => {
  let failWrites = false
  await page.route('**/api/workspace/drafts/**', async (route) => {
    if (failWrites && route.request().method() === 'POST') {
      await route.fulfill({ status: 507, json: { detail: 'Workspace storage is full' } })
    } else await route.continue()
  })
  await page.goto('/')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.evaluate(async () => {
    const module = '/src/storage.ts'
    const storage = await import(/* @vite-ignore */ module)
    await storage.createWorkspaceDocument('# Rename target', { mode: 'markdown' })
  })
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  const row = library(page).locator('.document-list > li').filter({ hasText: 'Rename target' })
  await row.locator('summary').click()
  await row.getByRole('button', { name: 'Rename', exact: true }).click()
  await row.getByRole('textbox', { name: 'Document name', exact: true }).fill('Canceled name')
  failWrites = true
  await row.getByRole('button', { name: 'Save name', exact: true }).click()
  await expect(library(page).getByRole('alert')).toBeVisible()
  await row.getByRole('button', { name: 'Cancel', exact: true }).click()
  failWrites = false
  await expect(library(page).getByRole('alert')).toHaveCount(0)
  await expect(library(page).getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
  await expect(row.locator('.document-list__open')).toContainText('Rename target')
})

test('retrying a document list conflict uses the refreshed document version', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const id = await page.evaluate(async () => {
    const module = '/src/storage.ts'
    const storage = await import(/* @vite-ignore */ module)
    return (await storage.createWorkspaceDocument('# Rename target', { mode: 'markdown' })).id as string
  })
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  const row = library(page).locator('.document-list > li').filter({ hasText: 'Rename target' })
  await row.locator('summary').click()
  await row.getByRole('button', { name: 'Rename', exact: true }).click()
  const form = library(page).locator('.document-list__rename')
  await form.getByRole('textbox', { name: 'Document name', exact: true }).fill('My renamed target')
  await page.evaluate(async (documentId) => {
    const module = '/src/storage.ts'
    const storage = await import(/* @vite-ignore */ module)
    const draft = await storage.getCurrentDraft(documentId)
    // Change the document after the rename form captured its original version.
    await storage.saveCurrentDraft(draft.content, { ...draft.metadata, name: 'Updated target' }, draft.version, documentId)
  }, id)
  await form.getByRole('button', { name: 'Save name', exact: true }).click()
  await expect(library(page).getByRole('alert')).toContainText('changed in another tab')
  await expect(library(page).locator('.document-list__open').filter({ hasText: 'Updated target' })).toBeVisible()
  await library(page).getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(library(page).getByRole('alert')).toHaveCount(0)
  await expect(library(page).locator('.document-list__open').filter({ hasText: 'My renamed target' })).toBeVisible()
  await expect(form).toHaveCount(0)
})

for (const mobile of [false, true]) {
  test(`shared edits remain in one document on ${mobile ? 'mobile' : 'desktop'}`, async ({ page, context, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    if (mobile) {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.addInitScript(() => localStorage.setItem('markword.preference.locale', 'zh-TW'))
    }
    await page.goto('/')
    const original = '# Shared original'
    await page.locator('.cm-content').fill(original)
    await expect(page.locator('.save-status')).toHaveText(mobile ? '已儲存在本機' : 'Saved locally')
    const draft = await (await request.get('/api/workspace/drafts/current')).json()
    const updated = await request.post('/api/workspace/drafts/current', {
      data: { content: draft.content, metadata: { ...draft.metadata, retainedSetting: true }, expectedVersion: draft.version },
    })
    expect(updated.ok()).toBe(true)
    await page.reload()
    await expect(page.locator('.save-status')).toHaveText(mobile ? '已儲存在本機' : 'Saved locally')
    const other = await context.newPage()
    other.on('pageerror', (error) => errors.push(error.message))
    await other.goto('/')
    await expect(other.locator('.save-status')).toHaveText(mobile ? '已儲存在本機' : 'Saved locally')
    const local = 'Local introduction.\n\n'
    const remote = '\n\nThe other tab added this.'
    await Promise.all([insert(page, local, 'start'), insert(other, remote)])
    await page.locator('.save-trigger').click()
    const merged = local + original + remote
    await expect.poll(() => source(page)).toBe(merged)
    await expect.poll(() => source(other)).toBe(merged)
    await expect(page.locator('.save-status')).toHaveText(mobile ? '已儲存在本機' : 'Saved locally')
    await page.locator('.activity-rail').getByRole('button', { name: mobile ? '文件' : 'Documents', exact: true }).click()
    await expect(library(page)).toBeVisible()
    await expect(library(page).getByRole('alert')).toHaveCount(0)
    await expect(library(page).locator('.document-list__open')).toHaveCount(1)
    await library(page).getByRole('button', { name: mobile ? '關閉文件清單' : 'Close documents', exact: true }).click()
    await expect(page.locator('.document-heading')).toContainText('Shared original')
    await expect(page.locator('.save-status')).toHaveText(mobile ? '已儲存在本機' : 'Saved locally')
    await Promise.all([page.reload(), other.reload()])
    await expect.poll(() => source(page)).toBe(merged)
    await expect.poll(() => source(other)).toBe(merged)
    const drafts = await (await request.get('/api/workspace/drafts')).json()
    expect(drafts).toEqual([expect.objectContaining({ content: merged, metadata: expect.objectContaining({ retainedSetting: true }) })])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(errors).toEqual([])
    await page.screenshot({ path: testInfo.outputPath(`shared-save-${mobile ? 'mobile' : 'desktop'}.png`) })
  })
}
