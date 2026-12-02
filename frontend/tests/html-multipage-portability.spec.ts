import { expect, freshTest as test } from './shared-workspace-fixture'
import type { Download, Page } from '@playwright/test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="green"/></svg>'
const simple = {
  'index.html': '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><h1>專案交付報告</h1><a href="assets/appendix.html#detail">開啟附錄</a></body></html>',
  'assets/appendix.html': '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="appendix.css"></head><body><h1>附錄：精確金額</h1><p id="detail">1125</p><img src="appendix.svg" alt="Evidence chart"><a href="../index.html">回首頁</a></body></html>',
  'assets/appendix.css': 'h1{color:rgb(18,104,68)}',
  'assets/appendix.svg': svg,
}
const archive = (entries: Record<string, string>, name = 'multipage.zip') => ({
  name, mimeType: 'application/zip', buffer: Buffer.from(zipSync(Object.fromEntries(Object.entries(entries).map(([path, text]) => [path, strToU8(text)])))),
})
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
async function importFile(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  const before = new URL(page.url()).searchParams.get('document')
  await page.locator('input[type=file]').first().setInputFiles(file)
  await expect.poll(() => new URL(page.url()).searchParams.get('document')).not.toBe(before)
  await expect(preview(page).locator('h1')).toHaveText('專案交付報告')
  const close = page.getByRole('button', { name: 'Close import summary', exact: true })
  if (await close.isVisible()) await close.click()
}
async function extract(data: Buffer, directory: string) {
  const files = unzipSync(data)
  for (const [name, content] of Object.entries(files)) {
    const path = join(directory, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
  return { files, manifest: JSON.parse(strFromU8(files['markword.json'])) }
}
async function expectAppendix(page: Page) {
  await expect(page.locator('h1')).toHaveText('附錄：精確金額')
  await expect(page.locator('#detail')).toHaveText('1125')
  await expect(page.locator('h1')).toHaveCSS('color', 'rgb(18, 104, 68)')
  await expect.poll(() => page.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(120)
}

for (const [device, viewport, hasTouch] of [
  ['desktop', { width: 1440, height: 900 }, false],
  ['mobile', { width: 360, height: 640 }, true],
] as const) {
  test.describe(device + ' multipage export', () => {
    test.use({ viewport, hasTouch, isMobile: hasTouch })
    test('ZIP and portable HTML keep appendix styles, SVG and links through offline reopening', async ({ page, browser }, testInfo) => {
      await page.goto('/')
      await importFile(page, archive(simple))
      const zipped = await exportFile(page, /^Project ZIP Document and referenced local assets$/)
      const output = testInfo.outputPath('project')
      const { files, manifest } = await extract(zipped, output)
      expect(Object.keys(files)).toEqual(expect.arrayContaining(['index.html', 'assets/appendix.html', 'assets/appendix.css', 'assets/appendix.svg']))
      expect(manifest.document).toBe('index.html')
      const portable = await exportFile(page, /^Portable HTML/)
      const portablePath = testInfo.outputPath('portable.html')
      await writeFile(portablePath, portable)
      const offline = await browser.newContext({ offline: true, viewport, hasTouch, isMobile: hasTouch })
      try {
        const reopened = await offline.newPage()
        for (const [name, path] of [['project', join(output, manifest.document)], ['portable', portablePath]]) {
          await reopened.goto(pathToFileURL(path).href)
          await reopened.getByRole('link', { name: '開啟附錄', exact: true }).click()
          await expectAppendix(reopened)
          await expect(reopened).toHaveURL(/#detail$/)
          await reopened.screenshot({ path: testInfo.outputPath(device + '-' + name + '-appendix.png') })
          await reopened.getByRole('link', { name: '回首頁', exact: true }).click()
          await expect(reopened.locator('h1')).toHaveText('專案交付報告')
        }
      } finally { await offline.close() }
      await importFile(page, { name: 'reopened.zip', mimeType: 'application/zip', buffer: zipped })
      const second = await extract(await exportFile(page, /^Project ZIP Document and referenced local assets$/), testInfo.outputPath('reopened-project'))
      for (const name of ['appendix.html', 'appendix.css', 'appendix.svg']) {
        const asset = second.manifest.assets.find((entry: { name: string }) => entry.name === name)
        expect(asset).toBeTruthy()
        expect(second.files[asset.path]).toBeTruthy()
      }
    })
  })
}

test('nested HTML pages remap colliding resources and keep recursive links, fragments and ZIP query suffixes', async ({ page, browser }, testInfo) => {
  const nested = {
    'index.html': '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>專案交付報告</h1><a href="pages/appendix.html">開啟附錄</a></body></html>',
    'pages/appendix.html': '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="../theme/appendix.css"></head><body><h1>附錄：精確金額</h1><p id="detail">1125</p><img src="../images/appendix.svg" alt="Evidence chart"><a href="../more/notes.html?edition=final#amount">詳細附註</a><a href="../index.html#start">回首頁</a><script src="../code/appendix.js"></script><output id="runs">0</output></body></html>',
    'more/notes.html': '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="../theme/appendix.css"></head><body><h1>金額附註</h1><p id="amount">1125</p><a href="../pages/appendix.html#detail">回附錄</a></body></html>',
    'theme/appendix.css': '@import "./colors.css"; img{width:120px;height:40px}',
    'theme/colors.css': 'h1{color:rgb(18,104,68)}',
    'images/appendix.svg': svg,
    'code/appendix.js': 'document.addEventListener("DOMContentLoaded",()=>document.querySelector("#runs").textContent="1");',
  }
  await page.goto('/')
  await importFile(page, archive(nested))
  await importFile(page, archive(nested, 'collision.zip'))
  const result = await extract(await exportFile(page, /^Project ZIP Document and referenced local assets$/), testInfo.outputPath('nested'))
  for (const name of ['appendix.html', 'notes.html', 'appendix.css', 'colors.css', 'appendix.svg', 'appendix.js']) {
    expect(result.manifest.assets.find((entry: { name: string }) => entry.name === name), name).toBeTruthy()
  }
  const appendix = result.manifest.assets.find((entry: { name: string }) => entry.name === 'appendix.html')
  const html = strFromU8(result.files[appendix.path])
  expect(html).toContain('?edition=final#amount')
  expect(html).toContain('../index.html#start')
  expect(appendix.path).toMatch(/-2\.html$/)

  const portablePath = testInfo.outputPath('nested-portable.html')
  await writeFile(portablePath, await exportFile(page, /^Portable HTML/))
  const offline = await browser.newContext({ offline: true })
  try {
    const reopened = await offline.newPage()
    for (const [kind, path] of [['zip', join(testInfo.outputPath('nested'), result.manifest.document)], ['portable', portablePath]]) {
      await reopened.goto(pathToFileURL(path).href)
      await reopened.getByRole('link', { name: '開啟附錄', exact: true }).click()
      await expectAppendix(reopened)
      await expect(reopened.locator('#runs')).toHaveText('1')
      await reopened.getByRole('link', { name: '詳細附註', exact: true }).click()
      await expect(reopened.locator('h1')).toHaveText('金額附註')
      await expect(reopened.locator('#amount')).toHaveText('1125')
      await expect(reopened.locator('h1')).toHaveCSS('color', 'rgb(18, 104, 68)')
      await expect(reopened).toHaveURL(/#amount$/)
      if (kind === 'zip') expect(new URL(reopened.url()).search).toBe('?edition=final')
      await reopened.getByRole('link', { name: '回附錄', exact: true }).click()
      await expectAppendix(reopened)
    }
  } finally { await offline.close() }
})
