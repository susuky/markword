import type { Page } from '@playwright/test'
import { expect, freshTest } from './shared-workspace-fixture'

const test = freshTest.extend<{ other: Page }>({
  other: async ({ browser, baseURL }, provide) => {
    const context = await browser.newContext({ baseURL, locale: 'en' })
    try { await provide(await context.newPage()) }
    finally { await context.close() }
  },
})
const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')

for (const width of [1440, 390]) {
  test('an interactive input keeps its caret when another machine changes a different field at ' + width + 'px', async ({ page, other, request }) => {
    const content = '<!doctype html><html><head></head><body><h1>Runtime focus</h1><label>Title <input id="subject" value="Daily report"></label><label>Notes <textarea id="notes">Original notes</textarea></label><script>document.body.dataset.ready="yes"</script></body></html>'
    expect((await request.post('/api/workspace/drafts/current', { data: { content, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
    await page.setViewportSize({ width, height: 844 })
    for (const client of [page, other]) {
      await client.goto('/')
      await expect(client.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Runtime focus')
      await client.getByRole('button', { name: 'Interactive preview', exact: true }).click()
      await expect(runtime(client).locator('#subject')).toHaveValue('Daily report')
    }
    const field = runtime(page).locator('#subject')
    await field.focus()
    await field.press('Home')
    for (let position = 0; position < 6; position++) await page.keyboard.press('ArrowRight')
    await expect(field).toBeFocused()
    await runtime(other).locator('#notes').fill('Updated on my other machine')
    await expect(runtime(page).locator('#notes')).toHaveValue('Updated on my other machine')
    await expect(field).toBeFocused()
    await expect.poll(() => field.evaluate(element => (element as HTMLInputElement).selectionStart)).toBe(6)
    await page.keyboard.insertText('updated ')
    await expect(field).toHaveValue('Daily updated report')
    await expect(runtime(other).locator('#subject')).toHaveValue('Daily updated report')
    const notes = runtime(page).locator('#notes')
    await notes.focus()
    await notes.press('Home')
    for (let position = 0; position < 8; position++) await page.keyboard.press('ArrowRight')
    await runtime(other).locator('#subject').fill('Title from my other machine')
    await expect(runtime(page).locator('#subject')).toHaveValue('Title from my other machine')
    await expect(notes).toBeFocused()
    await expect.poll(() => notes.evaluate(element => (element as HTMLTextAreaElement).selectionStart)).toBe(8)
    await page.keyboard.insertText('again ')
    await expect(notes).toHaveValue('Updated again on my other machine')
    await expect(runtime(other).locator('#notes')).toHaveValue('Updated again on my other machine')
  })
}
