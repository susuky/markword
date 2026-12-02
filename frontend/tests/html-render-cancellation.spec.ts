import { expect, freshTest as test } from './shared-workspace-fixture'

const source = '<!doctype html><html><head><style>body{font:16px sans-serif}section{padding:24px}input{margin:8px}</style></head><body><section id="report"><h1>Daily report</h1><label>Notes <input id="notes" value="Original"></label><label>Done <input id="done" type="checkbox"></label></section><script>document.body.dataset.ready="yes"</script></body></html>'

test('local typing cancels a pending visual render without leaving the page blocked', async ({ page, request }) => {
  await page.addInitScript(() => {
    // Hold completion of background rendering while the visible editor stays usable.
    window.addEventListener('message', event => {
      if (document.documentElement.dataset.pauseHtmlRender !== 'true' || event.data?.channel !== 'markword-html-runtime' || event.data.kind !== 'snapshot') return
      const pending = Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[title="HTML rendering"]'))
      if (!pending.some(frame => frame.contentWindow === event.source)) return
      event.stopImmediatePropagation()
      document.documentElement.dataset.pausedHtmlRender = 'true'
    }, true)
  })
  expect((await request.post('/api/workspace/drafts/current', { data: { content: source, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
  await page.goto('/')
  const frame = page.frameLocator('iframe[title="HTML page preview"]')
  await expect(frame.locator('#notes')).toHaveValue('Original')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await frame.locator('#report').click({ position: { x: 8, y: 8 } })
  const alignment = page.getByRole('complementary', { name: 'Block settings', exact: true }).getByLabel('Alignment', { exact: true })
  await page.evaluate(() => { document.documentElement.dataset.pauseHtmlRender = 'true' })
  try {
    await alignment.selectOption('center')
    await expect(page.locator('html')).toHaveAttribute('data-paused-html-render', 'true')
    await expect(page.locator('.html-rendering')).toBeVisible()
    await frame.locator('#notes').focus()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' updated')
    await expect(frame.locator('#notes')).toHaveValue('Original updated')
    await expect(page.locator('.html-rendering')).toBeHidden()
    await frame.locator('#done').check()
  } finally {
    await page.evaluate(() => { delete document.documentElement.dataset.pauseHtmlRender })
  }
  await alignment.selectOption('right')
  await expect(frame.locator('#report')).toHaveCSS('text-align', 'right')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(frame.locator('#notes')).toHaveValue('Original updated')
  await expect(frame.locator('#done')).toBeChecked()
  await expect(frame.locator('#report')).toHaveCSS('text-align', 'right')
  await expect(page.locator('.html-rendering')).toBeHidden()
})
