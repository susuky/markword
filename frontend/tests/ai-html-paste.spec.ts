import { expect, freshTest as test } from './shared-workspace-fixture'
import { type Page } from '@playwright/test'
import { extractPastedHtml } from '../src/aiHtmlImport'

const html = '<!doctype html>\r\n<html><head><meta charset="utf-8"><style>h1{color:rgb(18,104,68)}</style><script type="application/json" id="lesson-data">{"title":"Original data"}</script></head><body><h1>AI lesson</h1><p>Ready to revise.</p></body></html>\r\n'
const preview = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')

async function paste(page: Page, text: string) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.evaluate(value => navigator.clipboard.writeText(value), text)
  await page.keyboard.press('Control+V')
}

async function downloadSource(page: Page) {
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill('Download source')
  const pending = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  const chunks: Buffer[] = []
  for await (const chunk of (await (await pending).createReadStream())!) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString()
}

test('HTML detection keeps original source and only unwraps a single HTML fence', () => {
  expect(extractPastedHtml(' \n' + html + ' \n')).toBe(' \n' + html + ' \n')
  expect(extractPastedHtml('```html\n' + html + '```')).toBe(html)
  expect(extractPastedHtml('~~~~HTML\r\n<section><h1>Lesson</h1></section>\r\n~~~~')).toBe('<section><h1>Lesson</h1></section>\r\n')
  for (const ordinary of ['A < B', '<p>A quoted HTML example</p>', '# Lesson\n\n' + html, '```js\nconst html = 1\n```', '```html\n<p>One</p>\n```\n```html\n<p>Two</p>\n```', '```html\n<p>Unclosed fence</p>']) {
    expect(extractPastedHtml(ordinary)).toBeNull()
  }
  expect(extractPastedHtml('<article><h1>Fragment</h1></article>', true)).toBe('<article><h1>Fragment</h1></article>')
  expect(extractPastedHtml('Plain text only', true)).toBeNull()
})

for (const width of [1440, 390]) {
  test(`paste AI HTML into blank Write, edit visually and reopen at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/')
    await page.locator('.markdown-body [contenteditable]').first().click()
    await paste(page, html)
    await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
    await expect(preview(page).locator('h1')).toHaveText('AI lesson')
    await expect(preview(page).locator('h1')).toHaveCSS('color', 'rgb(18, 104, 68)')
    expect(await downloadSource(page)).toBe(html)
    await preview(page).locator('p [data-markword-edit-text]').fill('Revised directly after pasting.')
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    await page.reload()
    await expect(preview(page).locator('p')).toHaveText('Revised directly after pasting.')
    const saved = await downloadSource(page)
    expect(saved).toContain('{"title":"Original data"}')
    expect(saved).toContain('h1{color:rgb(18,104,68)}')
    await page.screenshot({ path: testInfo.outputPath('pasted-html-edited.png') })
  })
}

test('a single HTML code fence opens as a page without the fence text', async ({ page }) => {
  await page.goto('/')
  await page.locator('.markdown-body [contenteditable]').first().click()
  await paste(page, '```html\n' + html + '```')
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
  await expect(preview(page).locator('h1')).toHaveText('AI lesson')
  expect(await downloadSource(page)).toBe(html)
})

test('Paste HTML validates input, opens a new document and keeps the current draft', async ({ page, request }) => {
  await page.goto('/')
  await page.locator('.markdown-body [contenteditable]').first().fill('Keep my daily notes')
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill('Paste HTML')
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Paste HTML', exact: true })
  await dialog.getByRole('textbox', { name: 'HTML source', exact: true }).fill('Ordinary text')
  await dialog.getByRole('button', { name: 'Open HTML', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Paste an HTML page or an HTML code block.')
  await expect(page.locator('.markdown-body')).toContainText('Keep my daily notes')
  await dialog.getByRole('textbox', { name: 'HTML source', exact: true }).press('Control+A')
  await paste(page, html)
  await dialog.getByRole('button', { name: 'Open HTML', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(preview(page).locator('h1')).toHaveText('AI lesson')
  await expect.poll(async () => (await (await request.get('/api/workspace/drafts/current')).json()).content).toContain('Keep my daily notes')
  expect(await downloadSource(page)).toBe(html)
})

test('ordinary clipboard text and HTML examples inside existing notes keep Markdown editing', async ({ page }) => {
  await page.goto('/')
  const paragraph = page.locator('.markdown-body [contenteditable]').first()
  await paragraph.click()
  await paste(page, 'My first note')
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('markdown')
  await expect(page.locator('.markdown-body')).toContainText('My first note')
  await paragraph.click()
  await page.keyboard.press('End')
  await paste(page, html)
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('markdown')
  await expect(page.locator('.markdown-body')).toContainText('My first note')
})
