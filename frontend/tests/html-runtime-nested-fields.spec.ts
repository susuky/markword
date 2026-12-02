import { type Page, type Route } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import { expect, freshTest as test } from './shared-workspace-fixture'

const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')
const row = (page: Page, index = 1) => runtime(page).locator('[data-row="' + index + '"]')

for (const hasIds of [true, false]) {
  test('two machines preserve independent fields inside saved rows ' + (hasIds ? 'with IDs' : 'without IDs'), async ({ page, browser, baseURL, request }, testInfo) => {
    if (!hasIds) await page.context().addInitScript(() => { Object.defineProperty(Crypto.prototype, 'randomUUID', { value: undefined }) })
    const source = `<!doctype html><html><head><title>Rows</title></head><body><h1>Rows</h1><ul id="rows"></ul><button id="add">Add row</button><button id="move">Move last first</button><script>
const list = document.getElementById('rows');
window.bootValues = [...list.querySelectorAll('input')].map(input => input.value);
document.getElementById('add').onclick = () => {
  const index = list.children.length + 1;
  const row = document.createElement('li'); row.dataset.row = String(index);
  const amount = document.createElement('input'); amount.value = '10'; amount.setAttribute('aria-label', 'Amount');
  const memo = document.createElement('input'); memo.value = 'Initial'; memo.setAttribute('aria-label', 'Memo');
  if (${hasIds}) { amount.id = 'amount-' + index; memo.id = 'memo-' + index; }
  row.append(amount, memo); list.append(row);
};
document.getElementById('move').onclick = () => list.prepend(list.lastElementChild);
</script></body></html>`
    expect((await request.post('/api/workspace/drafts/current', { data: { content: source, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
    await page.goto('/')
    await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await runtime(page).locator('#add').click()
    await runtime(page).locator('#add').click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    const context = await browser.newContext({ baseURL, locale: 'en' })
    try {
      const other = await context.newPage()
      await other.goto(page.url())
      await other.getByRole('button', { name: 'Interactive preview', exact: true }).click()
      await expect(row(other).getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('10')
      let blocked = 0
      const disconnect = async (route: Route) => { blocked++; await route.abort('internetdisconnected') }
      await Promise.all([page, other].map(client => client.route('**/api/workspace/drafts/current/sync', disconnect)))
      await row(page).getByRole('textbox', { name: 'Amount', exact: true }).fill('27')
      await row(other).getByRole('textbox', { name: 'Memo', exact: true }).fill('Work on other device')
      await expect.poll(() => blocked).toBeGreaterThanOrEqual(2)
      await Promise.all([page, other].map(client => client.unroute('**/api/workspace/drafts/current/sync', disconnect)))
      await Promise.all([page, other].map(client => client.getByRole('button', { name: 'Save', exact: true }).click()))
      for (const client of [page, other]) {
        await expect(client.locator('.save-status')).toHaveText('Saved locally')
        await expect(row(client).getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('27')
        await expect(row(client).getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('Work on other device')
      }
      // A scalar edit must not replace a concurrent structural addition.
      blocked = 0
      await Promise.all([page, other].map(client => client.route('**/api/workspace/drafts/current/sync', disconnect)))
      await runtime(page).locator('#add').click()
      await row(other).getByRole('textbox', { name: 'Memo', exact: true }).fill('Work after adding a row')
      await expect.poll(() => blocked).toBeGreaterThanOrEqual(2)
      await Promise.all([page, other].map(client => client.unroute('**/api/workspace/drafts/current/sync', disconnect)))
      await Promise.all([page, other].map(client => client.getByRole('button', { name: 'Save', exact: true }).click()))
      for (const client of [page, other]) {
        await expect(runtime(client).locator('#rows li')).toHaveCount(3)
        await expect(row(client).getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('27')
        await expect(row(client).getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('Work after adding a row')
      }
      // Persistent identity must survive a changed row order.
      await runtime(other).locator('#move').click()
      await other.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(other.locator('.save-status')).toHaveText('Saved locally')
      await other.reload()
      await other.getByRole('button', { name: 'Interactive preview', exact: true }).click()
      await expect(runtime(other).locator('#rows li').first()).toHaveAttribute('data-row', '3')
      await expect(row(other).getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('27')
      await expect(row(other).getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('Work after adding a row')
      await expect(row(other, 2).getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('10')
      await other.getByRole('button', { name: 'Edit page', exact: true }).click()
      const visual = other.frameLocator('iframe[title="HTML page preview"]')
      await expect(visual.locator('[data-row="1"]').getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('27')
      await expect(visual.locator('[data-row="1"]').getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('Work after adding a row')
      await visual.locator('[data-row="1"]').getByRole('textbox', { name: 'Amount', exact: true }).fill('43')
      await other.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(other.locator('.save-status')).toHaveText('Saved locally')
      await other.reload()
      await other.getByRole('button', { name: 'Interactive preview', exact: true }).click()
      await expect(row(other).getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('43')
      await expect(row(other).getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('Work after adding a row')
      await other.getByRole('button', { name: 'Export', exact: true }).click()
      const pending = other.waitForEvent('download')
      await other.getByRole('button', { name: /^Portable HTML/ }).click()
      const file = testInfo.outputPath('nested-fields.html')
      await (await pending).saveAs(file)
      const offline = await browser.newContext({ offline: true })
      try {
        const portable = await offline.newPage()
        await portable.goto(pathToFileURL(file).href)
        await expect(portable.locator('[data-row="1"]').getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('43')
        await expect(portable.locator('[data-row="1"]').getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('Work after adding a row')
        expect(await portable.evaluate(() => (window as unknown as { bootValues: string[] }).bootValues)).toEqual(['10', 'Initial', '43', 'Work after adding a row', '10', 'Initial'])
      } finally { await offline.close() }
    } finally { await context.close() }
  })
}


test('duplicating an ID-less row keeps both rows independent after saving and reopening', async ({ page, browser, baseURL, request }) => {
  const source = '<!doctype html><html><head><title>Duplicate rows</title></head><body><h1>Duplicate rows</h1><ul id="rows"><li data-row="1"><input aria-label="Amount" value="10"><input aria-label="Memo" value="Original"></li></ul><button id="duplicate">Duplicate row</button><script>document.getElementById("duplicate").onclick=()=>{const list=document.getElementById("rows");const copy=list.querySelector("li").cloneNode(true);copy.dataset.row=String(list.children.length+1);list.prepend(copy);};</script></body></html>'
  expect((await request.post('/api/workspace/drafts/current', { data: { content: source, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
  await page.goto('/')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await row(page).getByRole('textbox', { name: 'Amount', exact: true }).fill('27')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await runtime(page).locator('#duplicate').click()
  await row(page, 2).getByRole('textbox', { name: 'Amount', exact: true }).fill('43')
  await row(page, 2).getByRole('textbox', { name: 'Memo', exact: true }).fill('Cloned row')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const context = await browser.newContext({ baseURL, locale: 'en' })
  try {
    const reopened = await context.newPage()
    await reopened.goto(page.url())
    await reopened.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(row(reopened).getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('27')
    await expect(row(reopened).getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('Original')
    await expect(row(reopened, 2).getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('43')
    await expect(row(reopened, 2).getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('Cloned row')
    await row(reopened).getByRole('textbox', { name: 'Memo', exact: true }).fill('Changed original')
    await reopened.getByRole('button', { name: 'Save', exact: true }).click()
    await reopened.reload()
    const visual = reopened.frameLocator('iframe[title="HTML page preview"]')
    await expect(visual.locator('[data-row="1"]').getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('Changed original')
    await expect(visual.locator('[data-row="2"]').getByRole('textbox', { name: 'Memo', exact: true })).toHaveValue('Cloned row')
  } finally { await context.close() }
})
