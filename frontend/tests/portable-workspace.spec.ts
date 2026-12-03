import { expect, test } from './shared-workspace-fixture'
import { strFromU8, unzipSync } from 'fflate'
import type { Download, Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF9sAAAAASUVORK5CYII=', 'base64')
async function downloadBytes(download: Download) {
  const chunks: Buffer[] = []
  for await (const chunk of (await download.createReadStream())!) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}
async function exportProject(page: Page) {
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Project ZIP Document and referenced local assets', exact: true }).click()
  return downloadBytes(await download)
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top) return
    localStorage.setItem('markword.preference.locale', '"en"')
    localStorage.setItem('markword.preference.show-source', 'true')
  })
})

test('document ZIP keeps its organization and editable source when reopened', async ({ page, request }) => {
  const content = '# 工業革命\n\n蒸汽機、工廠與城市化。'
  const metadata = { mode: 'markdown', name: '歷史上課筆記', folder: '歷史/世界史', tags: '課堂, 期末', favorite: true, retainedSetting: 42 }
  expect((await request.post('/api/workspace/drafts/current', { data: { content, metadata, expectedVersion: null } })).ok()).toBe(true)
  await page.goto('/')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const zip = await exportProject(page)
  const entries = unzipSync(zip)
  const manifest = JSON.parse(strFromU8(entries['markword.json']))
  expect(manifest.metadata).toMatchObject(metadata)
  expect(strFromU8(entries[manifest.document])).toBe(content)
  await page.locator('input[type=file]').first().setInputFiles({ name: 'class-notes.zip', mimeType: 'application/zip', buffer: zip })
  await expect(page.locator('.toast')).toHaveText('Opened project class-notes.zip')
  await expect(page.locator('.document-heading')).toContainText('歷史上課筆記')
  const documents = await (await request.get('/api/workspace/drafts')).json()
  const imported = documents.find((entry: { id: string }) => entry.id !== 'current')
  expect(imported.content).toBe(content)
  expect(imported.metadata).toMatchObject(metadata)
  await page.reload()
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  const panel = page.getByRole('complementary', { name: 'Documents', exact: true })
  await panel.getByRole('button', { name: 'Favorites', exact: true }).click()
  await panel.getByRole('button', { name: 'Document filters', exact: true }).click()
  await panel.getByRole('combobox', { name: 'Filter by folder' }).selectOption('歷史/世界史')
  await panel.getByRole('combobox', { name: 'Filter by tag' }).selectOption('期末')
  await page.keyboard.press('Escape')
  await expect(panel.locator('.document-list__open')).toHaveCount(2)
})

test('HTML ZIP includes local images, nested CSS and scripts and survives colliding names on import', async ({ page, context, request }, testInfo) => {
  await page.goto('/')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const created = await page.evaluate(async (bytes) => {
    const module = '/src/assets.ts'
    const { importLocalAssets } = await import(/* @vite-ignore */ module)
    const assets = await importLocalAssets([
      new File([new Uint8Array(bytes)], 'chart.png', { type: 'image/png' }),
      new File(['@import "./colors.css"; figure { background-image:url("./chart.png") } .example::after { content:"url(assets/literal.png)" }'], 'lesson.css', { type: 'text/css' }),
      new File(['h1 { color:rgb(18,104,68) }'], 'colors.css', { type: 'text/css' }),
      new File(['document.getElementById("total").textContent = "42";'], 'lesson.js', { type: 'text/javascript' }),
    ])
    return assets.map((asset: { path: string }) => asset.path)
  }, [...png])
  expect(created).toEqual(['assets/chart.png', 'assets/lesson.css', 'assets/colors.css', 'assets/lesson.js'])
  const inlineScript = '<script>const literal = "assets/leave-this-string.png";</script>'
  const source = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/assets/lesson.css"><script defer src="./assets/lesson.js"></script></head><body><h1>Portable history</h1><figure><img src="/assets/chart.png" srcset="./assets/chart.png 1x, ./assets/chart.png 2x" alt="Chart"></figure><p id="total">0</p>' + inlineScript + '</body></html>'
  const existing = await (await request.get('/api/workspace/drafts/current')).json()
  expect((await request.post('/api/workspace/drafts/current', { data: { content: source, metadata: { mode: 'html', folder: 'History', tags: 'portable', favorite: true }, expectedVersion: existing.version } })).ok()).toBe(true)
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const zip = await exportProject(page)
  const entries = unzipSync(zip)
  const manifest = JSON.parse(strFromU8(entries['markword.json']))
  expect(manifest.assets.map((asset: { path: string }) => asset.path).sort()).toEqual(created.sort())
  expect(Buffer.from(entries['assets/chart.png'])).toEqual(png)
  expect(strFromU8(entries[manifest.document])).toContain('src="./assets/chart.png"')
  expect(strFromU8(entries[manifest.document])).toContain(inlineScript)
  expect(strFromU8(entries['assets/lesson.css'])).toContain('../assets/colors.css')
  expect(strFromU8(entries['assets/lesson.css'])).toContain('content:"url(assets/literal.png)"')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'portable-history.zip', mimeType: 'application/zip', buffer: zip })
  await expect(page.locator('.toast')).toHaveText('Opened project portable-history.zip')
  const frame = page.frameLocator('iframe[title="HTML page preview"]')
  await expect(frame.locator('h1')).toHaveText('Portable history')
  await expect.poll(() => frame.locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1)
  await expect(frame.locator('#total')).toHaveText('42')
  await expect(frame.locator('h1')).toHaveCSS('color', 'rgb(18, 104, 68)')
  const documents = await (await request.get('/api/workspace/drafts')).json()
  const imported = documents.find((entry: { id: string }) => entry.id !== 'current')
  expect(imported.metadata).toMatchObject({ folder: 'History', tags: 'portable', favorite: true })
  expect(imported.content).toContain(inlineScript)
  expect(imported.content).toContain('src="./assets/chart-2.png"')
  expect(imported.content).toContain('src="./assets/lesson-2.js"')
  expect(imported.content).not.toContain('data:text/javascript')
  const assets = await page.evaluate(async () => {
    const module = '/src/storage.ts'
    const { listAssets } = await import(/* @vite-ignore */ module)
    return (await listAssets()).map((asset: { path: string }) => asset.path)
  })
  expect(assets).toContain('assets/chart.png')
  expect(assets).toContain('assets/chart-2.png')
  await page.screenshot({ path: testInfo.outputPath('html-portable-zip.png') })
  await page.reload()
  await expect.poll(() => page.frameLocator('iframe[title="HTML page preview"]').locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: /^Portable HTML/ }).click()
  const standalonePath = testInfo.outputPath('portable-history.html')
  await writeFile(standalonePath, await downloadBytes(await download))
  await context.setOffline(true)
  const standalone = await context.newPage()
  await standalone.goto('file://' + standalonePath)
  await expect(standalone.locator('h1')).toHaveText('Portable history')
  await expect(standalone.locator('h1')).toHaveCSS('color', 'rgb(18, 104, 68)')
  await expect(standalone.locator('#total')).toHaveText('42')
  const decoded = await standalone.locator('img').evaluate(async (element) => {
    const image = element as HTMLImageElement
    await image.decode()
    // A 1-pixel fixture selected as 2x has a rounded naturalWidth of zero.
    const pixels = new Image()
    pixels.src = image.currentSrc
    await pixels.decode()
    return { width: pixels.naturalWidth, embedded: pixels.src.startsWith('data:image/png;base64,') }
  })
  expect(decoded).toEqual({ width: 1, embedded: true })
  await standalone.close()
})

test('HTML archive discovers CSS dependencies without treating literal examples as assets', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const module = '/src/htmlAssets.ts'
    const { referencedHtmlAssetPaths, htmlAssetDependencies, inlineHtmlAssets, rewriteHtmlUrls } = await import(/* @vite-ignore */ module)
    const source = '<p>src="assets/example.png"</p><!-- <img src="assets/comment.png"> --><style>.a { background:url("assets/background.png") } .b::after { content:"url(assets/example.png)" }</style><img src="./assets/photo.png"><script>const example = "<img src=\\"assets/code.png\\">";</script>'
    const direct = [...referencedHtmlAssetPaths(source)]
    const assets = [{ path: 'assets/theme.css', type: 'text/css', blob: new Blob(['@import "colors.css"; a{background:url("image.png")}'], { type: 'text/css' }) }]
    const dependencies = [...await htmlAssetDependencies('<link href="assets/theme.css" rel="stylesheet">', assets)]
    const untouched = await inlineHtmlAssets('<p>Keep formatting</p>\n<script>console.log("unchanged")</script>', [])
    const srcset = '<img srcset="data:image/png;base64,AAAA 1x, ./assets/photo.png 2x">'
    return { direct, dependencies, untouched, srcset, rewrittenSrcset: rewriteHtmlUrls(srcset, (url: string) => url) }
  })
  expect(result.rewrittenSrcset).toBe(result.srcset)
  expect(result.direct.sort()).toEqual(['assets/background.png', 'assets/photo.png'])
  expect(result.dependencies.sort()).toEqual(['assets/theme.css', 'assets/colors.css', 'assets/image.png'].sort())
  expect(result.untouched).toBe('<p>Keep formatting</p>\n<script>console.log("unchanged")</script>')
})

test('all-document ZIP keeps readable folders, assets and links between imported copies', async ({ page, request }) => {
  await page.goto('/')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.evaluate(async (bytes) => {
    const module = '/src/assets.ts'
    const { importLocalAssets } = await import(/* @vite-ignore */ module)
    await importLocalAssets([new File([new Uint8Array(bytes)], 'photo.png', { type: 'image/png' })])
  }, [...png])
  const base = new URL(page.url())
  const noteLink = new URL(base); noteLink.searchParams.set('document', 'current')
  const lessonLink = new URL(base); lessonLink.searchParams.set('document', 'doc-lesson')
  const current = await (await request.get('/api/workspace/drafts/current')).json()
  const markdown = '# Class note\n\n[Open visual lesson](' + lessonLink.href + ')\n\n![Photo](./assets/photo.png)\n\n```text\n' + lessonLink.href + '\n```'
  const html = '<!doctype html><html><body><h1>Visual lesson</h1><p><a href="' + noteLink.href + '">Back to notes</a></p><img src="./assets/photo.png" alt="Lesson photo"></body></html>'
  expect((await request.post('/api/workspace/drafts/current', { data: { content: markdown, metadata: { mode: 'markdown', folder: 'History/Europe', tags: 'exam', favorite: true }, expectedVersion: current.version } })).ok()).toBe(true)
  expect((await request.post('/api/workspace/drafts/doc-lesson', { data: { content: html, metadata: { mode: 'html', folder: 'History', tags: 'visual', favorite: false }, expectedVersion: null } })).ok()).toBe(true)
  const trash = await (await request.post('/api/workspace/drafts/doc-trash', { data: { content: '# Trash item', metadata: { mode: 'markdown' }, expectedVersion: null } })).json()
  expect((await request.post('/api/workspace/drafts/doc-trash/trash', { data: { trashed: true, expectedVersion: trash.version } })).ok()).toBe(true)
  await page.reload()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: /^All documents ZIP/ }).click()
  const bytes = await downloadBytes(await download)
  const files = unzipSync(bytes)
  const manifest = JSON.parse(strFromU8(files['markword-workspace.json']))
  expect(manifest.documents).toHaveLength(2)
  const mdRecord = manifest.documents.find((entry: { id: string }) => entry.id === 'current')
  const htmlRecord = manifest.documents.find((entry: { id: string }) => entry.id === 'doc-lesson')
  expect(mdRecord.path).toBe('docs/History/Europe/Class note.md')
  expect(htmlRecord.path).toBe('docs/History/Visual lesson.html')
  expect(mdRecord.metadata).toMatchObject({ folder: 'History/Europe', tags: 'exam', favorite: true })
  expect(strFromU8(files[mdRecord.path])).toContain('[Open visual lesson](../Visual%20lesson.html)')
  expect(strFromU8(files[mdRecord.path])).toContain('![Photo](../../../assets/photo.png)')
  expect(strFromU8(files[mdRecord.path])).toContain('```text\n' + lessonLink.href + '\n```')
  expect(strFromU8(files[htmlRecord.path])).toContain('href="./Europe/Class%20note.md"')
  expect(strFromU8(files[htmlRecord.path])).toContain('src="data:image/png;base64,')
  expect(Buffer.from(files['assets/photo.png'])).toEqual(png)
  await page.locator('input[type=file]').first().setInputFiles({ name: 'semester.zip', mimeType: 'application/zip', buffer: bytes })
  await expect.poll(async () => (await (await request.get('/api/workspace/drafts')).json()).length).toBe(5)
  const documents = await (await request.get('/api/workspace/drafts')).json()
  const copies = documents.filter((entry: { id: string }) => !['current', 'doc-lesson', 'doc-trash'].includes(entry.id))
  const mdCopy = copies.find((entry: { metadata: { mode: string } }) => entry.metadata.mode === 'markdown')
  const htmlCopy = copies.find((entry: { metadata: { mode: string } }) => entry.metadata.mode === 'html')
  expect(mdCopy.metadata).toMatchObject({ folder: 'History/Europe', tags: 'exam', favorite: true })
  expect(htmlCopy.metadata).toMatchObject({ folder: 'History', tags: 'visual', favorite: false })
  expect(mdCopy.content).toContain('?document=' + htmlCopy.id)
  expect(mdCopy.content).toContain('![Photo](./assets/photo-2.png)')
  expect(mdCopy.content).toContain('```text\n' + lessonLink.href + '\n```')
  expect(htmlCopy.content).toContain('?document=' + mdCopy.id)
  await expect(page.locator('.document-heading')).toContainText('Class note')
  await expect(page.locator('.markdown-body img')).toHaveClass(/is-resolved/)
  await page.locator('.markdown-body a').filter({ hasText: 'Open visual lesson' }).click()
  await expect(page.locator('.document-heading')).toContainText('Visual lesson')
  await expect.poll(() => page.frameLocator('iframe[title="HTML page preview"]').locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1)
  expect(new URL(page.url()).searchParams.get('document')).toBe(htmlCopy.id)
})

test('project ZIP keeps pending text, organization and loaded assets when the workspace server is unavailable', async ({ page, request }) => {
  const content = '# Disconnected note\n\n![Photo](./assets/photo.png)'
  const metadata = { mode: 'markdown', folder: 'History/Archive', tags: 'exam', favorite: true, name: 'Keep this copy' }
  expect((await request.post('/api/workspace/drafts/current', { data: { content, metadata, expectedVersion: null } })).ok()).toBe(true)
  await page.goto('/')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.evaluate(async (bytes) => {
    const module = '/src/assets.ts'
    const { importLocalAssets } = await import(/* @vite-ignore */ module)
    await importLocalAssets([new File([new Uint8Array(bytes)], 'photo.png', { type: 'image/png' })])
  }, [...png])
  await page.reload()
  await expect(page.locator('.markdown-body img')).toHaveClass(/is-resolved/)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.route('**/api/workspace/**', (route) => route.fulfill({ status: 503, json: { detail: 'Workspace is unavailable' } }))
  const pending = content + '\n\nThese edits have not reached the server.'
  await page.locator('.cm-content').fill(pending)
  await expect(page.locator('.save-status')).toHaveText('Could not save. Try again.')
  const zip = await exportProject(page)
  const files = unzipSync(zip)
  const manifest = JSON.parse(strFromU8(files['markword.json']))
  expect(strFromU8(files[manifest.document])).toBe(pending)
  expect(manifest.metadata).toMatchObject(metadata)
  expect(Buffer.from(files['assets/photo.png'])).toEqual(png)
  expect((await (await request.get('/api/workspace/drafts/current')).json()).content).toBe(content)
})
