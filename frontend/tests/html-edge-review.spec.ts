import { expect, test } from './shared-workspace-fixture'
import type { Page } from '@playwright/test'

const preview = (page: Page) => page.frameLocator('iframe[title="HTML page preview"]')
const settings = (page: Page) => page.getByRole('complementary', { name: 'Block settings', exact: true })
const note = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:16px/1.6 system-ui;padding:24px;max-width:800px;margin:auto}table{width:100%;border-collapse:collapse}td,th{border:1px solid #bbb;padding:12px}p{min-height:30px}section{border:1px solid #ccc;padding:20px;margin:20px 0}</style></head><body><h1>Edge review</h1><p id="paste">Paste here</p><table id="media"><tbody><tr><td>Diagram</td><td><svg xmlns="http://www.w3.org/2000/svg" width="80" height="60" role="img" aria-label="Important diagram"><rect width="80" height="60" fill="#167469"/></svg></td></tr><tr><td>Keep A</td><td>Keep B</td></tr></tbody></table><table id="spans"><tbody><tr><td>A</td><td>B</td><td>C</td></tr><tr><td>D</td><td>E</td><td>F</td></tr><tr><td>G</td><td>H</td><td>I</td></tr></tbody></table><section id="first"><h2>First section</h2><p id="moving">Retain <strong>all formatting</strong> and <a href="https://example.com/reference">the link</a>.</p></section><section id="second"><h2>Second section</h2><p id="destination">Destination text</p></section></body></html>'
async function selectCell(page: Page, table: string, row: number, column: number) {
  await preview(page).locator(table + ' tr').nth(row).locator('td,th').nth(column).click()
  if (!await settings(page).isVisible()) await page.getByRole('button', { name: 'Block settings', exact: true }).click()
}

test.beforeEach(async ({ request }) => {
  await request.post('/api/workspace/drafts/current', { data: { content: note, metadata: { mode: 'html' }, expectedVersion: null } })
})

test('merging a cell containing an SVG keeps the diagram through undo, save and reload', async ({ page, request }) => {
  await page.goto('/')
  await expect(preview(page).locator('#media svg')).toHaveCount(1)
  await selectCell(page, '#media', 0, 0)
  await settings(page).getByRole('button', { name: 'Merge right', exact: true }).click()
  await expect(preview(page).locator('#media tr').first().locator('td')).toHaveCount(1)
  await expect(preview(page).locator('#media svg')).toHaveCount(1)
  await expect(preview(page).getByRole('img', { name: 'Important diagram', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(preview(page).locator('#media tr').first().locator('td')).toHaveCount(2)
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await expect(preview(page).locator('#media svg')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const saved = await (await request.get('/api/workspace/drafts/current')).json()
  expect(saved.content).toContain('Important diagram')
  await page.reload()
  await expect(preview(page).locator('#media svg')).toHaveCount(1)
})

test('pasting a rich HTML table preserves rows, headers, emphasis and links', async ({ page }) => {
  await page.goto('/')
  const field = preview(page).locator('#paste [data-markword-edit-text]')
  await field.click()
  await field.press('ControlOrMeta+End')
  await field.evaluate(element => {
    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', 'Concept\tSource\nSteam power\tReference')
    clipboard.setData('text/html', '<table><thead><tr><th>Concept</th><th>Source</th></tr></thead><tbody><tr><td><strong>Steam power</strong></td><td><a href="https://example.com/source">Reference</a></td></tr></tbody></table>')
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
  })
  const pasted = preview(page).locator('table').filter({ hasText: 'Steam power' })
  await expect(pasted).toHaveCount(1)
  await expect(pasted.locator('tr')).toHaveCount(2)
  await expect(pasted.locator('th')).toHaveText(['Concept', 'Source'])
  await expect(pasted.locator('strong')).toHaveText('Steam power')
  await expect(pasted.locator('a')).toHaveAttribute('href', 'https://example.com/source')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(pasted.locator('strong')).toHaveText('Steam power')
})

test('twenty chart categories and an unbroken title remain readable without widening the document', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByLabel('Add content', { exact: true }).selectOption('chart')
  const dialog = page.getByRole('dialog', { name: 'Edit diagram', exact: true })
  await dialog.getByLabel('Diagram title', { exact: true }).fill('Antidisestablishmentarianism'.repeat(8))
  await dialog.getByRole('button', { name: 'Paste data', exact: true }).click()
  await dialog.getByLabel('Paste two columns from a spreadsheet', { exact: true }).fill(Array.from({ length: 20 }, (_, index) => 'Category ' + (index + 1) + '\t100').join('\n'))
  await dialog.getByRole('button', { name: 'Replace data', exact: true }).click()
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
  const figure = preview(page).locator('figure[data-markword-visual=column]')
  await expect(figure).toBeVisible()
  const geometry = await figure.evaluate(element => {
    const labels = Array.from(element.querySelectorAll('svg text')).filter(label => label.textContent?.startsWith('Category'))
    const overlap = labels.slice(1).map((label, index) => labels[index].getBoundingClientRect().right - label.getBoundingClientRect().left)
    return { labels: labels.length, overlap, documentWidth: element.ownerDocument.documentElement.scrollWidth, viewport: element.ownerDocument.documentElement.clientWidth }
  })
  expect(geometry.labels).toBe(20)
  expect(Math.max(...geometry.overlap)).toBeLessThanOrEqual(0.5)
  expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewport)
  const plot = figure.locator('[data-markword-chart-viewport]')
  expect(await plot.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(figure.locator('tbody tr')).toHaveCount(20)
})

test('a flowchart return connection travels outside the unrelated middle step', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Add content', { exact: true }).selectOption('flowchart')
  const dialog = page.getByRole('dialog', { name: 'Edit diagram', exact: true })
  await dialog.getByRole('button', { name: 'Add connection', exact: true }).click()
  await dialog.getByLabel('Connection 3 from', { exact: true }).selectOption('node-3')
  await dialog.getByLabel('Connection 3 to', { exact: true }).selectOption('node-1')
  await dialog.getByLabel('Connection 3 label', { exact: true }).fill('Review')
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
  const svg = preview(page).locator('figure[data-markword-visual=flowchart] svg')
  await expect(svg).toBeVisible()
  const collisions = await svg.evaluate(element => {
    const path = element.querySelectorAll<SVGPathElement>('path[stroke]')[2]
    const middle = element.querySelectorAll<SVGRectElement>('rect[stroke]')[1].getBBox()
    const length = path.getTotalLength()
    let hits = 0
    for (let index = 0; index <= 200; index++) {
      const point = path.getPointAtLength(length * index / 200)
      if (point.x > middle.x && point.x < middle.x + middle.width && point.y > middle.y && point.y < middle.y + middle.height) hits++
    }
    return hits
  })
  expect(collisions).toBe(0)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(svg).toContainText('Review')
})
