import { expect, test } from './shared-workspace-fixture'
import { type Page } from '@playwright/test'

const source = (page: Page) => page.locator('.editor-host .cm-line').allTextContents().then((lines) => lines.join('\n'))

for (const width of [1280, 360]) {
  test(`the document title renames with the keyboard and preserves pending edits at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 800 })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto('/')
    const original = '# Original heading\n\nOriginal body.'
    await page.locator('.cm-content').fill(original)
    const title = page.locator('button.document-heading')
    await expect(title).toContainText('Original heading')
    await expect(page.locator('.save-status')).toHaveText('Saved locally')

    await title.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Rename document', exact: true })
    const input = dialog.getByRole('textbox', { name: 'Document name', exact: true })
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('Original heading')
    await expect(input).toBeInViewport()
    await expect(dialog.getByRole('button', { name: 'Save name', exact: true })).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath(`title-rename-${width}.png`) })
    await input.fill('   ')
    await expect(dialog.getByRole('button', { name: 'Save name', exact: true })).toBeDisabled()
    await input.press('Enter')
    await expect(dialog).toBeVisible()
    await expect(title).toContainText('Original heading')
    await input.fill('Cancelled name')
    await input.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(title).toBeFocused()
    await expect(title).toContainText('Original heading')

    let releaseSync!: () => void
    const syncGate = new Promise<void>((resolve) => { releaseSync = resolve })
    let syncRequested = false
    await page.route('**/api/workspace/drafts/*/sync', async (route) => {
      syncRequested = true
      await syncGate
      await route.continue()
    })
    const pending = original + '\n\nA final paragraph before renaming.'
    await page.locator('.cm-content').fill(pending)
    await title.click()
    await input.fill('  Research notes  ')
    await input.press('Enter')
    await expect(dialog.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled()
    await expect.poll(() => syncRequested).toBe(true)
    releaseSync()
    await expect(dialog).toBeHidden()
    await expect(title).toContainText('Research notes')
    await expect.poll(() => source(page)).toBe(pending)
    await expect(page.locator('.save-status')).toHaveText('Saved locally')

    await page.reload()
    await expect(title).toContainText('Research notes')
    await expect.poll(() => source(page)).toBe(pending)
    const library = page.getByRole('complementary', { name: 'Documents', exact: true })
    const toggle = page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true })
    await expect(toggle).toBeVisible()
    if (!await library.isVisible()) await toggle.click()
    await expect(library.locator('.document-list__open strong')).toHaveText(['Research notes'])
    expect(errors).toEqual([])
  })
}

test('a failed title rename keeps the entered name and retries without losing the body', async ({ page }) => {
  await page.goto('/')
  const body = '# Retry heading\n\nKeep this body through the failed rename.'
  await page.locator('.cm-content').fill(body)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  let failSync = true
  await page.route('**/api/workspace/drafts/*/sync', async (route) => {
    if (failSync) await route.fulfill({ status: 503, json: { detail: 'Temporarily unavailable' } })
    else await route.continue()
  })
  await page.locator('button.document-heading').click()
  const dialog = page.getByRole('dialog', { name: 'Rename document', exact: true })
  const input = dialog.getByRole('textbox', { name: 'Document name', exact: true })
  await input.fill('Retry name')
  await input.press('Enter')
  await expect(dialog.getByRole('alert')).toContainText('Could not')
  await expect(input).toHaveValue('Retry name')
  await expect(dialog.getByRole('button', { name: 'Save name', exact: true })).toBeEnabled()
  await expect.poll(() => source(page)).toBe(body)

  failSync = false
  await input.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(page.locator('button.document-heading')).toContainText('Retry name')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(page.locator('button.document-heading')).toContainText('Retry name')
  await expect.poll(() => source(page)).toBe(body)
})
