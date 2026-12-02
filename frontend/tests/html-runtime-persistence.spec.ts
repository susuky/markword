import { type Page } from '@playwright/test'
import { freshTest as test, expect } from './shared-workspace-fixture'

const source = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>
<h1>Saved report</h1>
<label>Quantity <input id="qty" type="number" value="2"></label>
<label>Memo <textarea id="memo">Original</textarea></label>
<label><input id="approved" type="checkbox" checked> Approved</label>
<select id="plan" aria-label="Plan"><option value="standard" selected>Standard</option><option value="express">Express</option></select>
<label><input id="first" name="choice" type="radio" checked> First</label>
<label><input id="second" name="choice" type="radio"> Second</label>
<button id="calc">Calculate</button><output id="total">250</output><output id="runs">0</output>
<style>body{font:16px sans-serif}label{display:block;margin:10px 0}</style>
<script>document.querySelector('#plan').prepend(document.querySelector('#plan').lastElementChild);let runs=0; document.getElementById('calc').onclick=()=>{
document.getElementById('total').textContent=String(Number(document.getElementById('qty').value)*125);
document.getElementById('runs').textContent=String(++runs);};</script>
</body></html>`

const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')
async function open(page: Page) {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Saved report.html', mimeType: 'text/html', buffer: Buffer.from(source) })
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Saved report')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).locator('#qty')).toHaveValue('2')
}
async function downloadedSource(page: Page) {
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill('Download source')
  const pending = page.waitForEvent('download')
  await page.getByRole('option', { name: /^Download source(?:\s|$)/ }).click()
  const download = await pending
  const chunks: Buffer[] = []
  for await (const chunk of (await download.createReadStream())!) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString()
}

test('interactive sandbox opens and keeps its running script across saves', async ({ page }) => {
  await open(page)
  const frame = runtime(page)
  await frame.locator('#qty').fill('8')
  await frame.locator('#calc').click()
  await expect(frame.locator('#total')).toHaveText('1000')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await frame.locator('#calc').click()
  await expect(frame.locator('#runs')).toHaveText('2')
  await expect(frame.locator('#qty')).toHaveValue('8')
})

for (const width of [1440, 360]) {
  test(`interactive values save while keeping the running page at width ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 360 ? 640 : 900 })
    await open(page)
    const frame = runtime(page)
    await frame.locator('#qty').fill('')
    await frame.locator('#qty').pressSequentially('19', { delay: 150 })
    await expect(frame.locator('#qty')).toBeFocused()
    await frame.locator('#memo').fill('審核後數量十九件\n第二行')
    await frame.locator('#approved').uncheck()
    await frame.locator('#plan').selectOption('express')
    await frame.locator('#second').check()
    await frame.locator('#calc').click()
    await expect(frame.locator('#total')).toHaveText('2375')
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    await frame.locator('#calc').click()
    await expect(frame.locator('#runs')).toHaveText('2')

    // Export directly after changing a control: it must flush the sandbox,
    // including false/empty values, instead of reading the last React render.
    await frame.locator('#memo').fill('')
    const saved = await downloadedSource(page)
    const values = await page.evaluate(html => {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      return {
        qty: (doc.querySelector('#qty') as HTMLInputElement).value,
        memo: (doc.querySelector('#memo') as HTMLTextAreaElement).value,
        approved: (doc.querySelector('#approved') as HTMLInputElement).checked,
        first: (doc.querySelector('#first') as HTMLInputElement).checked,
        second: (doc.querySelector('#second') as HTMLInputElement).checked,
        plan: (doc.querySelector('#plan') as HTMLSelectElement).value,
        total: doc.querySelector('#total')!.textContent,
        runs: doc.querySelector('#runs')!.textContent,
      }
    }, saved)
    expect(values).toEqual({ qty: '19', memo: '', approved: false, first: false, second: true, plan: 'express', total: '2375', runs: '2' })
    expect(saved).toContain("let runs=0; document.getElementById('calc').onclick=")
    expect(saved).toContain('<style>body{font:16px sans-serif}')
    const transientMetadata = await page.evaluate(html => {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      return {
        attributes: Array.from(doc.querySelectorAll('*')).flatMap(element =>
          element.getAttributeNames().filter(name => /^data-markword-(?:source|runtime|edit)-/.test(name))),
        csp: doc.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]').length,
      }
    }, saved)
    expect(transientMetadata).toEqual({ attributes: [], csp: 0 })
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.reload()
    const editable = page.frameLocator('iframe[title="HTML page preview"]')
    await expect(editable.locator('#qty')).toHaveValue('19')
    await expect(editable.locator('#memo')).toHaveValue('')
    await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(runtime(page).locator('#total')).toHaveText('2375')
    await expect(runtime(page).locator('#plan')).toHaveValue('express')
    await expect(runtime(page).locator('#approved')).not.toBeChecked()
    await expect(runtime(page).locator('#second')).toBeChecked()
    await runtime(page).locator('#qty').fill('20')
    await runtime(page).locator('#calc').click()
    await expect(runtime(page).locator('#total')).toHaveText('2500')
  })
}


for (const action of ['import', 'new document'] as const) {
  test('flushing initial runtime state allows ' + action, async ({ page }) => {
    await open(page)
    const previous = page.url()
    if (action === 'import') {
      await page.locator('input[type=file]').first().setInputFiles({ name: 'Next note.md', mimeType: 'text/markdown', buffer: Buffer.from('# Next note\nSaved after report') })
      await expect(page.locator('.document-heading')).toContainText('Next note')
    } else {
      await page.locator('.activity-rail').getByRole('button', { name: 'New document', exact: true }).click()
    }
    await expect.poll(() => page.url()).not.toBe(previous)
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
  })
}

for (const width of [1440, 360]) {
  test(`switching to interactions during an editing render stays usable at width ${width}`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: width === 360 ? 640 : 900 })
    let releaseImage!: () => void
    const imageReady = new Promise<void>(resolve => { releaseImage = resolve })
    await page.route('https://reports.example.test/slow.svg', async route => {
      await imageReady
      await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>' })
    })
    await request.post('/api/workspace/drafts/current', { data: {
      content: source.replace('<h1>', '<img src="https://reports.example.test/slow.svg"><h1>'),
      metadata: { mode: 'html' }, expectedVersion: null,
    } })
    await page.goto('/')
    await expect(page.locator('.html-rendering')).toBeVisible()
    await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    releaseImage()
    await expect(runtime(page).locator('#qty')).toHaveValue('2')
    await expect(page.locator('.html-rendering')).toBeHidden()
    await runtime(page).locator('#qty').fill('9')
    await runtime(page).locator('#calc').click()
    await expect(runtime(page).locator('#total')).toHaveText('1125')
    await expect(page.getByRole('button', { name: 'Create static copy', exact: true })).toBeEnabled()
  })
}
