import { type Page } from '@playwright/test'
import { strToU8, zipSync } from 'fflate'
import { freshTest as test, expect } from './shared-workspace-fixture'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAYCAIAAAAzn+mLAAAAOElEQVR4nO3OoRHAIAAAMWCI7ohn/6uveUlFMkHmc/b4k3U78CVUhIpQESpCRagIFaEiVISKUHkBObkBI2NRdj8AAAAASUVORK5CYII=', 'base64')
const first = '今日重點：閱讀、思考、討論。'
const second = '請在這一段之後放入圖片。'
const imageMarkdown = '![photo.png](./assets/photo.png)'
const body = (page: Page) => page.locator('.markdown-body')
const source = async (page: Page) => (await page.locator('.cm-content .cm-line').allTextContents()).join('\n')

async function withExistingImage(page: Page) {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Assets.zip', mimeType: 'application/zip',
    buffer: Buffer.from(zipSync({ 'Seed.md': strToU8('Asset library'), 'assets/photo.png': png })),
  })
  await expect(body(page)).toContainText('Asset library')
  await page.locator('.activity-rail').getByRole('button', { name: 'New document', exact: true }).click()
  await expect.poll(() => source(page)).toBe('')
  await expect(body(page).locator('[data-markdown-edit-text]')).toHaveText([''])
}

async function insertExistingImage(page: Page) {
  await page.getByRole('button', { name: 'Manage local assets', exact: true }).click()
  const panel = page.getByRole('dialog', { name: 'Local assets', exact: true })
  await expect(panel).toBeVisible()
  await panel.locator('.asset-item').filter({ hasText: 'photo.png' }).getByRole('button', { name: 'Insert', exact: true }).click()
  await expect(panel).toHaveCount(0)
  await expect(body(page).locator('img[alt="photo.png"]')).toHaveClass(/is-resolved/)
}

for (const width of [1440, 390]) {
  test(`Write inserts an existing image after the active paragraph at width ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    await withExistingImage(page)
    const fields = body(page).locator('[data-markdown-edit-text]')
    await fields.first().fill(first)
    await fields.first().press('End')
    await fields.first().press('Enter')
    await expect(fields).toHaveCount(2)
    await fields.nth(1).fill(second)
    await fields.nth(1).press('End')
    await insertExistingImage(page)
    await expect(fields.nth(0)).toHaveText(first)
    await expect(fields.nth(1)).toHaveText(second)
    await expect(fields.nth(0)).toBeEditable()
    await expect(fields.nth(1)).toBeEditable()
    await expect(body(page).locator('.preview-source-block')).toHaveCount(1)
    expect(await body(page).evaluate(root => {
      const image = root.querySelector('img')!
      const paragraphs = root.querySelectorAll('p')
      return Array.from(paragraphs).filter(paragraph => paragraph.textContent?.trim()).every(paragraph => Boolean(paragraph.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING))
    })).toBe(true)
    await expect(fields.last()).toBeFocused()
    await page.keyboard.type('繼續整理。')
    await expect(fields.last()).toHaveText('繼續整理。')
    await expect.poll(() => source(page)).toBe(first + '\n\n' + second + '\n\n' + imageMarkdown + '\n\n繼續整理。')
    await page.screenshot({ path: testInfo.outputPath('image-after-write-caret.png'), fullPage: true })
  })
}

test('Write replaces the selected text with an independent image block', async ({ page }) => {
  await withExistingImage(page)
  const field = body(page).locator('[data-markdown-edit-text]').first()
  await field.fill('Before selected after.')
  await field.evaluate(element => {
    const text = element.firstChild!
    const range = document.createRange()
    range.setStart(text, 7)
    range.setEnd(text, 15)
    ;(element as HTMLElement).focus()
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
  await insertExistingImage(page)
  const fields = body(page).locator('[data-markdown-edit-text]')
  await expect(fields).toHaveText(['Before', 'after.'])
  await expect(fields.first()).toBeEditable()
  await expect(fields.last()).toBeEditable()
  await expect.poll(async () => (await source(page)).trimEnd()).toBe('Before\n\n' + imageMarkdown + '\n\nafter.')
  await expect(fields.last()).toBeFocused()
})

test('Source inserts the image at its own cursor with editable paragraph boundaries', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await withExistingImage(page)
  await page.getByRole('button', { name: 'Split', exact: true }).click()
  const editor = page.locator('.cm-content')
  await editor.fill(first + '\n\n' + second)
  await editor.press('Control+End')
  await insertExistingImage(page)
  await expect.poll(() => source(page)).toBe(first + '\n\n' + second + '\n\n' + imageMarkdown + '\n\n')
  await expect(editor).toBeFocused()
  await page.keyboard.type('Source continuation.')
  await expect.poll(() => source(page)).toContain(imageMarkdown + '\n\nSource continuation.')
  await expect(body(page).locator('[data-markdown-edit-text]').nth(0)).toHaveText(first)
  await expect(body(page).locator('[data-markdown-edit-text]').nth(1)).toHaveText(second)
  await expect(body(page).locator('.preview-source-block')).toHaveCount(1)
})


for (const example of [
  { name: 'at the start of an open title', open: true, offset: 0 },
  { name: 'in the middle of an open title', open: true, offset: 2 },
  { name: 'in the middle of a closed title', open: false, offset: 2 },
]) {
  test('Write inserts an image inside a toggle without splitting its summary: ' + example.name, async ({ page }) => {
    await withExistingImage(page)
    const original = '<details' + (example.open ? ' open' : '') + '>\n<summary>Title</summary>\n\nBody text\n\n</details>\n\nTail'
    await page.getByRole('button', { name: 'Split', exact: true }).click()
    await page.locator('.cm-content').fill(original)
    await page.getByRole('button', { name: 'Write', exact: true }).click()
    const toggle = body(page).locator('details')
    const title = toggle.locator(':scope > summary')
    const field = title.locator('[data-markdown-edit-text]')
    await expect(title).toHaveText('Title')
    await field.focus()
    await page.keyboard.press('Home')
    for (let index = 0; index < example.offset; index++) await page.keyboard.press('ArrowRight')
    await insertExistingImage(page)

    const inserted = '<details open>\n<summary>Title</summary>\n\n' + imageMarkdown + '\n\nBody text\n\n</details>\n\nTail'
    await expect.poll(() => source(page)).toBe(inserted)
    await expect(toggle).toHaveCount(1)
    await expect(title).toHaveText('Title')
    await expect(toggle).toHaveAttribute('open', '')
    await expect(toggle.locator('.markdown-toggle-content img')).toBeVisible()
    await expect(toggle.locator('.markdown-toggle-content > p')).toHaveText('Body text')
    await expect(body(page).locator(':scope > p')).toHaveText('Tail')
    const continuation = toggle.locator('.markdown-toggle-content > p [data-markdown-edit-text]')
    await expect(continuation).toBeFocused()
    await page.keyboard.insertText('New ')
    await expect(continuation).toHaveText('New Body text')
    await expect(title).toHaveText('Title')
    await expect(body(page).locator(':scope > p')).toHaveText('Tail')
    await page.keyboard.press('Control+z')
    await expect.poll(() => source(page)).toBe(inserted)
    await page.keyboard.press('Control+z')
    await expect.poll(() => source(page)).toBe(original)
    await expect(body(page).locator('img')).toHaveCount(0)
    await expect(title).toHaveText('Title')
    expect(await toggle.evaluate(element => element.hasAttribute('open'))).toBe(example.open)
    await expect(example.open ? continuation : field).toBeFocused()
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(() => source(page)).toBe(inserted)
    await expect(toggle.locator('.markdown-toggle-content img')).toBeVisible()
    await expect(example.open ? continuation : field).toBeFocused()
    await expect(title).toHaveText('Title')
    await expect(body(page).locator(':scope > p')).toHaveText('Tail')
  })
}
