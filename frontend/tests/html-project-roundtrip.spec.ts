import { expect, freshTest as test } from './shared-workspace-fixture'
import type { Download, Page } from '@playwright/test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF9sAAAAASUVORK5CYII=', 'base64')
const main = `import { total } from "./data.js";
let runs = 0;
const run = () => {
  document.getElementById("result").textContent = "Total: " + total;
  document.getElementById("runs").textContent = String(++runs);
};
document.getElementById("recalculate").addEventListener("click", run);
run();`
const entries = {
  'index.html': strToU8(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local project report</title><link rel="stylesheet" href="styles/theme.css"></head><body><main><h1>Local project report</h1><p id="result">Loading report</p><button id="recalculate">Refresh report</button><output id="runs"></output><img src="images/chart.png" alt="Report chart"></main><script type="module" src="assets/main.js"></script></body></html>`),
  'assets/main.js': strToU8(main),
  'assets/data.js': strToU8('import { subtotal } from "./numbers/units.js"; export const total = subtotal * 2;'),
  'assets/numbers/units.js': strToU8('export const subtotal = 420;'),
  'styles/theme.css': strToU8('@import "./nested/colors.css"; body { margin:24px; font:18px/1.5 system-ui; } main { max-width:640px; } img { width:24px; height:24px; }'),
  'styles/nested/colors.css': strToU8('h1 { color:rgb(18,104,68); }'),
  'images/chart.png': new Uint8Array(png),
}
const file = (files: Record<string, Uint8Array>, name = 'local-report.zip') => ({
  name, mimeType: 'application/zip', buffer: Buffer.from(zipSync(files)),
})
const preview = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')
const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]')
  .frameLocator('iframe[title="HTML runtime document"]')

async function downloadBytes(download: Download) {
  const chunks: Buffer[] = []
  for await (const chunk of (await download.createReadStream())!) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}
async function exportFile(page: Page, name: RegExp) {
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name }).click()
  return downloadBytes(await pending)
}
async function openArchive(page: Page, archive = file(entries)) {
  const previousDocument = new URL(page.url()).searchParams.get('document')
  await page.locator('input[type=file]').first().setInputFiles(archive)
  await expect.poll(() => new URL(page.url()).searchParams.get('document')).not.toBe(previousDocument)
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
  await expect(preview(page).locator('#result')).toHaveText('Total: 840')
  await expect(preview(page).locator('h1')).toHaveCSS('color', 'rgb(18, 104, 68)')
  await expect.poll(() => preview(page).locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
}
async function refreshReport(page: Page, heading: string, savedRuns = 1) {
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).locator('h1')).toHaveText(heading)
  await expect(runtime(page).locator('#runs')).toHaveText(String(savedRuns))
  await runtime(page).getByRole('button', { name: 'Refresh report', exact: true }).click()
  await expect(runtime(page).locator('#runs')).toHaveText('2')
  await expect(runtime(page).locator('#result')).toHaveText('Total: 840')
  await page.getByRole('button', { name: 'Edit page', exact: true }).click()
  await expect(page.locator('iframe[title="HTML page preview"]')).toBeVisible()
}
async function editHeading(page: Page, title: string) {
  const text = preview(page).locator('h1 [data-markword-edit-text]')
  await text.fill(title)
  await text.blur()
  await expect(preview(page).locator('h1')).toHaveText(title)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
}

for (const [device, viewport, hasTouch] of [
  ['desktop', { width: 1440, height: 900 }, false],
  ['mobile', { width: 360, height: 640 }, true],
] as const) {
  test.describe(device + ' HTML project portability', () => {
    test.use({ viewport, hasTouch, isMobile: hasTouch })
    test('generic HTML ZIP keeps its modules, styles and editable report through export and offline reopening', async ({ page, browser }, testInfo) => {
      test.setTimeout(90_000)
      await page.goto('/')
      await openArchive(page)
      const summary = page.getByRole('complementary', { name: 'Import summary', exact: true })
      if (await summary.isVisible()) {
        await expect(summary).not.toContainText('converted to Markdown')
        await page.getByRole('button', { name: 'Close import summary', exact: true }).click()
      }
      const title = device + ' reviewed local report'
      await editHeading(page, title)
      await refreshReport(page, title)
      await page.screenshot({ path: testInfo.outputPath(device + '-project-edited.png') })

      const project = await exportFile(page, /^Project ZIP Document and referenced local assets$/)
      const exported = unzipSync(project)
      const manifest = JSON.parse(strFromU8(exported['markword.json']))
      expect(manifest.mode).toBe('html')
      expect(manifest.document).toMatch(/\.html$/)
      expect(strFromU8(exported[manifest.document])).toContain(title)
      expect(strFromU8(exported[manifest.document])).toMatch(/<script\b/)
      for (const name of ['main.js', 'data.js', 'units.js', 'theme.css', 'colors.css', 'chart.png']) {
        const asset = manifest.assets.find((entry: { name: string }) => entry.name === name)
        expect(asset, name + ' remains in the project ZIP').toBeTruthy()
        expect(exported[asset.path], name + ' has export bytes').toBeTruthy()
      }
      const data = manifest.assets.find((entry: { name: string }) => entry.name === 'data.js')
      expect(strFromU8(exported[data.path])).toContain('export const total')

      await openArchive(page, { name: 'reopened-report.zip', mimeType: 'application/zip', buffer: project })
      await expect(preview(page).locator('h1')).toHaveText(title)
      await refreshReport(page, title, 2)

      const portable = await exportFile(page, /^Portable HTML/)
      const path = testInfo.outputPath(device + '-portable-report.html')
      await writeFile(path, portable)
      const offline = await browser.newContext({ offline: true, viewport, hasTouch, isMobile: hasTouch })
      try {
        const reopened = await offline.newPage()
        await reopened.goto(pathToFileURL(path).href)
        await expect(reopened.locator('h1')).toHaveText(title)
        await expect(reopened.locator('#result')).toHaveText('Total: 840')
        await expect(reopened.locator('h1')).toHaveCSS('color', 'rgb(18, 104, 68)')
        await expect.poll(() => reopened.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
        await reopened.getByRole('button', { name: 'Refresh report', exact: true }).click()
        await expect(reopened.locator('#runs')).toHaveText('2')
        await reopened.screenshot({ path: testInfo.outputPath(device + '-offline-report.png') })
      } finally { await offline.close() }

      const beforePortable = new URL(page.url()).searchParams.get('document')
      await page.locator('input[type=file]').first().setInputFiles({ name: 'reopened-portable.html', mimeType: 'text/html', buffer: portable })
      await expect.poll(() => new URL(page.url()).searchParams.get('document')).not.toBe(beforePortable)
      await expect(preview(page).locator('#result')).toHaveText('Total: 840')
      await editHeading(page, title + ' edited again')
      await refreshReport(page, title + ' edited again', 2)
      await page.reload()
      await expect(preview(page).locator('h1')).toHaveText(title + ' edited again')
      await expect(preview(page).locator('#result')).toHaveText('Total: 840')
    })
  })
}

test('imported project modules run inside the existing parent, storage and network isolation', async ({ page }) => {
  const network: string[] = []
  await page.route('https://zip-escape.invalid/**', async route => {
    network.push(route.request().url())
    await route.abort()
  })
  const probes = `
const results = {};
try { top.document.body.dataset.zipEscaped = "yes"; results.parent = "escaped"; } catch { results.parent = "blocked"; }
try { top.localStorage.setItem("zip-storage", "escaped"); results.parentStorage = "escaped"; } catch { results.parentStorage = "blocked"; }
try { localStorage.setItem("zip-storage", "escaped"); results.storage = "escaped"; } catch { results.storage = "blocked"; }
const show = () => document.getElementById("probes").textContent = JSON.stringify(results);
fetch("https://zip-escape.invalid/fetch").then(() => { results.network = "escaped"; show(); }).catch(() => { results.network = "blocked"; show(); });
show();
document.getElementById("escape").addEventListener("click", () => { try { top.location.href = "https://zip-escape.invalid/navigation"; } catch { results.navigation = "blocked"; show(); } });
document.getElementById("navigate-self").addEventListener("click", () => { location.assign("https://zip-escape.invalid/self"); });
`
  const archive = { ...entries, 'assets/main.js': strToU8(main + probes) }
  archive['index.html'] = strToU8(strFromU8(entries['index.html']).replace('</main>', '<output id="probes"></output><button id="escape">Navigate parent</button><button id="navigate-self">Navigate self</button><script src="https://zip-escape.invalid/external.js"></script></main>'))
  await page.goto('/')
  await page.evaluate(() => localStorage.setItem('zip-storage', 'original'))
  await openArchive(page, file(archive, 'isolated-report.zip'))
  const summary = page.getByRole('complementary', { name: 'Import summary', exact: true })
  if (!await summary.isVisible()) await page.getByRole('button', { name: 'Import summary', exact: true }).click()
  await expect(summary).toContainText('This ZIP uses external scripts. Include local copies to run them in the isolated preview.')
  await page.getByRole('button', { name: 'Close import summary', exact: true }).click()
  const originalURL = page.url()
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(page.locator('iframe[title="Interactive HTML preview"]')).toHaveAttribute('sandbox', 'allow-scripts')
  const outer = page.frameLocator('iframe[title="Interactive HTML preview"]')
  await expect(outer.locator('iframe[title="HTML runtime document"]')).toHaveAttribute('sandbox', 'allow-scripts')
  await expect.poll(async () => JSON.parse(await runtime(page).locator('#probes').innerText())).toEqual({
    parent: 'blocked', parentStorage: 'blocked', storage: 'blocked', network: 'blocked',
  })
  await runtime(page).getByRole('button', { name: 'Navigate parent', exact: true }).click()
  await expect.poll(async () => JSON.parse(await runtime(page).locator('#probes').innerText()).navigation).toBe('blocked')
  await runtime(page).getByRole('button', { name: 'Navigate self', exact: true }).click()
  await expect(runtime(page).locator('#result')).toHaveText('Total: 840')
  await runtime(page).getByRole('button', { name: 'Refresh report', exact: true }).click()
  await expect(runtime(page).locator('#result')).toHaveText('Total: 840')
  await expect(page).toHaveURL(originalURL)
  await expect(page.locator('body')).not.toHaveAttribute('data-zip-escaped')
  expect(await page.evaluate(() => localStorage.getItem('zip-storage'))).toBe('original')
  expect(network).toEqual([])
})

test('a missing module dependency is named while the original HTML remains editable', async ({ page }) => {
  const incomplete = Object.fromEntries(Object.entries(entries).filter(([name]) => name !== 'assets/data.js'))
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles(file(incomplete, 'incomplete-report.zip'))
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
  await expect(preview(page).locator('h1')).toHaveText('Local project report')
  const summary = page.getByRole('complementary', { name: 'Import summary', exact: true })
  if (!await summary.isVisible()) await page.getByRole('button', { name: 'Import summary', exact: true }).click()
  await expect(summary).toContainText('data.js')
  await expect(summary).not.toContainText('No conversion warnings were detected.')
  await expect(summary).not.toContainText('converted to Markdown')
  await page.getByRole('button', { name: 'Close import summary', exact: true }).click()
  await editHeading(page, 'Report with a missing data module')
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill('Download source')
  const pending = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  const saved = (await downloadBytes(await pending)).toString()
  expect(saved).toContain('Report with a missing data module')
  expect(saved).toContain('type="module"')
  expect(saved).toContain('main.js')
})

test('an HTML import map keeps its named module through ZIP and portable HTML round trips', async ({ page, browser }, testInfo) => {
  const module = 'export const total = 840;'
  const archive = file({
    'index.html': strToU8(`<!doctype html><html><head><meta charset="utf-8"><script type="importmap">{"imports":{"report":"./assets/report.js"}}</script></head><body><h1>Import map report</h1><p id="result">Loading report</p><script type="module">import { total } from 'report'; document.querySelector('#result').textContent = 'Total: ' + total;</script></body></html>`),
    'assets/report.js': strToU8(module),
  }, 'named-module-report.zip')
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles(archive)
  await expect(preview(page).locator('#result')).toHaveText('Total: 840')
  const summary = page.getByRole('complementary', { name: 'Import summary', exact: true })
  if (!await summary.isVisible()) await page.getByRole('button', { name: 'Import summary', exact: true }).click()
  await expect(summary).toContainText('The HTML document and its local resources were kept.')
  await expect(summary).not.toContainText('missing from this ZIP')
  await page.getByRole('button', { name: 'Close import summary', exact: true }).click()

  const project = await exportFile(page, /^Project ZIP Document and referenced local assets$/)
  const zipped = unzipSync(project)
  const manifest = JSON.parse(strFromU8(zipped['markword.json']))
  const asset = manifest.assets.find((entry: { name: string }) => entry.name === 'report.js')
  expect(asset).toBeTruthy()
  expect(strFromU8(zipped[asset.path])).toBe(module)
  const beforeZip = new URL(page.url()).searchParams.get('document')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'named-module-reopened.zip', mimeType: 'application/zip', buffer: project })
  await expect.poll(() => new URL(page.url()).searchParams.get('document')).not.toBe(beforeZip)
  await expect(preview(page).locator('#result')).toHaveText('Total: 840')

  const portable = await exportFile(page, /^Portable HTML/)
  const path = testInfo.outputPath('import-map-portable.html')
  await writeFile(path, portable)
  const offline = await browser.newContext({ offline: true })
  try {
    const reopened = await offline.newPage()
    await reopened.goto(pathToFileURL(path).href)
    await expect(reopened.locator('#result')).toHaveText('Total: 840')
  } finally { await offline.close() }
  const beforeHtml = new URL(page.url()).searchParams.get('document')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'named-module-portable.html', mimeType: 'text/html', buffer: portable })
  await expect.poll(() => new URL(page.url()).searchParams.get('document')).not.toBe(beforeHtml)
  await expect(preview(page).locator('#result')).toHaveText('Total: 840')
  await editHeading(page, 'Named module edited after reopening')
  await page.reload()
  await expect(preview(page).locator('h1')).toHaveText('Named module edited after reopening')
  await expect(preview(page).locator('#result')).toHaveText('Total: 840')
})

test('a deferred script between paragraphs keeps edits mapped to the original paragraph', async ({ page, browser }, testInfo) => {
  const script = 'document.querySelector("#first").textContent = "First rendered";'
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles(file({
    'index.html': strToU8('<!doctype html><html><head><meta charset="utf-8"></head><body><p id="first">First</p><script defer src="assets/lesson.js"></script><p id="after">After</p></body></html>'),
    'assets/lesson.js': strToU8(script),
  }, 'deferred-paragraphs.zip'))
  await expect(preview(page).locator('#first')).toHaveText('First rendered')
  const text = preview(page).locator('#after [data-markword-edit-text]')
  await text.fill('After edited')
  await text.blur()
  await expect(preview(page).locator('#after')).toHaveText('After edited')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')

  const project = await exportFile(page, /^Project ZIP Document and referenced local assets$/)
  const zipped = unzipSync(project)
  const manifest = JSON.parse(strFromU8(zipped['markword.json']))
  const source = strFromU8(zipped[manifest.document])
  const original = await page.evaluate(html => {
    const document = new DOMParser().parseFromString(html, 'text/html')
    return {
      first: document.querySelector('#first')?.textContent,
      after: document.querySelector('#after')?.textContent,
      script: document.querySelector('script[defer]')?.getAttribute('src'),
    }
  }, source)
  expect(original).toEqual({ first: 'First', after: 'After edited', script: './assets/lesson.js' })
  const asset = manifest.assets.find((entry: { name: string }) => entry.name === 'lesson.js')
  expect(asset).toBeTruthy()
  expect(strFromU8(zipped[asset.path])).toBe(script)
  await page.reload()
  await expect(preview(page).locator('#first')).toHaveText('First rendered')
  await expect(preview(page).locator('#after')).toHaveText('After edited')

  const portable = await exportFile(page, /^Portable HTML/)
  const path = testInfo.outputPath('deferred-paragraphs-portable.html')
  await writeFile(path, portable)
  const offline = await browser.newContext({ offline: true })
  try {
    const reopened = await offline.newPage()
    await reopened.goto(pathToFileURL(path).href)
    await expect(reopened.locator('#first')).toHaveText('First rendered')
    await expect(reopened.locator('#after')).toHaveText('After edited')
  } finally { await offline.close() }
})

test('cyclic project modules execute their entry once and remain usable in portable HTML', async ({ page, browser }, testInfo) => {
  const entry = `import { readTotal } from "./data.js";
export function base() { return 420; }
document.querySelector("#runs").textContent = String(Number(document.querySelector("#runs").textContent) + 1);
document.querySelector("#result").textContent = String(readTotal());`
  const data = 'import { base } from "./main.js"; export function readTotal() { return base() * 2; }'
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles(file({
    'index.html': strToU8('<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Cyclic report</h1><p id="result">Loading</p><output id="runs">0</output><script type="module" src="assets/main.js"></script></body></html>'),
    'assets/main.js': strToU8(entry),
    'assets/data.js': strToU8(data),
  }, 'cyclic-report.zip'))
  await expect(preview(page).locator('#result')).toHaveText('840')
  await expect(preview(page).locator('#runs')).toHaveText('1')
  const portable = await exportFile(page, /^Portable HTML/)
  const path = testInfo.outputPath('cyclic-report-portable.html')
  await writeFile(path, portable)
  const offline = await browser.newContext({ offline: true })
  try {
    const reopened = await offline.newPage()
    await reopened.goto(pathToFileURL(path).href)
    await expect(reopened.locator('#result')).toHaveText('840')
    await expect(reopened.locator('#runs')).toHaveText('1')
  } finally { await offline.close() }
})
