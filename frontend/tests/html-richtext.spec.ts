import { mergeTextEdit } from '../src/textChanges'
import { test, expect } from './shared-workspace-fixture'
import type { Page } from '@playwright/test'

const frame = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')
const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'Text formatting', exact: true })

async function open(page: Page, html: string) {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Rich notes.html', mimeType: 'text/html', buffer: Buffer.from(html) })
  await expect(frame(page).locator('body')).toBeVisible()
  await expect(frame(page).locator('[data-markword-edit-rich]').first()).toBeVisible()
}
async function select(page: Page, from: string, fromOffset: number, to = from, toOffset = fromOffset) {
  await frame(page).locator('body').evaluate((body, input) => {
    const document = body.ownerDocument
    const startRoot = document.querySelector<HTMLElement>(input.from)!
    const endRoot = document.querySelector<HTMLElement>(input.to)!
    function point(root: HTMLElement, offset: number): [Node, number] {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode as Text
        if (offset <= node.length) return [node, offset]
        offset -= node.length
      }
      return [root, root.childNodes.length]
    }
    startRoot.focus()
    const range = document.createRange()
    range.setStart(...point(startRoot, input.fromOffset))
    range.setEnd(...point(endRoot, input.toOffset))
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  }, { from, fromOffset, to, toOffset })
}
async function source(page: Page) {
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill('Download source')
  const downloadEvent = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  const download = await downloadEvent
  const chunks: Buffer[] = []
  for await (const chunk of (await download.createReadStream())!) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString()
}

test('selected inline text gains rich formatting and links while the original document stays portable', async ({ page }) => {
  await open(page, '<!doctype html><html><head><style>.note{color:#284f43}</style><script>window.example=42</script></head><body><p class="note">The industrial revolution changed society.</p></body></html>')
  await select(page, 'p', 4, 'p', 25)
  await toolbar(page).getByRole('button', { name: 'Bold', exact: true }).click()
  await expect(frame(page).locator('p strong')).toHaveText('industrial revolution')
  await toolbar(page).getByRole('button', { name: 'Italic', exact: true }).click()
  await toolbar(page).getByRole('button', { name: 'Underline', exact: true }).click()
  await toolbar(page).getByRole('button', { name: 'Highlight', exact: true }).click()
  await expect(frame(page).locator('p mark')).toContainText('industrial revolution')
  await toolbar(page).getByRole('button', { name: 'Insert link', exact: true }).click()
  await page.getByRole('textbox', { name: 'Text link address', exact: true }).fill('https://example.com/history')
  await page.getByRole('button', { name: 'Apply link', exact: true }).click()
  await expect(frame(page).locator('p a')).toHaveAttribute('href', 'https://example.com/history')
  await expect(frame(page).locator('p')).toHaveText('The industrial revolution changed society.')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const exported = await source(page)
  expect(exported).toContain('.note{color:#284f43}')
  expect(exported).toContain('<script>window.example=42</script>')
  expect(exported).toContain('href="https://example.com/history"')
  expect(exported).not.toMatch(/data-markword-edit-|contenteditable|markword-edit-text/)
  await page.reload()
  await expect(frame(page).locator('p a')).toHaveText('industrial revolution')
  await select(page, 'p', 4, 'p', 25)
  await toolbar(page).getByRole('button', { name: 'Bold', exact: true }).click()
  await expect(frame(page).locator('p strong')).toHaveCount(0)
  await expect(frame(page).locator('p em')).toHaveText('industrial revolution')
})

test('Enter, soft breaks, Backspace and empty list items continue writing with inline styles', async ({ page }) => {
  await open(page, '<p>Start <strong>bold ending</strong></p><p>Second paragraph</p><ul><li>Review notes</li></ul>')
  await select(page, 'body > p:first-child', 10)
  await page.keyboard.press('Enter')
  await expect(frame(page).locator('body > p')).toHaveText(['Start bold', ' ending', 'Second paragraph'])
  await expect(frame(page).locator('body > p').nth(1).locator('strong')).toHaveText(' ending')
  await page.keyboard.press('Backspace')
  await expect(frame(page).locator('body > p')).toHaveText(['Start bold ending', 'Second paragraph'])
  await select(page, 'body > p:first-child', 10)
  await page.keyboard.press('Shift+Enter')
  await expect(frame(page).locator('body > p').first().locator('br:not([data-markword-edit-break-placeholder])')).toHaveCount(1)
  await page.keyboard.insertText('new line')
  await expect(frame(page).locator('body > p').first()).toHaveText('Start boldnew line ending')
  await select(page, 'li', 12)
  await page.keyboard.press('Enter')
  await expect(frame(page).locator('li')).toHaveCount(2)
  await page.keyboard.press('Enter')
  await expect(frame(page).locator('li')).toHaveCount(1)
  await expect(frame(page).locator('ul + p')).toBeVisible()
  await page.keyboard.insertText('Outside the list')
  await expect(frame(page).locator('ul + p')).toHaveText('Outside the list')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(frame(page).locator('ul + p')).toHaveText('Outside the list')
})

test('cross-paragraph editing and rich clipboard content preserve text, formatting and undo', async ({ page }, testInfo) => {
  await open(page, '<p>Alpha <strong>beta</strong> gamma</p><p>Delta epsilon</p><p>Final paragraph</p>')
  await select(page, 'p:nth-of-type(1)', 6, 'p:nth-of-type(2)', 5)
  await toolbar(page).getByRole('button', { name: 'Italic', exact: true }).click()
  await expect(frame(page).locator('p').nth(0).locator('em')).toHaveText('beta gamma')
  await expect(frame(page).locator('p').nth(1).locator('em')).toHaveText('Delta')
  await select(page, 'p:nth-of-type(1)', 6, 'p:nth-of-type(2)', 5)
  await page.keyboard.insertText('replacement')
  await expect(frame(page).locator('p')).toHaveText(['Alpha replacement epsilon', 'Final paragraph'])
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(frame(page).locator('p')).toHaveText(['Alpha beta gamma', 'Delta epsilon', 'Final paragraph'])
  await select(page, 'p:nth-of-type(3)', 5)
  await frame(page).locator('p').nth(2).evaluate(el => {
    const data = new DataTransfer()
    data.setData('text/plain', 'first line\nsecond line')
    data.setData('text/html', '<p><strong>first line</strong></p><p>second <mark>line</mark></p><script>alert(1)</script>')
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
  })
  await expect(frame(page).locator('p').nth(2)).toHaveText('Finalfirst line')
  await expect(frame(page).locator('p').nth(3)).toHaveText('second line paragraph')
  await expect(frame(page).locator('p').nth(2).locator('strong')).toHaveText('first line')
  await expect(frame(page).locator('p').nth(3).locator('mark')).toHaveText('line')
  await expect(frame(page).locator('script')).toHaveCount(0)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.screenshot({ path: testInfo.outputPath('html-richtext-desktop.png') })
  await page.reload()
  await expect(frame(page).locator('p')).toHaveText(['Alpha beta gamma', 'Delta epsilon', 'Finalfirst line', 'second line paragraph'])
})

test('mobile selection formatting and software-keyboard editing keep the note in view', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, '<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:20px;font:17px/1.8 system-ui}</style><p>工業革命改變社會</p>')
  await select(page, 'p', 0, 'p', 4)
  await toolbar(page).getByRole('button', { name: 'Bold', exact: true }).click()
  await expect(frame(page).locator('p strong')).toHaveText('工業革命')
  await select(page, 'p', 8)
  await frame(page).locator('p').evaluate(el => el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertParagraph' })))
  await expect(frame(page).locator('p')).toHaveCount(2)
  await page.keyboard.insertText('科技與文化')
  await expect(frame(page).locator('p').nth(1)).toHaveText('科技與文化')
  await expect(page.getByRole('complementary', { name: 'Block settings', exact: true })).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('html-richtext-mobile.png') })
  await page.reload()
  await expect(frame(page).locator('p').nth(1)).toHaveText('科技與文化')
})

test('independent tab text edits retain inline formatting', async ({ page, context }) => {
  await open(page, '<!doctype html><html><head><style>strong{font-weight:700}</style></head><body><h1>Original heading</h1><p>Hello <strong>world</strong>!</p><script>window.example=42</script></body></html>')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const other = await context.newPage()
  await other.goto('/')
  await expect(frame(other).locator('h1')).toHaveText('Original heading')
  await frame(page).locator('h1 [data-markword-edit-text]').fill('First tab update')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await frame(other).locator('strong [data-markword-edit-text]').fill('Second tab update')
  await expect(other.locator('.save-status')).toHaveText('Saved locally')
  await expect(frame(other).locator('h1')).toHaveText('First tab update')
  await expect(frame(page).locator('strong')).toHaveText('Second tab update')
  const saved = await source(other)
  expect(saved).toMatch(/^<!doctype html>/)
  expect(saved).not.toContain('DOCTYPEDOCTYPE')
  expect(saved).toContain('<h1>First tab update</h1>')
  expect(saved).toContain('<strong>Second tab update</strong>')
  await page.reload()
  await expect(frame(page).locator('strong')).toHaveText('Second tab update')
})

test('identical concurrent source normalization is applied once alongside independent edits', async () => {
  const previous = '<!doctype html><html><head><title>Notes</title><style>body { color: #222; }</style></head><body><p>Alpha</p><p>Beta</p></body></html>'
  const own = previous.replace('<!doctype html>', '<!DOCTYPE html>\n').replace('Alpha', 'First note')
  const other = previous.replace('<!doctype html>', '<!DOCTYPE html>\n').replace('Beta', 'Second note')
  const merged = mergeTextEdit(previous, own, other)
  expect(merged).toContain('<!DOCTYPE html>\n')
  expect(merged).not.toContain('DOCTYPEDOCTYPE')
  expect(merged.match(/<!DOCTYPE/g)).toHaveLength(1)
  expect(merged).toContain('<p>First note</p><p>Second note</p>')
  const competing = mergeTextEdit('hello', 'hello A', 'hello B')
  expect(competing).toContain('A')
  expect(competing).toContain('B')
})

test('dragging a text selection crosses paragraphs and applies formatting to both', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '<style>body{margin:40px;font:20px/1.8 sans-serif}p{margin:24px 0}</style><p>Alpha first paragraph</p><p>Beta second paragraph</p>')
  const bounds = await page.locator('iframe[title="HTML page preview"]').boundingBox()
  const points = await frame(page).locator('body').evaluate(body => {
    const doc = body.ownerDocument
    return [0, 1].map((index) => {
      const root = doc.querySelectorAll('p')[index]
      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      walker.nextNode()
      const range = doc.createRange()
      range.setStart(walker.currentNode, index === 0 ? 0 : 4)
      range.collapse(true)
      const rect = range.getBoundingClientRect()
      return { x: rect.x, y: rect.y + rect.height / 2 }
    })
  })
  // Playwright's drag detection cannot evaluate listeners in a script-free
  // sandbox. CDP sends the same native mouse events without that detector.
  const mouse = await page.context().newCDPSession(page)
  const start = { x: bounds!.x + points[0].x + 1, y: bounds!.y + points[0].y }
  const end = { x: bounds!.x + points[1].x, y: bounds!.y + points[1].y }
  await mouse.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start })
  await mouse.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 })
  for (let step = 1; step <= 10; step++) await mouse.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x + (end.x - start.x) * step / 10, y: start.y + (end.y - start.y) * step / 10, button: 'left', buttons: 1 })
  await mouse.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left', buttons: 0, clickCount: 1 })
  await mouse.detach()
  await expect.poll(() => frame(page).locator('body').evaluate(body => body.ownerDocument.getSelection()?.toString())).toContain('Beta')
  await toolbar(page).getByRole('button', { name: 'Bold', exact: true }).click()
  await expect(frame(page).locator('p').first().locator('strong')).toHaveText('Alpha first paragraph')
  await expect(frame(page).locator('p').last().locator('strong')).toHaveText('Beta')
})

test('cut, Delete and multiline paste keep text ordering and retain undo history', async ({ page }) => {
  await open(page, '<p>Alpha first</p><p>Beta second</p><p>Gamma third</p>')
  await select(page, 'p:nth-of-type(1)', 6, 'p:nth-of-type(2)', 4)
  const copied = await frame(page).locator('p').first().evaluate(el => {
    const clipboardData = new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('cut', { bubbles: true, cancelable: true, clipboardData }))
    return { plain: clipboardData.getData('text/plain'), html: clipboardData.getData('text/html') }
  })
  expect(copied.plain).toBe('first\nBeta')
  expect(copied.html).toContain('<p>first</p>')
  expect(copied.html).not.toContain('markword')
  await expect(frame(page).locator('p')).toHaveText(['Alpha second', 'Gamma third'])
  await select(page, 'p:nth-of-type(1)', 13)
  await page.keyboard.press('Delete')
  await expect(frame(page).locator('p')).toHaveText(['Alpha secondGamma third'])
  await select(page, 'p', 13)
  await frame(page).locator('p').evaluate(el => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'one\ntwo\nthree')
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  })
  await expect(frame(page).locator('p')).toHaveText(['Alpha secondone', 'two', 'threeGamma third'])
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(frame(page).locator('p')).toHaveText(['Alpha secondGamma third'])
})

test('Chinese composition stays in the same paragraph and text controls survive save and reload', async ({ page }) => {
  await open(page, '<p>課堂筆記</p>')
  await select(page, 'p', 4)
  await frame(page).locator('p [data-markword-edit-text]').evaluate(el => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    el.textContent = '課堂筆記：工業革命'
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: '工業革命', isComposing: true }))
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', isComposing: true, keyCode: 229 }))
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '工業革命' }))
  })
  await expect(frame(page).locator('p')).toHaveCount(1)
  await expect(frame(page).locator('p')).toHaveText('課堂筆記：工業革命')
  await select(page, 'p', 5, 'p', 9)
  await toolbar(page).getByLabel('Text color', { exact: true }).fill('#d22d36')
  await toolbar(page).getByRole('button', { name: 'Strikethrough', exact: true }).click()
  await expect(frame(page).locator('p s')).toHaveText('工業革命')
  await expect(frame(page).locator('p [style*="color"]')).toHaveCSS('color', 'rgb(210, 45, 54)')
  await toolbar(page).getByRole('button', { name: 'Clear formatting', exact: true }).click()
  await expect(frame(page).locator('p s, p [style*="color"]')).toHaveCount(0)
  await toolbar(page).getByLabel('Text style', { exact: true }).selectOption('h2')
  await expect(frame(page).locator('h2')).toHaveText('課堂筆記：工業革命')
  await toolbar(page).getByLabel('Text alignment', { exact: true }).selectOption('center')
  await expect(frame(page).locator('h2')).toHaveCSS('text-align', 'center')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(frame(page).locator('h2')).toHaveText('課堂筆記：工業革命')
  await expect(frame(page).locator('h2')).toHaveCSS('text-align', 'center')
})

test('arrow keys move and extend text selection between paragraphs', async ({ page }) => {
  await open(page, '<p>Alpha</p><p>Beta</p><p>Gamma</p>')
  await select(page, 'p:nth-of-type(1)', 5)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.insertText('New ')
  await expect(frame(page).locator('p').nth(1)).toHaveText('New Beta')
  await select(page, 'p:nth-of-type(2)', 0)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.insertText(' end')
  await expect(frame(page).locator('p').first()).toHaveText('Alpha end')
  await select(page, 'p:nth-of-type(1)', 9)
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await toolbar(page).getByRole('button', { name: 'Bold', exact: true }).click()
  await expect(frame(page).locator('p').nth(1).locator('strong')).toHaveText('N')
})

test('native Chinese composition replaces a cross-paragraph selection in both the canvas and saved source', async ({ page }) => {
  await open(page, '<p>第一段文字</p><p>第二段文字</p><p>保留段落</p>')
  await select(page, 'p:nth-of-type(1)', 2, 'p:nth-of-type(2)', 3)
  await toolbar(page).getByRole('button', { name: 'Italic', exact: true }).click()
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Input.imeSetComposition', { text: '工業', selectionStart: 2, selectionEnd: 2 })
    await cdp.send('Input.imeSetComposition', { text: '工業革命', selectionStart: 4, selectionEnd: 4 })
    await cdp.send('Input.insertText', { text: '工業革命' })
  } finally { await cdp.detach() }
  await expect(frame(page).locator('p').first()).toHaveText('第一工業革命文字')
  await expect(frame(page).locator('p')).toHaveCount(2)
  await expect(frame(page).locator('p').last()).toHaveText('保留段落')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const saved = await source(page)
  expect(saved).toContain('工業革命')
  expect(saved).not.toContain('第二段')
  await page.reload()
  await expect(frame(page).locator('p').first()).toHaveText('第一工業革命文字')
  await expect(frame(page).locator('p')).toHaveCount(2)
})
