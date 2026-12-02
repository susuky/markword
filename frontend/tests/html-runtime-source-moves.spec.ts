import { expect, freshTest as test } from './shared-workspace-fixture'
import type { Page } from '@playwright/test'
import { pathToFileURL } from 'node:url'

const initialization = 'window.addEventListener("load",()=>{const input=document.querySelector("[data-report-quantity]");if(input)input.value="2"});'
const report = '<!doctype html><html><head><meta charset="utf-8"><script>' + initialization + '</script></head><body><h1>Movable report input</h1><input type="number" aria-label="Quantity" data-report-quantity value="2"></body></html>'
const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')
const preview = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')

async function download(page: Page, command: string) {
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill(command)
  const pending = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  return pending
}
async function source(page: Page) {
  const file = await download(page, 'Download source')
  const chunks: Buffer[] = []
  for await (const chunk of (await file.createReadStream())!) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString()
}
async function saveInput(page: Page) {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'movable-report.html', mimeType: 'text/html', buffer: Buffer.from(report) })
  await expect(preview(page).locator('h1')).toHaveText('Movable report input')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).getByLabel('Quantity', { exact: true })).toHaveValue('2')
  await runtime(page).getByLabel('Quantity', { exact: true }).fill('9')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.getByRole('button', { name: 'Edit page', exact: true }).click()
  await expect(preview(page).getByLabel('Quantity', { exact: true })).toHaveValue('9')
}
async function editSource(page: Page, html: string) {
  const split = page.getByRole('button', { name: 'Split', exact: true })
  if (await split.isVisible()) await split.click()
  await page.locator('.cm-content').fill(html)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
}

test('a saved input without an id keeps its value when paragraphs are inserted and its source is moved', async ({ page, browser }, testInfo) => {
  await saveInput(page)
  await editSource(page, (await source(page)).replace('<body>', '<body><p>A new paragraph before the input</p>'))
  await page.reload()
  await expect(preview(page).getByLabel('Quantity', { exact: true })).toHaveValue('9')
  await editSource(page, (await source(page)).replace(/<input\b[^>]*>/, '<section><p>Moved controls</p>$&</section>'))
  await page.reload()
  await expect(preview(page).locator('section').getByLabel('Quantity', { exact: true })).toHaveValue('9')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).getByLabel('Quantity', { exact: true })).toHaveValue('9')
  const file = await download(page, 'Download portable HTML')
  const path = testInfo.outputPath('moved-input.html')
  await file.saveAs(path)
  const offline = await browser.newContext({ offline: true })
  try {
    const reopened = await offline.newPage()
    await reopened.goto(pathToFileURL(path).href)
    await expect(reopened.locator('section').getByLabel('Quantity', { exact: true })).toHaveValue('9')
  } finally { await offline.close() }
})

test('deleting a saved input and adding a new field never revives the deleted value', async ({ page, browser }, testInfo) => {
  await saveInput(page)
  const replaced = (await source(page)).replace(/<input\b[^>]*>/, '<input id="replacement" type="text" aria-label="Quantity" value="fresh">')
  await editSource(page, replaced)
  await page.reload()
  await expect(preview(page).locator('#replacement')).toHaveValue('fresh')
  const file = await download(page, 'Download portable HTML')
  const path = testInfo.outputPath('replaced-input.html')
  await file.saveAs(path)
  const offline = await browser.newContext({ offline: true })
  try {
    const reopened = await offline.newPage()
    await reopened.goto(pathToFileURL(path).href)
    await expect(reopened.locator('#replacement')).toHaveValue('fresh')
    await expect(reopened.locator('input')).toHaveCount(1)
  } finally { await offline.close() }
})
