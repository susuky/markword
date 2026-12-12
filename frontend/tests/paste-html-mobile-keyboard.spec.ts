import { expect, freshTest as test } from './shared-workspace-fixture'

test.use({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true })

test('Paste HTML stays above the software keyboard and opens an editable document', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'More tools', exact: true }).tap()
  await page.getByRole('dialog', { name: 'More tools', exact: true }).getByRole('button', { name: 'Paste HTML', exact: true }).tap()
  const dialog = page.getByRole('dialog', { name: 'Paste HTML', exact: true })
  await dialog.getByRole('textbox', { name: 'HTML source', exact: true }).fill(
    '<!doctype html><html><head><title>Daily plan</title></head><body><h1>Daily plan</h1><p>Ready to edit.</p></body></html>',
  )
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 390 })
    window.visualViewport!.dispatchEvent(new Event('resize'))
  })
  await expect(page.locator('.app-shell')).toHaveAttribute('data-short-viewport', 'true')
  const submit = dialog.getByRole('button', { name: 'Open HTML', exact: true })
  await expect.poll(async () => {
    const bounds = (await submit.boundingBox())!
    return bounds.y + bounds.height
  }).toBeLessThanOrEqual(390)
  expect((await dialog.locator('textarea').boundingBox())!.height).toBeGreaterThanOrEqual(100)
  await page.screenshot({ path: testInfo.outputPath('paste-html-keyboard.png') })
  await submit.tap()
  await expect(dialog).toBeHidden()
  const preview = page.frameLocator('iframe.html-preview-frame')
  await expect(preview.locator('h1')).toHaveText('Daily plan')
  await preview.locator('p [data-markword-edit-text]').fill('Edited after pasting with the keyboard open.')
  await expect(preview.locator('p')).toHaveText('Edited after pasting with the keyboard open.')
})
