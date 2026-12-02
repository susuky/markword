import { expect, test } from './shared-workspace-fixture'
import { type Download, type Page } from '@playwright/test'
import { strToU8, zipSync } from 'fflate'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF9sAAAAASUVORK5CYII=', 'base64')
const htmlFile = (html: string, name = 'Notes.html') => ({ name, mimeType: 'text/html', buffer: Buffer.from(html) })
const htmlProject = (html: string, name = 'Notes.html') => ({ name: 'Notes.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync({ [name]: strToU8(html) })) })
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

test('HTML projects convert content and embedded images without executing markup, and retain the pre-open draft', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page).toHaveTitle('Markword')
  await page.locator('.cm-content').fill('# Keep my earlier draft')
  const file = htmlProject(`<!doctype html><html><head><style>body{color:red}</style></head><body>
    <h1>HTML meeting notes</h1><p><strong>重要事項</strong> and <em>review</em> <del>old</del>.</p>
    <blockquote>Keep the date.</blockquote><ul><li><input type="checkbox" checked>Done</li><li><input type="checkbox">Review</li></ul>
    <p><a href="https://example.com/">Reference</a></p><pre><code class="language-js">const value = 1;</code></pre>
    <table><tr><th>Task</th><th>Owner</th></tr><tr><td>Review | approve</td><td>王小明</td></tr></table>
    <img alt="Embedded image" title="Embedded caption" src="data:image/png;base64,${png.toString('base64')}" onload="window.htmlAttack=true">
    <script>window.htmlAttack=true</script><iframe srcdoc="<script>parent.htmlAttack=true</script>"></iframe>
    <a href="javascript:window.htmlAttack=true">Unsafe link</a>
  </body></html>`, 'Notes.HTM')
  await page.locator('input[type=file]').first().setInputFiles(file)
  await expect(page.locator('.markdown-body h1')).toHaveText('HTML meeting notes')
  await expect(page.locator('.markdown-body strong')).toHaveText('重要事項')
  await expect(page.locator('.markdown-body em')).toHaveText('review')
  await expect(page.locator('.markdown-body s')).toHaveText('old')
  await expect(page.locator('.markdown-body blockquote')).toContainText('Keep the date.')
  await expect(page.locator('.markdown-body input[type=checkbox]')).toHaveCount(2)
  await expect(page.locator('.markdown-body input[type=checkbox]').first()).toBeChecked()
  await expect(page.locator('.markdown-body table')).toContainText('Review | approve')
  await expect(page.locator('.markdown-body pre')).toContainText('const value = 1;')
  await expect(page.locator('.markdown-body img')).toHaveClass(/is-resolved/)
  await expect(page.locator('.markdown-body img')).toHaveAttribute('title', 'Embedded caption')
  await expect.poll(() => page.locator('.markdown-body img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1)
  expect(await source(page)).not.toMatch(/htmlAttack|<script|javascript:|onload=/)
  expect(await page.evaluate(() => Reflect.get(window, 'htmlAttack'))).toBeUndefined()
  const summary = page.getByRole('complementary', { name: 'Import summary', exact: true })
  await expect(summary).toContainText('Page layout and styles do not carry over to Markdown')
  await expect(summary).toContainText('Interactive sections not imported: 1')
  await expect(page.locator('.toast')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('html-import-desktop.png') })
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  await page.locator('.document-list__open').filter({ has: page.getByText('Keep my earlier draft', { exact: true }) }).click()
  await expect.poll(() => source(page)).toBe('# Keep my earlier draft')
  await page.getByRole('button', { name: 'Revision history', exact: true }).click()
  await expect(page.locator('.revision-list')).toContainText('Pre-open backup')
  await page.getByRole('button', { name: 'Restore this revision', exact: true }).click()
  await expect(page.locator('.editor-host .cm-content')).toHaveText('# Keep my earlier draft')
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

test('HTML project import details survive reload and follow the imported document', async ({ page }) => {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles(htmlProject('<h1>Import review</h1><p style="color:red">Check the appearance.</p><table><tr><td colspan="2">Merged content</td></tr></table><img alt="Chart from the original" src="images/chart.png"><form>Interactive content</form>', 'Review.html'))
  const summary = page.getByRole('complementary', { name: 'Import summary', exact: true })
  await expect(summary).toContainText('Review.html')
  await expect(summary).toContainText('Merged table cells: 1')
  await expect(summary).toContainText('Images with missing or relative paths: 1')
  await expect(summary).toContainText('Chart from the original')
  await expect(summary).toContainText('Interactive sections not imported: 1')
  await expect(page.locator('.toast')).toHaveCount(0)
  await expect(summary).toBeVisible()
  await page.getByRole('button', { name: 'Close import summary', exact: true }).click()
  const trigger = page.getByRole('button', { name: 'Import summary', exact: true })
  await expect(trigger).toBeFocused()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await trigger.click()
  await expect(summary).toContainText('Chart from the original')
  await page.keyboard.press('Escape')

  await page.locator('input[type=file]').first().setInputFiles(htmlFile('<script type="application/json" id="markword-source">{}</script>', 'Invalid.html'))
  await expect(page.locator('.toast')).toContainText('Your current document is unchanged')
  await trigger.click()
  await expect(summary).toContainText('Review.html')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Revision history', exact: true }).click()
  await page.getByRole('button', { name: 'Create current revision', exact: true }).click()
  await expect(page.locator('.revision-panel__message')).toHaveText('Current revision created')
  await page.keyboard.press('Escape')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Another.md', mimeType: 'text/markdown', buffer: Buffer.from('# Another document') })
  await expect(page.locator('.markdown-body h1')).toHaveText('Another document')
  await expect(trigger).toHaveCount(0)
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  await page.locator('.document-list__open').filter({ has: page.getByText('Import review', { exact: true }) }).click()
  await expect(trigger).toBeVisible()
  await page.locator('.cm-content').fill('# Edited review')
  await page.getByRole('button', { name: 'Revision history', exact: true }).click()
  await page.getByRole('button', { name: 'Restore this revision', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.markdown-body h1')).toHaveText('Import review')
  if (!await summary.isVisible()) await trigger.click()
  await expect(summary).toContainText('Review.html')
})
