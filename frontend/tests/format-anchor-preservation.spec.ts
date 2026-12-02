import { expect, freshTest as test } from './shared-workspace-fixture'
import type { Page } from '@playwright/test'
import { pathToFileURL } from 'node:url'

const preview = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')
async function open(page: Page, name: string, content: string) {
  await page.goto('/')
  const previousUrl = page.url()
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: name.endsWith('.md') ? 'text/markdown' : 'text/html', buffer: Buffer.from(content) })
  await expect.poll(() => page.url()).not.toBe(previousUrl)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
}
async function download(page: Page, command: string) {
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill(command)
  const event = page.waitForEvent('download')
  await page.getByRole('option', { name: new RegExp('^' + command + '(?:\\s|$)') }).click()
  return event
}
async function source(page: Page) {
  const result = await download(page, 'Download source')
  const parts: Buffer[] = []
  for await (const part of (await result.createReadStream())!) parts.push(Buffer.from(part))
  return Buffer.concat(parts).toString()
}

const fixture = '<!doctype html><html><body><h1>交付紀錄</h1>' +
  '<p><a href="#actual-cost">跳到金額</a> <a href="#中文記錄">第二筆</a> <a href="#last-cost">第三筆</a> <a href="appendix.html#appendix-cost">附錄</a></p>' +
  '<p>交付說明</p>'.repeat(30) +
  '<h2 id="actual-cost">預算金額</h2><p>合計 1125</p>' +
  '<h2 id="中文記錄">預算金額</h2><p>第二筆金額</p><h2 id="last-cost">預算金額</h2>' +
  '<ol start="7"><li>第七項</li><li>第八項</li></ol><pre><code class="language-python">print(42)</code></pre>' +
  '<a name="legacy-cost"></a><p id="cost-note">金額備註</p>' +
  '<table id="cost-table"><tbody id="table-body"><tr id="cost-row"><td id="cost-cell">1125</td></tr></tbody></table>' +
  '</body></html>'

for (const viewport of [{ width: 1440, height: 900 }, { width: 360, height: 640 }]) {
  test('custom bookmarks survive format roundtrips and offline links at ' + viewport.width + 'px', async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    await open(page, '交付紀錄.html', fixture)
    const documentUrl = page.url()
    const mode = page.getByRole('combobox', { name: 'Document mode', exact: true })
    const ids = ['actual-cost', '中文記錄', 'last-cost', 'legacy-cost', 'cost-note', 'cost-table', 'table-body', 'cost-row', 'cost-cell']
    for (let pass = 0; pass < 2; pass++) {
      await mode.selectOption('markdown')
      await expect(page.locator('.markdown-body h2#actual-cost')).toHaveText('預算金額')
      for (const id of ids) await expect(page.locator('.markdown-body [id="' + id + '"]')).toHaveCount(1)
      await expect(page.locator('.markdown-body h2')).toHaveCount(3)
      const markdown = await source(page)
      expect(markdown).toContain('<a id="actual-cost"></a>')
      expect(markdown).toContain('## 預算金額')
      expect(markdown).toContain('appendix.html#appendix-cost')
      expect(markdown).toContain('7. ')
      expect(markdown).toContain('```python')
      await mode.selectOption('html')
      await expect(preview(page).locator('h2#actual-cost')).toHaveText('預算金額')
      const html = await source(page)
      for (const id of ids) expect(html).toContain('id="' + id + '"')
      expect(html).toContain('href="#actual-cost"')
      expect(html).toContain('href="appendix.html#appendix-cost"')
      expect(page.url()).toBe(documentUrl)
    }
    const portable = await download(page, 'Download portable HTML')
    const portablePath = testInfo.outputPath('anchor-roundtrip-' + viewport.width + '.html')
    await portable.saveAs(portablePath)
    const offline = await page.context().newPage()
    try {
      await offline.setViewportSize(viewport)
      await offline.goto(pathToFileURL(portablePath).href)
      await offline.getByRole('link', { name: '跳到金額', exact: true }).click()
      await expect(offline.locator('h2#actual-cost')).toBeInViewport()
      await expect(offline).toHaveURL(/#actual-cost$/)
      await offline.getByRole('link', { name: '第二筆', exact: true }).click()
      await expect(offline.locator('h2[id="中文記錄"]')).toBeInViewport()
      await offline.screenshot({ path: testInfo.outputPath('anchor-offline-' + viewport.width + '.png') })
    } finally { await offline.close() }
    await page.screenshot({ path: testInfo.outputPath('anchor-editor-' + viewport.width + '.png') })
  })
}

test('explicit anchors reserve identifiers before automatic duplicate heading slugs', async ({ page }) => {
  const markdown = '<a id="budget"></a>\n\n## 明確錨點\n\n## Budget\n\n## Budget\n\n<a id="budget-2"></a>\n\n## 第二明確\n\n<a name="舊書籤"></a>\n\n舊段落'
  await open(page, 'Bookmarks.md', markdown)
  await expect(page.locator('.markdown-body h2')).toHaveCount(4)
  expect(await page.locator('.markdown-body h2').evaluateAll(elements => elements.map(element => element.id))).toEqual(['budget', 'budget-3', 'budget-4', 'budget-2'])
  await expect(page.locator('.markdown-body [id="舊書籤"]')).toHaveCount(1)
  await expect(page.locator('.markdown-body')).not.toContainText('<a')
})
