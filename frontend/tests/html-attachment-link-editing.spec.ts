import { expect, freshTest as test } from './shared-workspace-fixture'
import { zipSync, strToU8, unzipSync, strFromU8 } from 'fflate'
import type { Page } from '@playwright/test'

const frame = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF9sAAAAASUVORK5CYII=', 'base64')
function readingPdf() {
  const stream = 'BT /F1 18 Tf 40 80 Td (Reading notes) Tj ET\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 120] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + 'endstream',
  ]
  let text = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(text)); text += (index + 1) + ' 0 obj\n' + object + '\nendobj\n' })
  const xref = Buffer.byteLength(text)
  text += 'xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')
  return Buffer.from(text + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n')
}
async function download(page: Page, command: string) {
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill(command)
  const event = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  const downloaded = await event
  const chunks: Buffer[] = []
  for await (const chunk of (await downloaded.createReadStream())!) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}
async function open(page: Page, name: string, buffer: Buffer) {
  const previousUrl = page.url()
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: name.endsWith('.zip') ? 'application/zip' : 'text/html', buffer })
  await expect.poll(() => page.url()).not.toBe(previousUrl)
  await expect(frame(page).locator('p')).toContainText('reading notes')
}
async function urls(page: Page, source: string) {
  return page.evaluate(html => {
    const document = new DOMParser().parseFromString(html, 'text/html')
    return { href: document.querySelector('a')?.getAttribute('href'), src: document.querySelector('img')?.getAttribute('src'), srcset: document.querySelector('img')?.getAttribute('srcset') }
  }, source)
}
async function appendNote(page: Page, text: string) {
  const field = frame(page).locator('p > [data-markword-edit-text]').last()
  await field.click()
  await field.press('End')
  await page.keyboard.insertText(text)
  await expect(frame(page).locator('p')).toContainText(text)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
}

for (const width of [1440, 360]) {
  test('existing PDF and inline image references survive nearby writing, reload and portable reimport at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: width === 360 ? 640 : 900 })
    await page.goto('/')
    const html = '<!doctype html><html><body><p>See <a href="./assets/reference.pdf">reading notes</a> and <img src="./assets/pixel.png" srcset="./assets/pixel.png 1x" width="18" height="18" alt="diagram"> for class.</p></body></html>'
    const archive = Buffer.from(zipSync({ 'index.html': strToU8(html), 'assets/reference.pdf': readingPdf(), 'assets/pixel.png': png }))
    await open(page, 'reading-project.zip', archive)
    const original = await urls(page, (await download(page, 'Download source')).toString())
    expect(original.href).toMatch(/assets\/reference\.pdf/)
    expect(original.src).toMatch(/assets\/pixel\.png/)
    await appendNote(page, ' Added in the editor.')
    expect(await urls(page, (await download(page, 'Download source')).toString())).toEqual(original)
    await page.reload()
    await expect(frame(page).locator('p')).toContainText('Added in the editor.')
    expect(await urls(page, (await download(page, 'Download source')).toString())).toEqual(original)
    const project = unzipSync(await download(page, 'Download project ZIP'))
    const manifest = JSON.parse(strFromU8(project['markword.json']))
    expect(Object.keys(project)).toContain('assets/reference.pdf')
    expect(Object.keys(project)).toContain('assets/pixel.png')
    expect(await urls(page, strFromU8(project[manifest.document]))).toEqual(original)

    const portable = await download(page, 'Download portable HTML')
    const embedded = await urls(page, portable.toString())
    expect(embedded.href).toMatch(/^data:application\/pdf;base64,/)
    expect(embedded.src).toMatch(/^data:image\/png;base64,/)
    await open(page, 'Portable reading notes.html', portable)
    // The edit iframe intentionally sanitizes attachment data URLs.
    await expect(frame(page).locator('a')).not.toHaveAttribute('href')
    await appendNote(page, ' Portable note edit.')
    expect(await urls(page, (await download(page, 'Download source')).toString())).toEqual(embedded)
    await page.reload()
    await expect(frame(page).locator('p')).toContainText('Portable note edit.')
    const exportedAgain = await download(page, 'Download portable HTML')
    expect(await urls(page, exportedAgain.toString())).toEqual(embedded)
  })
}

test('restoring imported attachment URLs does not admit pasted script links or undo explicit link and image changes', async ({ page }) => {
  await page.goto('/')
  const pdfUrl = 'data:application/pdf;base64,' + readingPdf().toString('base64')
  await open(page, 'Embedded reading notes.html', Buffer.from('<p>See <a href="' + pdfUrl + '">reading notes</a> and <img src="data:image/png;base64,' + png.toString('base64') + '" width="32" height="32" alt="diagram"> for class.</p>'))
  const origin = await frame(page).locator('a').getAttribute('data-markword-edit-origin')
  await appendNote(page, ' A note.')
  await frame(page).locator('p > [data-markword-edit-text]').last().evaluate((element, id) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'Injected link')
    clipboardData.setData('text/html', '<a href="javascript:alert(1)" data-markword-edit-origin="' + id + '">Injected link</a>')
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  }, origin)
  await expect(frame(page).locator('a').last()).toHaveText('Injected link')
  await expect(frame(page).locator('a').last()).not.toHaveAttribute('href')
  const pasted = (await download(page, 'Download source')).toString()
  expect(pasted).not.toContain('javascript:')
  expect((await urls(page, pasted)).href).toBe(pdfUrl)

  await frame(page).locator('a').first().click()
  await page.getByLabel('Link address', { exact: true }).fill('javascript:alert(1)')
  await page.getByRole('button', { name: 'Apply changes', exact: true }).click()
  await expect(page.getByLabel('Link address', { exact: true })).toHaveAttribute('aria-invalid', 'true')
  await page.getByLabel('Link address', { exact: true }).fill('https://example.com/new-reading')
  await page.getByRole('button', { name: 'Apply changes', exact: true }).click()
  await appendNote(page, ' New link kept.')
  expect((await urls(page, (await download(page, 'Download source')).toString())).href).toBe('https://example.com/new-reading')

  await page.getByRole('button', { name: 'Select diagram', exact: true }).click()
  await page.getByLabel('Replace image', { exact: true }).setInputFiles({ name: 'replacement.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="red"/></svg>') })
  await expect(frame(page).locator('img')).toHaveAttribute('src', /^data:image\/svg\+xml;base64,/)
  const replacement = await urls(page, (await download(page, 'Download source')).toString())
  await appendNote(page, ' Replacement kept.')
  expect(await urls(page, (await download(page, 'Download source')).toString())).toEqual(replacement)
})
