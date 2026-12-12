import { expect, test } from './shared-workspace-fixture'

test('short-phone export keeps common formats visible and preserves download, layout and return', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/')
  await expect(page.locator('.cm-content')).toBeEditable()
  const source = '# Export choices\n\nKeep this editable document.'
  await page.locator('.cm-content').fill(source)
  const trigger = page.getByRole('button', { name: 'Export', exact: true })
  const menu = page.getByRole('dialog', { name: 'Download and export', exact: true })
  await trigger.click()
  await expect(menu.getByText('Layouts apply to HTML and PDF', { exact: true })).toBeInViewport({ ratio: 1 })
  await expect(menu.getByRole('button', { name: /^Portable HTML/ }).getByText('Embeds editable source and local assets')).toBeInViewport({ ratio: 1 })
  for (const format of ['Markdown', 'Portable HTML', 'PDF', 'Word']) {
    const button = menu.getByRole('button', { name: new RegExp('^' + format + '(?: |$)') })
    await expect(button).toBeInViewport({ ratio: 1 })
    const box = (await button.boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
  }
  expect(await menu.evaluate(element => element.scrollTop)).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  const pending = page.waitForEvent('download')
  await menu.getByRole('button', { name: /^Markdown / }).click()
  const download = await pending
  const chunks: Buffer[] = []
  for await (const chunk of (await download.createReadStream())!) chunks.push(Buffer.from(chunk))
  expect(Buffer.concat(chunks).toString()).toBe(source)
  expect(download.suggestedFilename()).toBe('Export choices.md')
  await expect(trigger).toBeFocused()
  await trigger.click()
  await menu.locator('.export-style-picker > summary').click()
  await menu.getByRole('button', { name: /^Editorial / }).click()
  await expect(menu.locator('.export-style-picker > summary')).toContainText('Editorial')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await menu.getByRole('button', { name: 'Export settings and preview', exact: true }).click()
  const preview = page.getByRole('dialog', { name: 'Export settings and preview', exact: true })
  await expect(preview.getByLabel('Document layout', { exact: true })).toHaveValue('Editorial')
  await expect(page.frameLocator('iframe[title="Export appearance"]').locator('h1')).toHaveText('Export choices')
  await page.keyboard.press('Escape')
  await expect(preview).toBeHidden()
  await expect(trigger).toBeFocused()
  expect((await page.locator('.cm-line').allTextContents()).join('\n')).toBe(source)
})
