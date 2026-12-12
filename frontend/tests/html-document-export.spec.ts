import { type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { freshTest as test, expect } from './shared-workspace-fixture'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAYCAIAAAAzn+mLAAAAOElEQVR4nO3OoRHAIAAAMWCI7ohn/6uveUlFMkHmc/b4k3U78CVUhIpQESpCRagIFaEiVISKUHkBObkBI2NRdj8AAAAASUVORK5CYII=', 'base64')
const source = `<!doctype html><html><head><title>HTML report</title><link rel="stylesheet" href="styles/report.css"></head><body>
<main><section><h1>HTML report</h1><div><p>Before <strong>bold text</strong> after.</p>
<ul><li>Parent<ul><li>Nested item</li></ul></li></ul>
<table><tr><th>Item</th><th>Value</th></tr><tr><td>Result</td><td>42</td></tr></table>
<img src="assets/photo.png" alt="Local photo">
<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" aria-label="Progress"><rect width="75" height="40" fill="#167469"/></svg>
<canvas id="plot" width="80" height="40"></canvas>
<label>Quantity <input id="qty" type="number" value="2"></label>
<textarea id="memo">Original note</textarea>
<input id="password" type="password" value="private-export-password">
<select id="plan"><option value="standard">Standard</option><option value="express">Express</option></select>
<button id="calculate">Calculate</button><output id="total">250</output><output id="runs">0</output>
<details><summary>More</summary><p>Folded content</p></details>
</div></section></main>
<script>
const context = document.querySelector('#plot').getContext('2d');context.fillStyle='#ad1539';context.fillRect(0,0,80,40);
let runs=0;document.querySelector('#calculate').onclick=()=>{
 document.querySelector('#total').textContent=String(Number(document.querySelector('#qty').value)*125);
 document.querySelector('#runs').textContent=String(++runs);
};
</script></body></html>`

const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')
async function openReport(page: Page) {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'HTML report.zip', mimeType: 'application/zip',
    buffer: Buffer.from(zipSync({
      'report.html': strToU8(source),
      'assets/photo.png': png,
      'styles/report.css': strToU8('body{font:16px sans-serif}h1{color:rgb(173,21,57)}'),
    })),
  })
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('HTML report')
}

test('HTML exports capture the current interaction, inline local assets and keep SVG and canvas', async ({ page }) => {
  const requests: Record<string, unknown>[] = []
  await page.route('**/api/export/*', async route => {
    requests.push(route.request().postDataJSON())
    await route.fulfill({ body: 'Export download fixture' })
  })
  await openReport(page)
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  const frame = runtime(page)
  await frame.locator('#qty').fill('19')
  await frame.locator('#plan').selectOption('express')
  await frame.locator('#memo').fill('Latest note')
  await frame.locator('#calculate').click()
  await frame.locator('#calculate').click()
  await expect(frame.locator('#runs')).toHaveText('2')
  await expect(frame.locator('#memo')).toHaveValue('Latest note')

  for (const format of ['PDF', 'Word']) {
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    const pending = page.waitForEvent('download')
    await page.getByRole('button', { name: format, exact: true }).click()
    expect((await pending).suggestedFilename()).toMatch(new RegExp('\\.' + (format === 'PDF' ? 'pdf' : 'docx') + '$'))
  }

  expect(requests).toHaveLength(2)
  for (const request of requests) {
    expect(request.markdown).toBeUndefined()
    const snapshot = String(request.html)
    expect(snapshot).not.toContain('private-export-password')
    const content = await page.evaluate(html => {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      return {
        qty: doc.querySelector('#qty')?.textContent,
        memo: doc.querySelector('#memo')?.textContent,
        password: doc.querySelector('#password')?.textContent,
        plan: doc.querySelector('#plan')?.textContent,
        total: doc.querySelector('#total')?.textContent,
        runs: doc.querySelector('#runs')?.textContent,
        photo: doc.querySelector('img[alt="Local photo"]')?.getAttribute('src'),
        plot: doc.querySelector('#plot')?.getAttribute('src'),
        svg: doc.querySelectorAll('svg').length,
        table: doc.querySelector('table')?.textContent,
        nested: doc.querySelector('li li')?.textContent,
        styles: doc.querySelector('style')?.textContent,
        detailsOpen: doc.querySelector('details')?.hasAttribute('open'),
      }
    }, snapshot)
    expect(content).toMatchObject({ qty: '19', memo: 'Latest note', plan: 'Express', total: '2375', runs: '2', svg: 1, nested: 'Nested item', detailsOpen: true })
    expect(content.password).toBe('•'.repeat('private-export-password'.length))
    expect(content.photo).toBe('data:image/png;base64,' + png.toString('base64'))
    expect(content.plot).toMatch(/^data:image\/png;base64,/)
    expect(content.styles).toContain('rgb(173,21,57)')
    expect(content.table).toContain('Result42')
    expect(snapshot).not.toMatch(/<script|data-markword-(?:edit|runtime|source)-/)
  }
  await expect(frame.locator('#runs')).toHaveText('2')
  await frame.locator('#calculate').click()
  await expect(frame.locator('#runs')).toHaveText('3')
  await expect(frame.locator('#memo')).toHaveValue('Latest note')
})

for (const width of [1440, 390]) {
  test('rapid report edits survive saving and reopening on another device at ' + width + 'px', async ({ page, browser }) => {
    await page.setViewportSize({ width, height: 900 })
    await openReport(page)
    await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    const frame = runtime(page)
    for (let edit = 1; edit <= 5; edit++) {
      await frame.locator('#qty').fill(String(10 + edit))
      await frame.locator('#plan').selectOption(edit % 2 ? 'express' : 'standard')
      await frame.locator('#memo').fill('第 ' + edit + ' 次備註：保留最新內容\nNext line')
      await frame.locator('#calculate').click()
      await expect(frame.locator('#total')).toHaveText(String((10 + edit) * 125))
      await expect(frame.locator('#runs')).toHaveText(String(edit))
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page.locator('.save-status')).toHaveText('Saved locally')
      await expect(frame.locator('#memo')).toHaveValue('第 ' + edit + ' 次備註：保留最新內容\nNext line')
      await expect(frame.locator('#runs')).toHaveText(String(edit))
    }

    const other = await browser.newContext({ viewport: { width: width === 1440 ? 390 : 1440, height: 900 }, locale: 'en' })
    try {
      const reopened = await other.newPage()
      await reopened.goto(page.url())
      await expect(reopened.frameLocator('iframe[title="HTML page preview"]').locator('#memo')).toHaveValue('第 5 次備註：保留最新內容\nNext line')
      await reopened.getByRole('button', { name: 'Interactive preview', exact: true }).click()
      await expect(runtime(reopened).locator('#memo')).toHaveValue('第 5 次備註：保留最新內容\nNext line')
      await expect(runtime(reopened).locator('#qty')).toHaveValue('15')
      await expect(runtime(reopened).locator('#plan')).toHaveValue('express')
      await expect(runtime(reopened).locator('#total')).toHaveText('1875')
      await expect(runtime(reopened).locator('h1')).toHaveCSS('color', 'rgb(173, 21, 57)')
    } finally { await other.close() }
  })
}

test('HTML settings preview uses the same page content and export settings', async ({ page }) => {
  let payload: Record<string, unknown> | undefined
  await page.route('**/api/export/pdf', async route => {
    payload = route.request().postDataJSON()
    await route.fulfill({ body: 'PDF fixture' })
  })
  await openReport(page)
  const editable = page.frameLocator('iframe[title="HTML page preview"]')
  await editable.locator('h1 [contenteditable]').first().fill('Edited report')
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await expect(page.getByText('Embeds local images, styles and scripts', { exact: true })).toBeVisible()
  await expect(page.getByText('Layouts apply to HTML and PDF', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: /^Export settings and preview/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Export settings and preview', exact: true })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('Document layout', { exact: true })).toHaveCount(0)
  await dialog.getByLabel('Paper size', { exact: true }).selectOption('Letter')
  await dialog.getByLabel('Page margin (mm)', { exact: true }).press('Home')
  await dialog.getByLabel('Page margin (mm)', { exact: true }).press('ArrowRight')
  await dialog.getByLabel('Body font size (px)', { exact: true }).press('End')
  const preview = page.frameLocator('iframe[title="Export appearance"]')
  await expect(preview.locator('h1')).toHaveText('Edited report')
  await expect(preview.locator('h1')).toHaveCSS('color', 'rgb(173, 21, 57)')
  await expect(preview.locator('body')).toHaveCSS('font-size', '24px')
  await expect(preview.locator('svg')).toHaveCount(1)
  await expect.poll(() => preview.locator('style[data-markword-export-page]').textContent()).toContain('@page{size:Letter;margin:11mm}')
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name: 'PDF', exact: true }).click()
  await pending
  expect(payload).toMatchObject({ page_size: 'Letter', margin_mm: 11, font_size: 24 })
  expect(String(payload?.html)).toContain('Edited report')
  await expect(editable.locator('h1')).toHaveText('Edited report')
})

test('edited HTML downloads through the real PDF and Word workers', async ({ page }, testInfo) => {
  const edited = '完成編輯：正體中文與 English。'
  const document = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>匯出筆記</title>
<style>body{font-family:"Noto Sans CJK TC",sans-serif;line-height:1.7;color:#263c36}h1{color:#167469}table{border-collapse:collapse;width:100%}th,td{border:1px solid #99aca4;padding:8px;text-align:left}th{background:#edf5f1}</style></head><body>
<main><section><h1>匯出筆記</h1><div><p id="paragraph">原始段落。</p>
<h2>資料表</h2><ul><li>閱讀章節<ul><li>整理重點</li></ul></li></ul>
<table><tr><th>項目</th><th>狀態</th></tr><tr><td>閱讀筆記</td><td>完成</td></tr></table>
<p><img src="data:image/png;base64,${png.toString('base64')}" alt="筆記圖片"></p>
<figure><svg xmlns="http://www.w3.org/2000/svg" width="240" height="90" viewBox="0 0 240 90" aria-label="閱讀進度">
<rect x="0" y="6" width="190" height="28" fill="#167469"/><rect x="0" y="46" width="130" height="28" fill="#87b9a7"/>
</svg><figcaption>閱讀進度</figcaption></figure>
</div></section></main></body></html>`
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({
    name: '匯出筆記.html', mimeType: 'text/html', buffer: Buffer.from(document),
  })
  const preview = page.frameLocator('iframe[title="HTML page preview"]')
  await expect(preview.locator('h1')).toHaveText('匯出筆記')
  await preview.locator('#paragraph').fill(edited)
  await expect(preview.locator('#paragraph')).toHaveText(edited)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')

  for (const format of ['PDF', 'Word']) {
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    const pending = page.waitForEvent('download')
    await page.getByRole('button', { name: format, exact: true }).click()
    const download = await pending
    const extension = format === 'PDF' ? 'pdf' : 'docx'
    const path = testInfo.outputPath('html-real-export.' + extension)
    await download.saveAs(path)
    expect(download.suggestedFilename()).toBe('匯出筆記.' + extension)
    if (format === 'PDF') {
      const text = execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' })
      expect(text).toContain(edited)
      expect(text).toContain('匯出筆記')
      expect(text).toContain('閱讀筆記')
      expect(text).toContain('整理重點')
      expect(readFileSync(path).includes(Buffer.from('/Subtype /Image'))).toBe(true)
    } else {
      const entries = unzipSync(readFileSync(path))
      const xml = strFromU8(entries['word/document.xml'])
      expect(xml).toContain(edited)
      expect(xml).toContain('匯出筆記')
      expect(xml).toContain('閱讀筆記')
      expect(xml).toContain('整理重點')
      expect(xml).toContain('<w:tbl>')
      expect(Object.keys(entries).filter(name => name.startsWith('word/media/'))).toHaveLength(2)
    }
  }
  await expect(preview.locator('#paragraph')).toHaveText(edited)
})
