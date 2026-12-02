import { expect, freshTest as test } from './shared-workspace-fixture'
import { pathToFileURL } from 'node:url'

const source = `<!doctype html><html><body><h1>Reading progress</h1><ul id="items"><li>
<svg role="img" aria-label="Progress chart" width="100" height="60" viewBox="0 0 100 60"><defs><linearGradient id="tone"><stop stop-color="#315d48"/><stop offset="1" stop-color="#8bc5a5"/></linearGradient></defs><rect x="10" y="10" width="80" height="40" fill="url(#tone)"/></svg>
<math><mfrac><mn>3</mn><mn>4</mn></mfrac></math><span>Original row</span></li></ul>
<button id="add">Add row</button><script>document.getElementById('add').onclick=()=>{const row=document.createElement('li');row.textContent='New row';document.getElementById('items').append(row)};</script></body></html>`

test('dynamic rows preserve existing vector graphics and math on another device and offline', async ({ page, request, browser, baseURL }, testInfo) => {
  expect((await request.post('/api/workspace/drafts/current', { data: { content: source, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
  await page.goto('/')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  const frame = page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe')
  await frame.getByRole('button', { name: 'Add row', exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const otherContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, locale: 'en' })
  try {
    const other = await otherContext.newPage()
    await other.goto(page.url())
    const reopened = other.frameLocator('iframe[title="HTML page preview"]')
    await expect(reopened.locator('#items li')).toHaveCount(2)
    await expect(reopened.getByRole('img', { name: 'Progress chart' })).toBeVisible()
    await expect(reopened.locator('svg rect')).toHaveAttribute('fill', 'url(#tone)')
    await expect(reopened.locator('linearGradient stop')).toHaveCount(2)
    await expect(reopened.locator('math mfrac mn')).toHaveText(['3', '4'])
    await other.screenshot({ path: testInfo.outputPath('saved-graphics-mobile.png') })
    await other.getByRole('button', { name: 'Export', exact: true }).click()
    const pending = other.waitForEvent('download')
    await other.getByRole('button', { name: /^Portable HTML/ }).click()
    const file = testInfo.outputPath('progress.html')
    await (await pending).saveAs(file)
    const offlineContext = await browser.newContext({ offline: true })
    try {
      const offline = await offlineContext.newPage()
      await offline.goto(pathToFileURL(file).href)
      await expect(offline.locator('#items li')).toHaveCount(2)
      await expect(offline.getByRole('img', { name: 'Progress chart' })).toBeVisible()
      await expect(offline.locator('math mfrac mn')).toHaveText(['3', '4'])
      await offline.getByRole('button', { name: 'Add row', exact: true }).click()
      await expect(offline.locator('#items li')).toHaveCount(3)
      await expect(offline.locator('svg rect')).toHaveCount(1)
    } finally { await offlineContext.close() }
  } finally { await otherContext.close() }
})
