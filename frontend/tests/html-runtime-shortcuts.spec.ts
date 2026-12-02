import type { Page } from '@playwright/test'
import { expect, freshTest as test } from './shared-workspace-fixture'

const document = '<!doctype html><html><head><title>Daily tracker</title></head><body><h1>Daily tracker</h1><label>Note <textarea id="notes">Original note</textarea></label><button id="count">Count</button><output id="runs">0</output><button id="prepare">Prepare note</button><script>let runs=0;document.getElementById("count").onclick=()=>{document.getElementById("runs").textContent=String(++runs)};document.getElementById("prepare").onclick=()=>{setTimeout(()=>{document.getElementById("notes").value="Ready for keyboard save"},250)};</script></body></html>'
const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')

async function open(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).locator('#notes')).toHaveValue('Original note')
}

test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/workspace/drafts/current', { data: { content: document, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
})

for (const width of [1440, 390]) {
  test(`interactive fields keep commands, custom bindings and focus exit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page)
    const notes = runtime(page).locator('#notes')
    await runtime(page).locator('#count').click()
    await expect(runtime(page).locator('#runs')).toHaveText('1')
    await notes.fill('Keep this note')
    await notes.press('Control+k')
    await expect(page.getByRole('textbox', { name: 'Search commands', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Keyboard shortcuts', exact: true }).click()
    await page.getByRole('button', { name: 'Set shortcut: Open command palette', exact: true }).click()
    await page.keyboard.press('Control+Shift+k')
    await page.getByRole('button', { name: 'Close keyboard shortcuts', exact: true }).click()
    await notes.press('Control+k')
    await expect(page.getByRole('textbox', { name: 'Search commands', exact: true })).toHaveCount(0)
    await notes.press('Control+Shift+k')
    await expect(page.getByRole('textbox', { name: 'Search commands', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(notes).toHaveValue('Keep this note')
    await runtime(page).locator('#count').click()
    await expect(runtime(page).locator('#runs')).toHaveText('2')

    await notes.press('Control+Shift+f')
    await expect(page.locator('.app-header')).toBeHidden()
    await notes.press('Escape')
    await expect(page.locator('.app-header')).toBeVisible()
    await expect(notes).toHaveValue('Keep this note')
  })
}

test('keyboard Save captures the latest page values and retains the running script', async ({ page, request }) => {
  await open(page)
  await runtime(page).locator('#count').click()
  await expect(runtime(page).locator('#runs')).toHaveText('1')
  await runtime(page).locator('#prepare').click()
  const notes = runtime(page).locator('#notes')
  await expect(notes).toHaveValue('Ready for keyboard save')
  await notes.press('Control+s')
  await expect.poll(async () => {
    const saved = await (await request.get('/api/workspace/drafts/current')).json()
    return saved.content.match(/<textarea\b[^>]*>([\s\S]*?)<\/textarea>/i)?.[1]
  }).toBe('Ready for keyboard save')
  await runtime(page).locator('#count').click()
  await expect(runtime(page).locator('#runs')).toHaveText('2')
  await page.reload()
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).locator('#notes')).toHaveValue('Ready for keyboard save')
})

test('interactive typing and composition keep normal editing keys', async ({ page }) => {
  await open(page)
  const notes = runtime(page).locator('#notes')
  await notes.fill('Question')
  await notes.press('End')
  await notes.press('?')
  await expect(notes).toHaveValue('Question?')
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true })).toHaveCount(0)
  await notes.dispatchEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, isComposing: true, bubbles: true })
  await expect(page.getByRole('textbox', { name: 'Search commands', exact: true })).toHaveCount(0)
  await notes.press('Control+a')
  await page.keyboard.insertText('中文輸入保留')
  await expect(notes).toHaveValue('中文輸入保留')
})

test('Find from an interactive field searches the page in split view and preserves the current values', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Split', exact: true }).click()
  await runtime(page).locator('#notes').fill('Keep before searching')
  await runtime(page).locator('#notes').press('Control+f')
  const find = page.getByRole('textbox', { name: 'Find in document', exact: true })
  await expect(find).toBeFocused()
  await find.fill('Daily tracker')
  await expect(page.locator('.visual-search output')).toHaveText('1 of 1')
  await expect(page.locator('.cm-search')).toHaveCount(0)
  await find.press('Escape')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).locator('#notes')).toHaveValue('Keep before searching')
})
