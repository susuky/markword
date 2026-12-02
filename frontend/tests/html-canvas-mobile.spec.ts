import { test, expect } from './shared-workspace-fixture'

test('mobile canvas handles appear only in block settings and still move and resize blocks', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const content = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:16px/1.7 system-ui;margin:0;padding:16px}h1{margin:0 0 24px}p{margin:24px 0}</style></head><body><h1>Class notes</h1><p id="first">First paragraph</p><p id="second">Second paragraph</p></body></html>'
  await request.post('/api/workspace/drafts/current', { data: { content, metadata: { mode: 'html' }, expectedVersion: null } })
  await page.goto('/')
  const frame = page.frameLocator('iframe[title="HTML page preview"]')
  const settings = page.getByRole('complementary', { name: 'Block settings', exact: true })
  const move = frame.getByRole('button', { name: 'Move block', exact: true })
  const resize = frame.getByRole('button', { name: 'Resize block', exact: true })
  const openSettings = async () => {
    if (!await settings.isVisible()) await page.getByRole('button', { name: 'Block settings', exact: true }).click()
  }

  await frame.locator('h1 [data-markword-edit-text]').click()
  await expect(move).toBeHidden()
  await expect(resize).toBeHidden()
  await page.screenshot({ path: testInfo.outputPath('mobile-writing-without-handles.png') })

  await frame.locator('#second [data-markword-edit-text]').click()
  await openSettings()
  await expect(move).toBeVisible()
  await expect(resize).toBeVisible()
  let handle = (await move.boundingBox())!
  const target = (await frame.locator('#first').boundingBox())!
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + 2, { steps: 10 })
  await page.mouse.up()
  await expect(frame.locator('body > p').first()).toHaveAttribute('id', 'second')

  await frame.locator('#second [data-markword-edit-text]').click()
  await openSettings()
  await expect(resize).toBeVisible()
  const initialWidth = (await frame.locator('#second').boundingBox())!.width
  handle = (await resize.boundingBox())!
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.width / 2 - 80, handle.y + handle.height / 2, { steps: 10 })
  await page.mouse.up()
  await expect(frame.locator('#second')).toHaveAttribute('style', /width:/)
  expect((await frame.locator('#second').boundingBox())!.width).toBeLessThan(initialWidth - 40)

  await frame.locator('#second [data-markword-edit-text]').click()
  await openSettings()
  await expect(move).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('mobile-settings-with-handles.png') })
  await settings.getByRole('button', { name: 'Close block settings', exact: true }).click()
  await expect(move).toBeHidden()
  await expect(resize).toBeHidden()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(frame.locator('body > p').first()).toHaveAttribute('id', 'second')
  await expect(frame.locator('#second')).toHaveAttribute('style', /width:/)
})
