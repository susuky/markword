import { freshTest as test, expect } from './shared-workspace-fixture'

test('a floating move handle never blocks a short paragraph at the page edge', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await request.post('/api/workspace/drafts/current', { data: { content: '<!doctype html><html><head><style>body{margin:0}p{margin:0}</style></head><body><p>Start </p></body></html>', metadata: { mode: 'html' }, expectedVersion: null } })
  await page.goto('/')
  const frame = page.frameLocator('iframe[title="HTML page preview"]')
  const text = frame.locator('p [data-markword-edit-text]')
  await text.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('typing')
  await expect(frame.locator('p')).toHaveText('Start typing')
  await text.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' twice')
  await expect(frame.locator('p')).toHaveText('Start typing twice')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
})


test('a 32px inline image remains clickable after nearby writing and can be replaced', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF9sAAAAASUVORK5CYII='
  const content = '<!doctype html><html><head><style>body,p{margin:0}</style></head><body><p>See <img src="data:image/png;base64,' + png + '" width="32" height="32" alt="diagram"> for class.</p></body></html>'
  await request.post('/api/workspace/drafts/current', { data: { content, metadata: { mode: 'html' }, expectedVersion: null } })
  await page.goto('/')
  const frame = page.frameLocator('iframe[title="HTML page preview"]')
  await frame.locator('img').click()
  await expect(page.getByRole('complementary', { name: 'Block settings', exact: true }).getByRole('button', { name: 'Replace image', exact: true })).toBeVisible()
  const text = frame.locator('p > [data-markword-edit-text]').last()
  await text.click()
  await text.press('End')
  await page.keyboard.insertText(' Added note.')
  await expect(frame.locator('p')).toContainText('Added note.')
  await frame.locator('img').click()
  await page.getByLabel('Replace image', { exact: true }).setInputFiles({
    name: 'replacement.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="red"/></svg>'),
  })
  await expect(frame.locator('img')).toHaveAttribute('src', /^data:image\/svg\+xml;base64,/)
  await expect(frame.locator('p')).toContainText('Added note.')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(frame.locator('img')).toHaveAttribute('src', /^data:image\/svg\+xml;base64,/)
})
