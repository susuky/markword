import { expect, freshTest as test } from './shared-workspace-fixture'

test('HTML heading breaks separate words in automatic names and page structure without changing source', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const html = '<!doctype html><html><head><title>Fallback title</title></head><body><main><h1>Good work <em>starts</em><br>on paper</h1><p>Keep the original HTML.</p></main></body></html>'
  await page.goto('/')
  await page.locator('.app-header').getByRole('button', { name: 'Paste HTML', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Paste HTML', exact: true })
  await dialog.getByRole('textbox', { name: 'HTML source', exact: true }).fill(html)
  await dialog.getByRole('button', { name: 'Open HTML', exact: true }).click()
  await expect(page.locator('.document-heading > span').first()).toHaveText('Good work starts on paper')
  const outline = page.getByRole('complementary', { name: 'Page structure', exact: true })
  const heading = outline.getByRole('button', { name: 'Select Heading', exact: true })
  await expect(heading).toHaveAttribute('title', 'Good work starts on paper')
  await outline.getByRole('textbox', { name: 'Find block', exact: true }).fill('starts on paper')
  await expect(heading).toBeVisible()
  await expect(outline.getByRole('button', { name: 'Select Keep the original HTML.', exact: true })).toHaveCount(0)
  const preview = page.frameLocator('iframe[title="HTML page preview"]')
  await expect(preview.locator('h1 br')).toHaveCount(1)
  await expect(preview.locator('h1 em')).toHaveText('starts')
  const id = new URL(page.url()).searchParams.get('document')!
  expect((await (await request.get('/api/workspace/drafts/' + id)).json()).content).toBe(html)

  await page.reload()
  await expect(page.locator('.document-heading > span').first()).toHaveText('Good work starts on paper')
  const library = page.getByRole('complementary', { name: 'Documents', exact: true })
  if (!await library.isVisible()) await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  await expect(library.getByText('Good work starts on paper', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill('Download source')
  const downloading = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  const download = await downloading
  expect(download.suggestedFilename()).toBe('Good work starts on paper.html')
  const chunks: Buffer[] = []
  for await (const chunk of (await download.createReadStream())!) chunks.push(Buffer.from(chunk))
  expect(Buffer.concat(chunks).toString()).toBe(html)
})
