import { expect, freshTest as test } from './shared-workspace-fixture'
import type { Page, TestInfo } from '@playwright/test'
import { pathToFileURL } from 'node:url'

const reportScript = `function resetReport() {
  document.getElementById('qty').value = '2';
  document.getElementById('memo').value = 'Original';
  document.getElementById('approved').checked = false;
  document.getElementById('plan').value = 'standard';
  document.getElementById('total').textContent = '250';
}
window.addEventListener('load', resetReport);
document.getElementById('calculate').onclick = () => {
  document.getElementById('total').textContent = String(Number(document.getElementById('qty').value) * 125);
};`
const reportStyle = 'body{font:16px/1.5 system-ui;margin:16px}h1{color:rgb(18,104,68)}label{display:block;margin:12px 0}textarea{display:block;max-width:100%}'
const report = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + reportStyle + '</style></head><body>' +
  '<h1>Initialization report</h1><label>Quantity <input id="qty" type="number" value="2"></label>' +
  '<label>Memo <textarea id="memo">Original</textarea></label><label><input id="approved" type="checkbox"> Approved</label>' +
  '<select id="plan" aria-label="Plan"><option value="standard" selected>Standard</option><option value="express">Express</option></select>' +
  '<button id="calculate">Calculate</button><output id="total">250</output>' +
  '<script>' + reportScript + '</script></body></html>'

const dynamicScript = `window.addEventListener('load', () => {
  const input = document.createElement('input');
  input.id = 'dynamic-qty'; input.type = 'number'; input.value = '3';
  input.setAttribute('aria-label', 'Dynamic quantity');
  document.getElementById('dynamic-fields').append(input);
  document.getElementById('dynamic-total').textContent = '375';
});
document.getElementById('calculate').onclick = () => {
  document.getElementById('dynamic-total').textContent = String(Number(document.getElementById('dynamic-qty').value) * 125);
};`
const dynamicReport = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + reportStyle + '</style></head><body>' +
  '<h1>Dynamic report</h1><div id="dynamic-fields"></div><button id="calculate">Calculate</button><output id="dynamic-total">375</output>' +
  '<script>' + dynamicScript + '</script></body></html>'

const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')
const editor = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')

async function open(page: Page, content: string, title: string) {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name: title + '.html', mimeType: 'text/html', buffer: Buffer.from(content) })
  await expect(editor(page).locator('h1')).toHaveText(title)
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect.poll(() => runtime(page).locator('body').evaluate(element => element.ownerDocument.readyState)).toBe('complete')
}

async function exportHtml(page: Page, testInfo: TestInfo, script: string) {
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill('Download portable HTML')
  const pending = page.waitForEvent('download')
  await page.getByRole('option', { name: /^Download portable HTML(?:\s|$)/ }).click()
  const download = await pending
  const path = testInfo.outputPath('restored-report.html')
  await download.saveAs(path)
  const chunks: Buffer[] = []
  for await (const chunk of (await download.createReadStream())!) chunks.push(Buffer.from(chunk))
  const exported = Buffer.concat(chunks).toString()
  expect(exported).toContain(script)
  expect(exported).toContain('<style>' + reportStyle + '</style>')
  return path
}

async function fillReport(page: Page) {
  const frame = runtime(page)
  await expect(frame.locator('#qty')).toHaveValue('2')
  await frame.locator('#qty').fill('9')
  await frame.locator('#memo').fill('審核後數量九件\n第二行備註')
  await frame.locator('#approved').check()
  await frame.locator('#plan').selectOption('express')
  await frame.locator('#calculate').click()
  await expect(frame.locator('#total')).toHaveText('1125')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
}

for (const width of [1440, 360]) {
  const viewport = { width, height: width === 360 ? 640 : 900 }

  test('saved report state wins over load initialization and stays interactive at ' + width + 'px', async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    await open(page, report, 'Initialization report')
    await fillReport(page)
    const path = await exportHtml(page, testInfo, reportScript)
    const offline = await page.context().newPage()
    try {
      await offline.setViewportSize(viewport)
      await offline.goto(pathToFileURL(path).href)
      await expect(offline.locator('#qty')).toHaveValue('9')
      await expect(offline.locator('#memo')).toHaveValue('審核後數量九件\n第二行備註')
      await expect(offline.locator('#approved')).toBeChecked()
      await expect(offline.locator('#plan')).toHaveValue('express')
      await expect(offline.locator('#total')).toHaveText('1125')
      await expect(offline.locator('h1')).toHaveCSS('color', 'rgb(18, 104, 68)')
      await offline.locator('#qty').fill('10')
      await offline.locator('#calculate').click()
      await expect(offline.locator('#total')).toHaveText('1250')
      await offline.screenshot({ path: testInfo.outputPath('initialized-report-offline-' + width + '.png') })
    } finally { await offline.close() }
    await page.reload()
    await expect(editor(page).locator('#qty')).toHaveValue('9')
    await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(runtime(page).locator('#qty')).toHaveValue('9')
    await expect(runtime(page).locator('#total')).toHaveText('1125')
  })

  test('generated input with an id survives save reload and offline export at ' + width + 'px', async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    await open(page, dynamicReport, 'Dynamic report')
    await expect(runtime(page).locator('#dynamic-qty')).toHaveValue('3')
    await runtime(page).locator('#dynamic-qty').fill('12')
    await runtime(page).locator('#calculate').click()
    await expect(runtime(page).locator('#dynamic-total')).toHaveText('1500')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    await page.reload()
    await expect(editor(page).locator('h1')).toHaveText('Dynamic report')
    await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(runtime(page).locator('#dynamic-qty')).toHaveValue('12')
    await expect(runtime(page).locator('#dynamic-qty')).toHaveCount(1)
    await expect(runtime(page).locator('#dynamic-total')).toHaveText('1500')
    const path = await exportHtml(page, testInfo, dynamicScript)
    const offline = await page.context().newPage()
    try {
      await offline.setViewportSize(viewport)
      await offline.goto(pathToFileURL(path).href)
      await expect(offline.locator('#dynamic-qty')).toHaveValue('12')
      await expect(offline.locator('#dynamic-qty')).toHaveCount(1)
      await expect(offline.locator('#dynamic-total')).toHaveText('1500')
      await offline.locator('#dynamic-qty').fill('13')
      await offline.locator('#calculate').click()
      await expect(offline.locator('#dynamic-total')).toHaveText('1625')
      await offline.screenshot({ path: testInfo.outputPath('generated-input-offline-' + width + '.png') })
    } finally { await offline.close() }
  })

  test('visual edits replace previously saved input state before offline export at ' + width + 'px', async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    await open(page, report, 'Initialization report')
    await fillReport(page)
    await page.getByRole('button', { name: 'Edit page', exact: true }).click()
    await expect(editor(page).locator('#qty')).toHaveValue('9')
    await editor(page).locator('#qty').fill('11')
    await editor(page).locator('#memo').fill('視覺編輯後的新備註')
    await editor(page).locator('#approved').uncheck()
    await editor(page).locator('#plan').selectOption('standard')
    await editor(page).locator('#plan').blur()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    const path = await exportHtml(page, testInfo, reportScript)
    const offline = await page.context().newPage()
    try {
      await offline.setViewportSize(viewport)
      await offline.goto(pathToFileURL(path).href)
      await expect(offline.locator('#qty')).toHaveValue('11')
      await expect(offline.locator('#memo')).toHaveValue('視覺編輯後的新備註')
      await expect(offline.locator('#approved')).not.toBeChecked()
      await expect(offline.locator('#plan')).toHaveValue('standard')
      await offline.locator('#calculate').click()
      await expect(offline.locator('#total')).toHaveText('1375')
      await offline.screenshot({ path: testInfo.outputPath('visual-input-offline-' + width + '.png') })
    } finally { await offline.close() }
    await page.reload()
    await expect(editor(page).locator('#qty')).toHaveValue('11')
    await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(runtime(page).locator('#qty')).toHaveValue('11')
    await expect(runtime(page).locator('#memo')).toHaveValue('視覺編輯後的新備註')
  })
}
