import { expect, freshTest as test } from './shared-workspace-fixture'
import type { Page } from '@playwright/test'

const frame = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')
async function open(page: Page, name: string, content: string) {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: name.endsWith('.md') ? 'text/markdown' : 'text/html', buffer: Buffer.from(content) })
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
}
async function reimport(page: Page, name: string, buffer: Buffer) {
  const previousUrl = page.url()
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'text/html', buffer })
  await expect.poll(() => page.url()).not.toBe(previousUrl)
}
async function download(page: Page, command: string) {
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill(command)
  const event = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  const result = await event
  const parts: Buffer[] = []
  for await (const part of (await result.createReadStream())!) parts.push(Buffer.from(part))
  return Buffer.concat(parts)
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 360, height: 640 }]) {
  test('Markdown and HTML convert editable headings, tasks and tables at ' + viewport.width + 'px', async ({ page, request }, testInfo) => {
    await page.setViewportSize(viewport)
    const original = '# Project plan\n\n- [x] completed\n- [ ] next\n\n**Important**\n\n| Name | Count |\n| --- | --- |\n| Books | 2 |'
    await open(page, 'structured.md', original)
    const mode = page.getByRole('combobox', { name: 'Document mode', exact: true })
    await expect(page.locator('.markdown-body h1')).toHaveText('Project plan')
    const originalUrl = page.url()
    const originalCount = (await (await request.get('/api/workspace/drafts')).json()).length
    await mode.selectOption('html')
    await expect(frame(page).locator('h1')).toHaveText('Project plan')
    await expect(frame(page).locator('input[type=checkbox]').first()).toBeChecked()
    await expect(frame(page).locator('input[type=checkbox]').last()).not.toBeChecked()
    await frame(page).locator('input[type=checkbox]').last().check()
    await frame(page).locator('input[type=checkbox]').last().uncheck()
    await expect(frame(page).locator('strong')).toHaveText('Important')
    await expect(frame(page).locator('td').first()).toHaveText('Books')
    await page.getByLabel('Add content', { exact: true }).selectOption('heading2')
    await frame(page).locator('h2 [contenteditable]').fill('New section')
    await mode.selectOption('markdown')
    await expect(page.locator('.markdown-body h2')).toHaveText('New section')
    await expect(page.locator('.markdown-body')).not.toContainText('<html>')
    const result = (await download(page, 'Download source')).toString()
    expect(result).toContain('# Project plan')
    expect(result).toMatch(/-\s+\[x\] completed/)
    expect(result).toMatch(/-\s+\[ \] next/)
    expect(result).toContain('**Important**')
    expect(result).toContain('## New section')
    expect(result).not.toMatch(/<\/?(?:html|head|body)>/)
    await mode.selectOption('html')
    await expect(frame(page).locator('h1')).toHaveText('Project plan')
    await expect(frame(page).locator('h2')).toHaveText('New section')
    expect(page.url()).toBe(originalUrl)
    expect((await (await request.get('/api/workspace/drafts')).json()).length).toBe(originalCount)
    const portable = await download(page, 'Download portable HTML')
    await reimport(page, 'reopened.html', portable)
    await expect(frame(page).locator('h2')).toHaveText('New section')
    await frame(page).locator('h2 [contenteditable]').fill('Edited after reopening')
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    await page.reload()
    await expect(frame(page).locator('h2')).toHaveText('Edited after reopening')
    await page.screenshot({ path: testInfo.outputPath('format-roundtrip-' + viewport.width + '.png') })
  })
}

test('converting styled interactive HTML creates a readable Markdown copy and retains the original report', async ({ page }) => {
  const html = '<!doctype html><html><head><style>h1{color:red}</style></head><body><h1>Budget report</h1><p>Readable summary</p><button id="calculate">Calculate</button><output id="total">250</output><script>document.getElementById("calculate").onclick=()=>document.getElementById("total").textContent="875"</script></body></html>'
  await open(page, 'Budget report.html', html)
  await expect(frame(page).locator('h1')).toHaveText('Budget report')
  await page.getByRole('combobox', { name: 'Document mode', exact: true }).selectOption('markdown')
  await expect(page.locator('.markdown-body h1')).toHaveText('Budget report')
  const summary = page.getByRole('complementary', { name: 'Import summary', exact: true })
  await expect(summary).toContainText('Interactive HTML stays in the original document')
  await summary.getByRole('button', { name: 'Close import summary', exact: true }).click()
  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  const documents = page.getByRole('complementary', { name: 'Documents', exact: true })
  const original = documents.locator('.document-list > li').filter({ has: page.getByText('Budget report', { exact: true }) })
  await original.locator('.document-list__open').click()
  await documents.getByRole('button', { name: 'Close documents', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Document mode', exact: true })).toHaveValue('html')
  expect((await download(page, 'Download source')).toString()).toBe(html)
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  const runtime = page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')
  await runtime.getByRole('button', { name: 'Calculate', exact: true }).click()
  await expect(runtime.locator('#total')).toHaveText('875')
})

for (const viewport of [{ width: 1440, height: 900 }, { width: 360, height: 640 }]) {
  test('rich paste retains font, size, line spacing and safe formatting after export and reimport at ' + viewport.width + 'px', async ({ page, context }, testInfo) => {
    await page.setViewportSize(viewport)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await open(page, 'Paste notes.html', '<!doctype html><html><body><p>Start </p></body></html>')
    const paragraph = frame(page).locator('p')
    await paragraph.locator('[contenteditable]').click()
    await page.keyboard.press('End')
    await page.evaluate(async () => {
      const html = '<p style="line-height:2"><span style="font-family:Georgia;font-size:28px;color:#aa0000">Large red</span> <strong>important</strong></p><div style="font-family:Georgia;font-size:22px;line-height:1.8">Second paragraph</div><script>window.pasteRan=true</script>'
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob(['Large red important\nSecond paragraph'], { type: 'text/plain' }),
      })])
    })
    await page.keyboard.press('Control+v')
    const text = frame(page).getByText('Large red', { exact: true })
    await expect(text).toHaveCSS('font-size', '28px')
    await expect(text).toHaveCSS('font-family', 'Georgia')
    await expect(text).toHaveCSS('color', 'rgb(170, 0, 0)')
    await expect(text).toHaveCSS('line-height', '56px')
    await expect(frame(page).locator('strong')).toHaveText('important')
    const second = frame(page).getByText('Second paragraph', { exact: true })
    await expect(second).toHaveCSS('font-size', '22px')
    await expect(second).toHaveCSS('line-height', '39.6px')
    await expect(frame(page).locator('script')).toHaveCount(0)
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    await page.reload()
    await expect(text).toHaveCSS('font-size', '28px')
    const portable = await download(page, 'Download portable HTML')
    expect(portable.toString()).not.toContain('pasteRan')
    await reimport(page, 'pasted.html', portable)
    await expect(text).toHaveCSS('font-family', 'Georgia')
    await expect(text).toHaveCSS('font-size', '28px')
    await expect(text).toHaveCSS('line-height', '56px')
    await page.screenshot({ path: testInfo.outputPath('rich-paste-' + viewport.width + '.png') })
  })
}

test('rendered math and diagrams convert back to editable Markdown without creating extra documents', async ({ page, request }) => {
  const original = '# Study notes\n\nInline $\\frac{1}{2}$.\n\n$$\nx^2+y^2=z^2\n$$\n\n' + '```mermaid\nflowchart LR\nA --> B\n```'
  await open(page, 'Study notes.md', original)
  await expect(page.locator('.markdown-body h1')).toHaveText('Study notes')
  const originalUrl = page.url()
  const count = (await (await request.get('/api/workspace/drafts')).json()).length
  const mode = page.getByRole('combobox', { name: 'Document mode', exact: true })
  await mode.selectOption('html')
  await expect(frame(page).locator('.katex').first()).toBeVisible()
  await expect(frame(page).locator('[data-mermaid-source] svg')).toBeVisible()
  await mode.selectOption('markdown')
  await expect(page.locator('.markdown-body h1')).toHaveText('Study notes')
  const source = (await download(page, 'Download source')).toString()
  expect(source).toContain('$\\frac{1}{2}$')
  expect(source).toContain('$$\nx^2+y^2=z^2\n$$')
  expect(source).toContain('```mermaid\nflowchart LR\nA --> B\n```')
  expect(page.url()).toBe(originalUrl)
  expect((await (await request.get('/api/workspace/drafts')).json()).length).toBe(count)
})
