import { expect, freshTest as test } from './shared-workspace-fixture'
import { readFile } from 'node:fs/promises'
import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { type Page, type Download } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'

const origin = 'https://lesson-assets.example.test'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF9sAAAAASUVORK5CYII=', 'base64')
const source = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${origin}/styles/main.css">
<script src="${origin}/scripts/library.js"></script>
</head><body><h1>Remote lesson</h1><p>Revise this lesson.</p>
<img alt="Lesson image" src="${origin}/images/pixel.png">
<div id="poster">Poster</div><output id="result">Waiting</output><output id="module">Waiting</output>
<script>document.getElementById('result').textContent = window.lessonScore(3);</script>
<script type="module" src="${origin}/scripts/main.js"></script></body></html>`
const preview = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')

async function bytes(download: Download) {
  const chunks: Buffer[] = []
  for await (const chunk of (await download.createReadStream())!) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}
async function exportFile(page: Page, name: RegExp) {
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name }).click()
  return bytes(await pending)
}

test('downloaded scripts, nested CSS, fonts and images stay editable and work after offline export', async ({ page, context, browser }, testInfo) => {
  const font = await readFile(new URL('../node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2', import.meta.url))
  const resources: Record<string, { type: string; body: string | Buffer }> = {
    '/scripts/library.js': { type: 'text/javascript', body: 'window.lessonScore = value => String(value * 14);' },
    '/scripts/main.js': { type: 'text/javascript', body: 'import { total } from "./numbers.js"; document.querySelector("#module").textContent = String(total);' },
    '/scripts/numbers.js': { type: 'text/javascript', body: 'export const total = 31;' },
    '/styles/main.css': { type: 'text/css', body: '@import "./nested/palette.css"; @font-face{font-family:Lesson;src:url("../fonts/lesson.woff2")} h1{font-family:Lesson} #poster{background-image:url("../images/pixel.png")}' },
    '/styles/nested/palette.css': { type: 'text/css', body: 'h1{color:rgb(18,104,68)}' },
    '/fonts/lesson.woff2': { type: 'font/woff2', body: font },
    '/images/pixel.png': { type: 'image/png', body: png },
  }
  const requests: Array<{ path: string; cookie?: string; referer?: string }> = []
  await context.addCookies([{ name: 'private-cookie', value: 'not-for-imports', domain: 'lesson-assets.example.test', path: '/', secure: true, sameSite: 'None' }])
  await page.route(origin + '/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    requests.push({ path, cookie: request.headers().cookie, referer: request.headers().referer })
    const resource = resources[path]
    await route.fulfill({ status: resource ? 200 : 404, contentType: resource?.type ?? 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: resource?.body ?? 'missing' })
  })
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Remote lesson.html', mimeType: 'text/html', buffer: Buffer.from(source) })
  await expect(preview(page).locator('#result')).toHaveText('42')
  await expect(preview(page).locator('#module')).toHaveText('31')
  await expect(preview(page).locator('h1')).toHaveCSS('color', 'rgb(18, 104, 68)')
  await expect.poll(() => preview(page).locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
  await expect.poll(() => preview(page).locator('h1').evaluate(() => document.fonts.check('16px Lesson'))).toBe(true)
  expect(requests.map(request => request.path).sort()).toEqual(Object.keys(resources).sort())
  expect(requests.every(request => !request.cookie && !request.referer)).toBe(true)
  await preview(page).locator('p [data-markword-edit-text]').fill('Edited with all resources preserved.')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.unroute(origin + '/**')
  await page.route(origin + '/**', route => route.abort())
  await page.reload()
  await expect(preview(page).locator('p')).toHaveText('Edited with all resources preserved.')
  await expect(preview(page).locator('#result')).toHaveText('42')
  await expect(preview(page).locator('#module')).toHaveText('31')
  const archive = unzipSync(await exportFile(page, /^Project ZIP/))
  const manifest = JSON.parse(strFromU8(archive['markword.json']))
  expect(manifest.assets).toHaveLength(Object.keys(resources).length)
  expect(strFromU8(archive[manifest.document])).not.toContain(origin)
  const portable = await exportFile(page, /^Portable HTML/)
  const file = testInfo.outputPath('remote-lesson-portable.html')
  await writeFile(file, portable)
  const offline = await browser.newContext({ offline: true })
  try {
    const reopened = await offline.newPage()
    await reopened.goto(pathToFileURL(file).href)
    await expect(reopened.locator('h1')).toHaveCSS('color', 'rgb(18, 104, 68)')
    await expect(reopened.locator('#result')).toHaveText('42')
    await expect(reopened.locator('#module')).toHaveText('31')
    await expect(reopened.locator('p')).toHaveText('Edited with all resources preserved.')
    await expect.poll(() => reopened.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
    await reopened.screenshot({ path: testInfo.outputPath('offline-resource-lesson.png') })
  } finally { await offline.close() }
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Portable lesson.html', mimeType: 'text/html', buffer: portable })
  await expect(preview(page).locator('p')).toHaveText('Edited with all resources preserved.')
  await expect(preview(page).locator('#module')).toHaveText('31')
})

test('a failed resource download names the file and keeps the imported page editable', async ({ page }) => {
  await page.route(origin + '/missing.js', route => route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'missing' }))
  await page.goto('/')
  const html = '<!doctype html><html><head><script src="' + origin + '/missing.js"></script></head><body><h1>Keep this page</h1><p>Keep the source.</p></body></html>'
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Missing resource.html', mimeType: 'text/html', buffer: Buffer.from(html) })
  await expect(preview(page).locator('h1')).toHaveText('Keep this page')
  const summary = page.getByRole('complementary', { name: 'Import summary', exact: true })
  if (!await summary.isVisible()) await page.getByRole('button', { name: 'Import summary', exact: true }).click()
  await expect(summary).toContainText(origin + '/missing.js')
  await expect(summary).toContainText('Could not download 1 resources.')
  await page.getByRole('button', { name: 'Close import summary', exact: true }).click()
  await preview(page).locator('p [data-markword-edit-text]').fill('This is still editable.')
  await expect(preview(page).locator('p')).toHaveText('This is still editable.')
  const archive = unzipSync(await exportFile(page, /^Project ZIP/))
  const manifest = JSON.parse(strFromU8(archive['markword.json']))
  expect(strFromU8(archive[manifest.document])).toContain(origin + '/missing.js')
})
