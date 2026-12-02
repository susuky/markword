import { expect, test } from './shared-workspace-fixture'
import { type Download, type Page } from '@playwright/test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF9sAAAAASUVORK5CYII=', 'base64')
const htmlFile = (html: string, name = 'Notes.html') => ({ name, mimeType: 'text/html', buffer: Buffer.from(html) })
const htmlProject = (html: string, name = 'Notes.html', assets: Record<string, Uint8Array> = {}) => ({ name: 'Notes.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync({ [name]: strToU8(html), ...assets })) })
const htmlPreview = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')
const source = (page: Page) => page.locator('.editor-host .cm-line').allTextContents().then((lines) => lines.join('\n'))

async function bytes(download: Download) {
  const chunks: Buffer[] = []
  for await (const chunk of (await download.createReadStream())!) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

async function exportHtml(page: Page) {
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: /^Portable HTML/ }).click()
  return bytes(await download)
}

async function downloadSource(page: Page) {
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill('Download source')
  const pending = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  return pending
}

async function openDocument(page: Page, name: string) {
  const panel = page.getByRole('complementary', { name: 'Documents', exact: true })
  if (!await panel.isVisible()) await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  await panel.locator('.document-list__open').filter({ has: page.getByText(name, { exact: true }) }).click()
  await expect(page.locator('.document-heading')).toContainText(name)
}

test('HTML projects preserve markup and embedded images, resolve assets, and retain the pre-open draft', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page).toHaveTitle('Markword')
  await page.locator('.cm-content').fill('# Keep my earlier draft')
  const originalHtml = `<!doctype html><html><head><style>body{color:red}</style></head><body>
    <h1>HTML meeting notes</h1><p><strong>重要事項</strong> and <em>review</em> <del>old</del>.</p>
    <blockquote>Keep the date.</blockquote><ul><li><input type="checkbox" checked>Done</li><li><input type="checkbox">Review</li></ul>
    <p><a href="https://example.com/">Reference</a></p><pre><code class="language-js">const value = 1;</code></pre>
    <table><tr><th>Task</th><th>Owner</th></tr><tr><td>Review | approve</td><td>王小明</td></tr></table>
    <img alt="Embedded image" title="Embedded caption" src="data:image/png;base64,${png.toString('base64')}" onload="window.htmlAttack=true">
    <img alt="Project image" src="./assets/chart.png">
    <script>window.htmlAttack=true</script><iframe srcdoc="<script>parent.htmlAttack=true</script>"></iframe>
    <a href="javascript:window.htmlAttack=true">Unsafe link</a>
  </body></html>`
  const file = htmlProject(originalHtml, 'Notes.HTM', { 'assets/chart.png': png })
  await page.locator('input[type=file]').first().setInputFiles(file)
  const frame = htmlPreview(page)
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
  await expect(frame.locator('h1')).toHaveText('HTML meeting notes')
  await expect(frame.locator('strong')).toHaveText('重要事項')
  await expect(frame.locator('em')).toHaveText('review')
  await expect(frame.locator('del')).toHaveText('old')
  await expect(frame.locator('body')).toHaveCSS('color', 'rgb(255, 0, 0)')
  await expect(frame.locator('blockquote')).toContainText('Keep the date.')
  await expect(frame.locator('input[type=checkbox]')).toHaveCount(2)
  await expect(frame.locator('input[type=checkbox]').first()).toBeChecked()
  await expect(frame.locator('table')).toContainText('Review | approve')
  await expect(frame.locator('pre')).toContainText('const value = 1;')
  await expect(frame.locator('img[alt="Embedded image"]')).toHaveAttribute('title', 'Embedded caption')
  for (const image of await frame.locator('img').all()) {
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(1)
  }
  await expect(frame.locator('script, iframe, [onload], a[href^="javascript:"]')).toHaveCount(0)
  expect(await frame.locator('html').evaluate(() => Reflect.get(window, 'htmlAttack'))).toBeUndefined()
  expect(await page.evaluate(() => Reflect.get(window, 'htmlAttack'))).toBeUndefined()
  const saved = await downloadSource(page)
  expect(saved.suggestedFilename()).toBe('Notes.html')
  expect((await bytes(saved)).toString()).toBe(originalHtml)

  const summary = page.getByRole('complementary', { name: 'Import summary', exact: true })
  await page.getByRole('button', { name: 'Import summary', exact: true }).click()
  await expect(summary).toContainText('Notes.HTM')
  await expect(summary).toContainText('The HTML document and its local resources were kept.')
  await expect(summary).toContainText('All referenced local resources are included.')
  await page.screenshot({ path: testInfo.outputPath('html-import-desktop.png') })
  await page.getByRole('button', { name: 'Close import summary', exact: true }).click()
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const pendingProject = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Project ZIP Document and referenced local assets', exact: true }).click()
  const entries = unzipSync(await bytes(await pendingProject))
  const manifest = JSON.parse(strFromU8(entries['markword.json']))
  expect(manifest.mode).toBe('html')
  expect(strFromU8(entries[manifest.document])).toBe(originalHtml)
  expect(Buffer.from(entries['assets/chart.png'])).toEqual(png)

  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(frame.locator('h1')).toHaveText('HTML meeting notes')
  await expect.poll(() => frame.locator('img[alt="Project image"]').evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(1)
  expect((await bytes(await downloadSource(page))).toString()).toBe(originalHtml)
  expect(await page.evaluate(() => Reflect.get(window, 'htmlAttack'))).toBeUndefined()

  await openDocument(page, 'Keep my earlier draft')
  await expect.poll(() => source(page)).toBe('# Keep my earlier draft')
  await page.getByRole('button', { name: 'Revision history', exact: true }).click()
  await expect(page.locator('.revision-list')).toContainText('Pre-open backup')
  await page.getByRole('button', { name: 'Restore this revision', exact: true }).click()
  await expect.poll(() => source(page)).toBe('# Keep my earlier draft')
  await page.keyboard.press('Escape')
  await openDocument(page, 'Notes')
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
  await expect(frame.locator('h1')).toHaveText('HTML meeting notes')
  expect((await bytes(await downloadSource(page))).toString()).toBe(originalHtml)
  expect(errors).toEqual([])
})

test('portable HTML restores exact Markdown, formulas, diagrams, and attachments across browsers sharing an asset library', async ({ page, browser }) => {
  const markdown = '# Round trip\n\n![Photo][picture]\n\n[picture]: ./assets/photo.png "Title"\n\n[Attachment](./assets/notes.txt)\n\n@[audio](./assets/voice.wav)\n\nFormula $x^2$ and a footnote[^photo].\n\n[^photo]: ![Footnote image](./assets/photo.png)\n\n~~~mermaid\nflowchart LR\nA-->B\n~~~~\n\n```html\n</script><script>window.htmlAttack=true</script>\n![literal](./assets/photo.png)\n```\n'
  await page.goto('/')
  await expect(page.locator('.cm-content')).toBeEditable()
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Project.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync({
      'Round trip.md': strToU8(markdown), 'assets/photo.png': png,
      'assets/notes.txt': strToU8('Keep this attachment'), 'assets/voice.wav': strToU8('Audio fixture'),
    })),
  })
  await expect(page.locator('.markdown-body h1')).toHaveText('Round trip')
  const html = await exportHtml(page)
  expect(html.toString()).toContain('id="markword-source"')
  expect(html.toString()).toContain('\\u003c/script>')
  const remapped = (suffix: number) => markdown
    .replace('[picture]: ./assets/photo.png', `[picture]: ./assets/photo-${suffix}.png`)
    .replace('[Attachment](./assets/notes.txt)', `[Attachment](./assets/notes-${suffix}.txt)`)
    .replace('@[audio](./assets/voice.wav)', `@[audio](./assets/voice-${suffix}.wav)`)
    .replace('[^photo]: ![Footnote image](./assets/photo.png)', `[^photo]: ![Footnote image](./assets/photo-${suffix}.png)`)
  const clean = await browser.newContext()
  try {
    const restored = await clean.newPage()
    await restored.goto(page.url())
    await expect(restored.locator('.cm-content')).toBeEditable()
    await restored.locator('input[type=file]').first().setInputFiles({ name: 'Round trip.html', mimeType: 'text/html', buffer: html })
    await expect.poll(() => source(restored)).toBe(remapped(2))
    await expect(restored.getByRole('combobox', { name: 'Document mode' })).toHaveValue('markdown')
    await expect(restored.locator('.markdown-body .katex')).toHaveCount(1)
    await expect(restored.locator('.markdown-body .mermaid-image')).toHaveCount(1)
    await expect(restored.locator('.markdown-body img[data-asset-path]')).toHaveCount(2)
    for (const image of await restored.locator('.markdown-body img[data-asset-path]').all()) await expect(image).toHaveClass(/is-resolved/)
    await expect(restored.locator('.toast')).toContainText('Restored editable content')
    const assets = await restored.evaluate(async () => {
      const module = '/src/storage.ts'
      const { listAssets } = await import(/* @vite-ignore */ module)
      return (await listAssets()).map((asset: { path: string; blob: Blob }) => ({ path: asset.path, size: asset.blob.size }))
    })
    expect(assets.map((asset: { path: string }) => asset.path).sort()).toEqual(['assets/notes-2.txt', 'assets/notes.txt', 'assets/photo-2.png', 'assets/photo.png', 'assets/voice-2.wav', 'assets/voice.wav'])
    expect(await restored.evaluate(() => Reflect.get(window, 'htmlAttack'))).toBeUndefined()
  } finally { await clean.close() }
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Round trip.html', mimeType: 'text/html', buffer: html })
  await expect.poll(() => source(page)).toBe(remapped(3))
  for (const image of await page.locator('.markdown-body img[data-asset-path]').all()) await expect(image).toHaveClass(/is-resolved/)
  await page.getByRole('button', { name: 'Manage local assets', exact: true }).click()
  await expect(page.locator('.asset-item')).toHaveCount(9)
})

for (const mode of ['text', 'mermaid'] as const) {
  test(`portable HTML restores ${mode} mode and unchanged source`, async ({ page }) => {
    await page.goto('/')
    await page.getByRole('combobox', { name: 'Document mode' }).selectOption(mode)
    const content = mode === 'text' ? '# Literal heading\n\n<not-html> **literal**\n' : 'flowchart LR\nA[原始內容]-->B[可繼續編輯]\n'
    await page.locator('.cm-content').fill(content)
    const html = await exportHtml(page)
    await page.getByRole('combobox', { name: 'Document mode' }).selectOption('markdown')
    await page.locator('.cm-content').fill('# Different document')
    await page.locator('input[type=file]').first().setInputFiles({ name: 'Export.html', mimeType: 'text/html', buffer: html })
    await expect.poll(() => source(page)).toBe(content)
    await expect(page.getByRole('combobox', { name: 'Document mode' })).toHaveValue(mode)
  })
}

test('HTML drops select HTML mode in the same workspace and preserve the Markdown document', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  const original = '# Keep this Markdown draft'
  await page.locator('.cm-content').fill(original)
  const html = '<!doctype html><html><head><style>h1{color:rgb(24,72,56)}</style></head><body><h1>Dropped HTML</h1><p>Keep this content.</p><script>window.htmlAttack=true</script></body></html>'
  const transfer = await page.evaluateHandle((html) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([html], 'Dropped.html', { type: 'text/html' }))
    return transfer
  }, html)
  const editor = page.locator('.cm-content')
  const box = (await editor.boundingBox())!
  await editor.dispatchEvent('drop', { dataTransfer: transfer, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 })
  await transfer.dispose()
  await expect(page).toHaveURL(/\/\?document=doc-[^&#]+$/)
  await expect(page).toHaveTitle('Markword')
  await page.getByRole('button', { name: 'Split', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
  await expect(page.locator('.document-heading')).toContainText('Dropped')
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Dropped HTML')
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveCSS('color', 'rgb(24, 72, 56)')
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('script')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'htmlAttack'))).toBeUndefined()
  const download = await downloadSource(page)
  expect(download.suggestedFilename()).toBe('Dropped.html')
  expect((await bytes(download)).toString()).toBe(html)
  await page.reload()
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Dropped HTML')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.screenshot({ path: testInfo.outputPath('html-drop-desktop.png') })
  await openDocument(page, 'Keep this Markdown draft')
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('markdown')
  await expect.poll(() => source(page)).toBe(original)
  expect(errors).toEqual([])
})

test('invalid portable HTML, missing attachments, and oversized files preserve the draft', async ({ page }) => {
  await page.goto('/')
  await page.locator('.cm-content').fill('# Keep this Markdown draft')
  const original = await source(page)
  for (const file of [
    htmlFile('<script type="application/json" id="markword-source">{"version":99,"markdown":"lost","mode":"markdown"}</script>'),
    htmlFile('<script type="application/json" id="markword-source">{"version":1,"markdown":"lost","mode":["markdown"]}</script>'),
    htmlFile('<script type="application/json" id="markword-source">{"version":1,"markdown":"![Missing](./assets/missing.png)","mode":"markdown"}</script>'),
    htmlFile('<h1>Too large</h1>' + ' '.repeat(15 * 1024 * 1024)),
  ]) {
    await page.locator('input[type=file]').first().setInputFiles(file)
    await expect(page.getByRole('button', { name: 'Open document or project', exact: true })).toBeEnabled()
    await expect(page.locator('.toast')).toContainText(file.buffer.length > 15 * 1024 * 1024 ? 'larger than 15 MiB' : 'Your current document is unchanged')
    expect(await source(page)).toBe(original)
  }
})

test('multiple HTML files keep separate documents and pending edits alongside Markdown', async ({ page }) => {
  await page.goto('/')
  const original = '# Keep Markdown too'
  await page.locator('.cm-content').fill(original)
  await page.locator('input[type=file]').first().setInputFiles(htmlFile('<h1>Earlier HTML</h1>', 'Earlier.html'))
  await page.getByRole('button', { name: 'Split', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Document mode' })).toHaveValue('html')
  await page.frameLocator('iframe[title="HTML page preview"]').locator('h1 [contenteditable]').fill('Earlier edited HTML')
  const next = '<h1>Next HTML</h1>'
  await page.locator('input[type=file]').first().setInputFiles(htmlFile(next, 'Next.htm'))
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Next HTML')
  await expect(page).toHaveURL(/\/\?document=doc-[^&#]+$/)
  await openDocument(page, 'Earlier')
  await expect(page.getByRole('combobox', { name: 'Document mode' })).toHaveValue('html')
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Earlier edited HTML')
  await expect(page.locator('.document-list__open')).toHaveCount(3)
  await openDocument(page, 'Keep Markdown too')
  await expect(page.getByRole('combobox', { name: 'Document mode' })).toHaveValue('markdown')
  await expect.poll(() => source(page)).toBe(original)
  await openDocument(page, 'Next')
  await expect(page.getByRole('combobox', { name: 'Document mode' })).toHaveValue('html')
  expect((await bytes(await downloadSource(page))).toString()).toBe(next)
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Document mode' })).toHaveValue('html')
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Next HTML')
  await openDocument(page, 'Earlier')
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Earlier edited HTML')
})

test('HTML opens through the native picker and downloads the original HTML file', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: async (options: unknown) => {
      Reflect.set(window, 'htmlPickerOptions', options)
      return [{ getFile: async () => new File(['<h1>Picked HTML</h1>'], 'Original.html', { type: 'text/html' }) }]
    } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Open document or project', exact: true }).click()
  await expect(page).toHaveURL(/\/\?document=doc-[^&#]+$/)
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Picked HTML')
  expect(await page.evaluate(() => Reflect.get(window, 'htmlPickerOptions').types[0].accept['text/html'])).toEqual(['.html', '.htm'])
  const download = await downloadSource(page)
  expect(download.suggestedFilename()).toBe('Original.html')
  expect((await bytes(download)).toString()).toBe('<h1>Picked HTML</h1>')
})

test('HTML mode stays in the workspace on mobile in Traditional Chinese', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Switch to Traditional Chinese', exact: true }).click()
  await page.locator('input[type=file]').first().setInputFiles(htmlFile('<h1>HTML 匯入示範</h1><p>保留標題、<strong>重要內容</strong>與表格。</p><table><tr><th>項目</th><th>狀態</th></tr><tr><td colspan="2">檢查版面</td></tr></table>', 'Notes.HTM'))
  await expect(page).toHaveURL(/\/\?document=doc-[^&#]+$/)
  await expect(page).toHaveTitle('Markword')
  await expect(page.locator('.document-heading')).toContainText('Notes')
  await page.getByRole('tab', { name: '原始碼', exact: true }).click()
  await expect(page.getByRole('combobox', { name: '文件模式', exact: true })).toHaveValue('html')
  await page.getByRole('tab', { name: '書寫', exact: true }).click()
  await expect(page.frameLocator('iframe[title="HTML 頁面預覽"]').locator('h1')).toHaveText('HTML 匯入示範')
  await expect(page.frameLocator('iframe[title="HTML 頁面預覽"]').locator('td')).toHaveAttribute('colspan', '2')
  await expect(page.locator('.save-status')).toHaveText('已儲存在本機')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('html-import-mobile.png') })
  await page.getByRole('tab', { name: '原始碼', exact: true }).click()
  await expect(page.locator('.cm-content')).toBeVisible()
  await expect(page.locator('.cm-content')).toContainText('HTML 匯入示範')
  expect(errors).toEqual([])
})

test('HTML project import details survive reload and revisions, and conversion reports belong to the Markdown copy', async ({ page }) => {
  await page.goto('/')
  const originalHtml = '<h1>Import review</h1><p style="color:red">Check the appearance.</p><table><tr><td colspan="2">Merged content</td></tr></table><img alt="Chart from the original" src="images/chart.png"><form>Interactive content</form>'
  await page.locator('input[type=file]').first().setInputFiles(htmlProject(originalHtml, 'Review.html'))
  const frame = htmlPreview(page)
  const mode = page.getByRole('combobox', { name: 'Document mode', exact: true })
  await expect(mode).toHaveValue('html')
  await expect(frame.locator('h1')).toHaveText('Import review')
  await expect(frame.locator('p')).toHaveCSS('color', 'rgb(255, 0, 0)')
  await expect(frame.locator('td')).toHaveAttribute('colspan', '2')
  await expect(frame.locator('img')).toHaveAttribute('alt', 'Chart from the original')
  await expect(frame.locator('form')).toHaveText('Interactive content')
  const originalUrl = page.url()
  const summary = page.getByRole('complementary', { name: 'Import summary', exact: true })
  const expectPreservedSummary = async () => {
    await expect(summary).toContainText('Review.html')
    await expect(summary).toContainText('The HTML document and its local resources were kept.')
    await expect(summary).toContainText('1 local resources are missing from this ZIP.')
    await expect(summary.locator('.import-summary__details li')).toHaveText(['images/chart.png'])
  }
  await expectPreservedSummary()
  await expect(page.locator('.toast')).toHaveCount(0)
  await expect(summary).toBeVisible()
  await page.getByRole('button', { name: 'Close import summary', exact: true }).click()
  const trigger = page.getByRole('button', { name: 'Import summary', exact: true })
  await expect(trigger).toBeFocused()
  expect((await bytes(await downloadSource(page))).toString()).toBe(originalHtml)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(mode).toHaveValue('html')
  await expect(frame.locator('td')).toHaveAttribute('colspan', '2')
  await trigger.click()
  await expectPreservedSummary()
  await page.keyboard.press('Escape')

  await page.locator('input[type=file]').first().setInputFiles(htmlFile('<script type="application/json" id="markword-source">{}</script>', 'Invalid.html'))
  await expect(page.locator('.toast')).toContainText('Your current document is unchanged')
  await expect(mode).toHaveValue('html')
  expect((await bytes(await downloadSource(page))).toString()).toBe(originalHtml)
  await trigger.click()
  await expectPreservedSummary()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Revision history', exact: true }).click()
  await page.getByRole('button', { name: 'Create current revision', exact: true }).click()
  await expect(page.locator('.revision-panel__message')).toHaveText('Current revision created')
  await page.keyboard.press('Escape')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Another.md', mimeType: 'text/markdown', buffer: Buffer.from('# Another document') })
  await expect(page.locator('.markdown-body h1')).toHaveText('Another document')
  await expect(trigger).toHaveCount(0)
  await openDocument(page, 'Review')
  await expect(mode).toHaveValue('html')
  await expect(trigger).toBeVisible()
  await frame.locator('h1 [contenteditable]').fill('Edited review')
  await expect(frame.locator('h1')).toHaveText('Edited review')
  await page.getByRole('button', { name: 'Revision history', exact: true }).click()
  await page.locator('.revision-list').getByRole('button', { name: /Manual revision/ }).click()
  await page.getByRole('button', { name: 'Restore this revision', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(frame.locator('h1')).toHaveText('Import review')
  expect((await bytes(await downloadSource(page))).toString()).toBe(originalHtml)
  if (!await summary.isVisible()) await trigger.click()
  await expectPreservedSummary()
  await page.keyboard.press('Escape')

  await mode.selectOption('markdown')
  await expect(page.locator('.app-shell')).toHaveAttribute('data-document-mode', 'markdown')
  await expect(mode).toBeEnabled()
  expect(page.url()).not.toBe(originalUrl)
  await expect(page.locator('.document-heading')).toContainText('Review (Markdown)')
  await expect(page.locator('.markdown-body h1')).toHaveText('Import review')
  await expect(page.locator('.markdown-body')).toContainText('Merged content')
  await expect(page.locator('.markdown-body')).toContainText('Interactive content')
  await expect(summary).toContainText('The file was converted to Markdown.')
  await expect(summary).toContainText('HTML styles stay in the original document. The Markdown copy keeps headings, lists, tables, and emphasis.')
  await expect(summary).toContainText('Interactive HTML stays in the original document. The Markdown copy contains its readable text.')
  await expect(summary).toContainText('Merged cells, diagrams, or embedded content stay in the original HTML document.')
  await page.keyboard.press('Escape')
  await openDocument(page, 'Review')
  await expect(page).toHaveURL(originalUrl)
  await expect(mode).toHaveValue('html')
  await expect(frame.locator('td')).toHaveAttribute('colspan', '2')
  await expect(frame.locator('form')).toHaveText('Interactive content')
  expect((await bytes(await downloadSource(page))).toString()).toBe(originalHtml)
  if (!await summary.isVisible()) await trigger.click()
  await expectPreservedSummary()
})
