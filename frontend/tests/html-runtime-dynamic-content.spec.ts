import { devices, type Page, type Route } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import { expect, freshTest as test } from './shared-workspace-fixture'

const source = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:16px/1.5 system-ui;margin:16px}input{max-width:100%}li{padding:8px}button{margin:4px}</style></head><body>
<h1>家庭預算</h1><label>新增項目 <input id="item"></label><button id="add">新增</button>
<ul id="items"><li><span>伙食</span><button class="remove">刪除</button></li></ul>
<label>備註 <input id="memo"></label><output id="count">1</output>
<script>
const list = document.querySelector('#items');
document.querySelector('#add').onclick = () => {
  const field = document.querySelector('#item');
  if (!field.value.trim()) return;
  const row = document.createElement('li');
  const label = document.createElement('span');
  label.textContent = field.value;
  const remove = document.createElement('button');
  remove.className = 'remove'; remove.textContent = '刪除';
  row.append(label, remove); list.append(row); field.value = '';
  document.querySelector('#count').textContent = String(list.children.length);
};
list.onclick = event => {
  if (event.target.matches('.remove')) {
    event.target.closest('li').remove();
    document.querySelector('#count').textContent = String(list.children.length);
  }
};
</script></body></html>`
const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')

async function open(page: Page, content = source) {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Budget.html', mimeType: 'text/html', buffer: Buffer.from(content) })
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('家庭預算')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).locator('#items li')).toHaveCount(1)
}

test('manual Save shows progress before the interactive frame replies and saves its latest value', async ({ page, request }) => {
  await open(page)
  const status = page.locator('.save-status')
  await expect(status).toHaveText('Saved locally')
  // No input event or prior interaction, so only the explicit capture can save this value.
  await runtime(page).locator('#memo').evaluate((field: HTMLInputElement) => { field.value = '電費已核對' })
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeEnabled()
  const initialStatus = await save.evaluate((button: HTMLButtonElement) => new Promise(resolve => {
    // Observe the first commit before the iframe's postMessage can arrive.
    const observer = new MutationObserver(() => {
      observer.disconnect()
      resolve(document.querySelector('.save-status')?.textContent)
    })
    observer.observe(button, { attributes: true, attributeFilter: ['disabled'] })
    button.click()
  }))
  expect(initialStatus).toBe('Saving…')
  await expect(status).toHaveText('Saved locally')
  const id = new URL(page.url()).searchParams.get('document')
  expect((await (await request.get('/api/workspace/drafts/' + id)).json()).content).toContain('電費已核對')
  await page.reload()
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).locator('#memo')).toHaveValue('電費已核對')
})

test('export while switching to Edit page keeps the final interactive values', async ({ page }, testInfo) => {
  await open(page)
  await runtime(page).locator('#memo').fill('當月')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await runtime(page).locator('#memo').evaluate((field: HTMLInputElement) => { field.value = '當月最新' })
  const pending = page.waitForEvent('download')
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('.html-mode-toggle')!.click()
    document.querySelector<HTMLButtonElement>('.export-trigger')!.click()
    // The mode switch receives its reply first. React hasn't unmounted the frame yet.
    window.addEventListener('message', function exportOnCapture(event) {
      if (event.data?.kind !== 'snapshot' || !event.data.requestId) return
      window.removeEventListener('message', exportOnCapture)
      const portable = Array.from(document.querySelectorAll<HTMLButtonElement>('.export-menu button'))
        .find(button => button.textContent?.includes('Portable HTML'))
      portable!.click()
    })
  })
  const file = testInfo.outputPath('portable.html')
  await (await pending).saveAs(file)
  const portable = await page.context().newPage()
  await portable.goto(pathToFileURL(file).href)
  await expect(portable.locator('#memo')).toHaveValue('當月最新')
})

test('added and removed list rows survive save, a fresh mobile device and portable export', async ({ page, browser, baseURL }, testInfo) => {
  await open(page)
  const frame = runtime(page)
  await frame.locator('#item').fill('交通')
  await frame.locator('#add').click()
  await frame.locator('#item').fill('房租')
  await frame.locator('#add').click()
  await expect(frame.locator('#items li span')).toHaveText(['伙食', '交通', '房租'])
  await frame.locator('#items li').first().getByRole('button', { name: '刪除' }).click()
  await frame.locator('#memo').fill('本月已整理')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')

  const mobileContext = await browser.newContext({ ...devices['Pixel 7'], baseURL, locale: 'en' })
  try {
    const mobile = await mobileContext.newPage()
    await mobile.goto(page.url())
    await expect(mobile.frameLocator('iframe[title="HTML page preview"]').locator('#items li span')).toHaveText(['交通', '房租'])
    await mobile.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    const mobileFrame = runtime(mobile)
    await expect(mobileFrame.locator('#items li span')).toHaveText(['交通', '房租'])
    await expect(mobileFrame.locator('#memo')).toHaveValue('本月已整理')
    await mobileFrame.locator('#items li').first().getByRole('button', { name: '刪除' }).click()
    await mobileFrame.locator('#item').fill('電費')
    await mobileFrame.locator('#add').click()
    await expect(mobileFrame.locator('#items li span')).toHaveText(['房租', '電費'])
    await expect(mobileFrame.locator('#count')).toHaveText('2')
    await mobile.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(mobile.locator('.save-status')).toHaveText('Saved locally')
    await mobile.screenshot({ path: testInfo.outputPath('dynamic-list-mobile.png') })

    await mobile.getByRole('button', { name: 'Export', exact: true }).click()
    const pending = mobile.waitForEvent('download')
    await mobile.getByRole('button', { name: /^Portable HTML/ }).click()
    const file = testInfo.outputPath('budget.html')
    await (await pending).saveAs(file)
    const offline = await browser.newContext({ offline: true })
    try {
      const portable = await offline.newPage()
      await portable.goto(pathToFileURL(file).href)
      await expect(portable.locator('#items li span')).toHaveText(['房租', '電費'])
      await portable.locator('#items li').first().getByRole('button', { name: '刪除' }).click()
      await expect(portable.locator('#items li span')).toHaveText(['電費'])
      await portable.locator('#item').fill('網路')
      await portable.locator('#add').click()
      await expect(portable.locator('#items li span')).toHaveText(['電費', '網路'])
    } finally { await offline.close() }
    await mobile.reload()
    await expect(mobile.frameLocator('iframe[title="HTML page preview"]').locator('#items li span')).toHaveText(['房租', '電費'])
  } finally { await mobileContext.close() }
})

test('removing every row stays empty after reopening and the next addition still works', async ({ page }) => {
  await open(page)
  await runtime(page).locator('#items button').click()
  await expect(runtime(page).locator('#items li')).toHaveCount(0)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await expect(runtime(page).locator('h1')).toHaveText('家庭預算')
  await expect(runtime(page).locator('#items li')).toHaveCount(0)
  await runtime(page).locator('#item').fill('重新開始')
  await runtime(page).locator('#add').click()
  await expect(runtime(page).locator('#items li span')).toHaveText(['重新開始'])
})


test('nested row controls and edited text survive startup rendering and keep delegated actions', async ({ page, browser, baseURL }) => {
  const nested = source.replace('row.append(label, remove);', `
    const amount = document.createElement('input'); amount.type = 'number'; amount.value = '0'; amount.setAttribute('aria-label', '金額');
    const paid = document.createElement('input'); paid.type = 'checkbox'; paid.setAttribute('aria-label', '已付');
    const plan = document.createElement('select'); plan.setAttribute('aria-label', '付款方式'); plan.innerHTML = '<option>現金</option><option>轉帳</option>';
    label.contentEditable = 'true'; row.append(label, amount, paid, plan, remove);`)
    .replace("const list = document.querySelector('#items');", `const list = document.querySelector('#items');
    window.addEventListener('load', () => { list.innerHTML = '<li><span>伙食</span><button class="remove">刪除</button></li>' });`)
  await open(page, nested)
  await runtime(page).locator('#item').fill('電費')
  await runtime(page).locator('#add').click()
  const row = runtime(page).locator('#items li').last()
  await row.getByRole('spinbutton', { name: '金額' }).fill('875')
  await row.getByRole('checkbox', { name: '已付' }).check()
  await row.locator('span').fill('十二月電費')
  await row.getByRole('combobox', { name: '付款方式' }).selectOption({ label: '轉帳' })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const context = await browser.newContext({ baseURL, locale: 'en' })
  try {
    const reopened = await context.newPage()
    await reopened.goto(page.url())
    await expect(reopened.frameLocator('iframe[title="HTML page preview"]').locator('#items li span')).toHaveText(['伙食', '十二月電費'])
    await reopened.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    const restored = runtime(reopened).locator('#items li').last()
    await expect(restored.getByRole('spinbutton', { name: '金額' })).toHaveValue('875')
    await expect(restored.getByRole('checkbox', { name: '已付' })).toBeChecked()
    await expect(restored.getByRole('combobox', { name: '付款方式' })).toHaveValue('轉帳')
    await restored.locator('span').fill('電費已核對')
    await restored.getByRole('combobox', { name: '付款方式' }).selectOption({ label: '現金' })
    await restored.getByRole('checkbox', { name: '已付' }).uncheck()
    await restored.getByRole('spinbutton', { name: '金額' }).fill('950')
    await reopened.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(reopened.locator('.save-status')).toHaveText('Saved locally')
    await reopened.reload()
    await reopened.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(runtime(reopened).getByRole('spinbutton', { name: '金額' })).toHaveValue('950')
    await expect(runtime(reopened).getByRole('checkbox', { name: '已付' })).not.toBeChecked()
    await expect(runtime(reopened).locator('#items li span').last()).toHaveText('電費已核對')
    await expect(runtime(reopened).getByRole('combobox', { name: '付款方式' })).toHaveValue('現金')
    await reopened.getByRole('button', { name: 'Edit page', exact: true }).click()
    const visual = reopened.frameLocator('iframe[title="HTML page preview"]')
    await visual.getByRole('spinbutton', { name: '金額' }).fill('1100')
    await visual.getByRole('combobox', { name: '付款方式' }).selectOption({ label: '轉帳' })
    await visual.getByRole('checkbox', { name: '已付' }).check()
    await reopened.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(reopened.locator('.save-status')).toHaveText('Saved locally')
    await reopened.reload()
    await expect(visual.locator('#items li span')).toHaveText(['伙食', '電費已核對'])
    await expect(visual.getByRole('spinbutton', { name: '金額' })).toHaveValue('1100')
    await expect(visual.getByRole('combobox', { name: '付款方式' })).toHaveValue('轉帳')
    await expect(visual.getByRole('checkbox', { name: '已付' })).toBeChecked()
    await reopened.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await runtime(reopened).locator('#items li').last().getByRole('button', { name: '刪除' }).click()
    await expect(runtime(reopened).locator('#items li span')).toHaveText(['伙食'])
  } finally { await context.close() }
})

test('saved rows exist when page scripts bind per-item listeners on reopening', async ({ page, browser, baseURL }, testInfo) => {
  const bound = source.replace("list.onclick = event => {", "document.querySelectorAll('#items .remove').forEach(button => button.addEventListener('click', () => { button.closest('li').remove() }));\nlist.onclick = event => {")
  await open(page, bound)
  await runtime(page).locator('#item').fill('交通')
  await runtime(page).locator('#add').click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const context = await browser.newContext({ baseURL, locale: 'en' })
  try {
    const reopened = await context.newPage()
    await reopened.goto(page.url())
    await reopened.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(runtime(reopened).locator('#items li span')).toHaveText(['伙食', '交通'])
    await reopened.getByRole('button', { name: 'Export', exact: true }).click()
    const pending = reopened.waitForEvent('download')
    await reopened.getByRole('button', { name: /^Portable HTML/ }).click()
    const file = testInfo.outputPath('direct-listeners.html')
    await (await pending).saveAs(file)
    const offline = await browser.newContext({ offline: true })
    try {
      const portable = await offline.newPage()
      await portable.goto(pathToFileURL(file).href)
      await expect(portable.locator('#items li span')).toHaveText(['伙食', '交通'])
      await portable.locator('#items .remove').last().evaluate(element => element.addEventListener('click', event => event.stopPropagation()))
      await portable.locator('#items .remove').last().click()
      await expect(portable.locator('#items li span')).toHaveText(['伙食'])
    } finally { await offline.close() }
    // Only the direct listener handles this click; stop bubbling before the list.
    await runtime(reopened).locator('#items .remove').last().evaluate(element => element.addEventListener('click', event => event.stopPropagation()))
    await runtime(reopened).locator('#items .remove').last().click()
    await expect(runtime(reopened).locator('#items li span')).toHaveText(['伙食'])
  } finally { await context.close() }
})

test('source edits replace saved list content instead of reviving the old rows', async ({ page }) => {
  await open(page)
  await runtime(page).locator('#item').fill('交通')
  await runtime(page).locator('#add').click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.getByRole('button', { name: 'Edit page', exact: true }).click()
  await page.getByRole('button', { name: 'Command palette', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search commands', exact: true }).fill('Download source')
  const pending = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  const chunks: Buffer[] = []
  for await (const chunk of (await (await pending).createReadStream())!) chunks.push(Buffer.from(chunk))
  await page.getByRole('button', { name: 'Split', exact: true }).click()
  await page.locator('.cm-content').fill(Buffer.concat(chunks).toString().replace('<span>伙食</span>', '<span>每日飲食</span>'))
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('#items li span')).toHaveText(['每日飲食'])
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await runtime(page).locator('#item').fill('新項目')
  await runtime(page).locator('#add').click()
  await expect(runtime(page).locator('#items li span')).toHaveText(['每日飲食', '新項目'])
})


test('a saved list and an independent field edited offline on two machines both survive sync', async ({ page, browser, baseURL }) => {
  await open(page)
  const context = await browser.newContext({ baseURL, locale: 'en' })
  try {
    const other = await context.newPage()
    await other.goto(page.url())
    await other.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(runtime(other).locator('#items li span')).toHaveText(['伙食'])
    let blocked = 0
    const disconnect = async (route: Route) => { blocked++; await route.abort('internetdisconnected') }
    await Promise.all([page, other].map(client => client.route('**/api/workspace/drafts/*/sync', disconnect)))
    await runtime(page).locator('#item').fill('交通')
    await runtime(page).locator('#add').click()
    await runtime(other).locator('#memo').fill('第二台電腦更新備註')
    await expect.poll(() => blocked).toBeGreaterThanOrEqual(2)
    await Promise.all([page, other].map(client => client.unroute('**/api/workspace/drafts/*/sync', disconnect)))
    await expect(runtime(other).locator('#items li span')).toHaveText(['伙食', '交通'])
    await expect(runtime(page).locator('#memo')).toHaveValue('第二台電腦更新備註')
    for (const client of [page, other]) {
      await expect(client.locator('.save-status')).toHaveText('Saved locally')
      await client.reload()
      const frame = client.frameLocator('iframe[title="HTML page preview"]')
      await expect(frame.locator('#items li span')).toHaveText(['伙食', '交通'])
      await expect(frame.locator('#memo')).toHaveValue('第二台電腦更新備註')
    }
  } finally { await context.close() }
})


test('rows added to an HTML table with an implicit tbody survive reopening and export', async ({ page, browser }, testInfo) => {
  const table = '<!doctype html><html><head><title>Ledger</title></head><body><h1>家庭預算</h1><table id="ledger"><tr><th>項目</th><th>金額</th></tr></table><button id="add">新增</button><script>document.querySelector("#add").onclick=()=>{const row=document.querySelector("#ledger").insertRow();row.insertCell().textContent="電費";row.insertCell().textContent="950";};</script></body></html>'
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Ledger.html', mimeType: 'text/html', buffer: Buffer.from(table) })
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('家庭預算')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await runtime(page).locator('#add').click()
  await expect(runtime(page).locator('#ledger td')).toHaveText(['電費', '950'])
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('#ledger td')).toHaveText(['電費', '950'])
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name: /^Portable HTML/ }).click()
  const file = testInfo.outputPath('ledger.html')
  await (await pending).saveAs(file)
  const offline = await browser.newContext({ offline: true })
  try {
    const portable = await offline.newPage()
    await portable.goto(pathToFileURL(file).href)
    await expect(portable.locator('#ledger td')).toHaveText(['電費', '950'])
    await portable.locator('#add').click()
    await expect(portable.locator('#ledger td')).toHaveText(['電費', '950', '電費', '950'])
  } finally { await offline.close() }
})


for (const width of [1440, 360]) {
  test('visual edits and undo keep every saved runtime row at ' + width + 'px', async ({ page, browser }, testInfo) => {
    await page.setViewportSize({ width, height: width === 360 ? 740 : 900 })
    await open(page)
    for (const label of ['交通', '電費']) {
      await runtime(page).locator('#item').fill(label)
      await runtime(page).locator('#add').click()
    }
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    await page.getByRole('button', { name: 'Edit page', exact: true }).click()
    const preview = page.frameLocator('iframe[title="HTML page preview"]')
    await expect(preview.locator('#items li span')).toHaveText(['伙食', '交通', '電費'])
    await preview.locator('#items li').first().locator('[contenteditable]').first().fill('每日飲食')
    await preview.locator('#items li').nth(1).locator('[contenteditable]').first().fill('通勤交通')
    // A second visual field must not revive stale saved markup from the model.
    await preview.locator('h1 [contenteditable]').first().fill('本月預算')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    await page.reload()
    await expect(preview.locator('#items li span')).toHaveText(['每日飲食', '通勤交通', '電費'])
    await expect(preview.locator('h1')).toHaveText('本月預算')
    await preview.locator('#items li').last().locator('[contenteditable]').first().fill('電費待核對')
    await page.keyboard.press('Control+z')
    await expect(preview.locator('#items li span')).toHaveText(['每日飲食', '通勤交通', '電費'])
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(runtime(page).locator('#items li span')).toHaveText(['每日飲食', '通勤交通', '電費'])
    await runtime(page).locator('#items li').last().getByRole('button', { name: '刪除' }).click()
    await expect(runtime(page).locator('#items li span')).toHaveText(['每日飲食', '通勤交通'])
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    const pending = page.waitForEvent('download')
    await page.getByRole('button', { name: /^Portable HTML/ }).click()
    const file = testInfo.outputPath('edited-budget.html')
    await (await pending).saveAs(file)
    const context = await browser.newContext({ offline: true })
    try {
      const portable = await context.newPage()
      await portable.goto(pathToFileURL(file).href)
      await expect(portable.locator('#items li span')).toHaveText(['每日飲食', '通勤交通'])
      await expect(portable.locator('h1')).toHaveText('本月預算')
      await portable.locator('#item').fill('房租')
      await portable.locator('#add').click()
      await expect(portable.locator('#items li span')).toHaveText(['每日飲食', '通勤交通', '房租'])
    } finally { await context.close() }
  })
}


test('edits and row actions during slow asset loading survive startup and saving', async ({ page, browser, baseURL }) => {
  const imageUrl = 'https://slow-image.example.test/budget.svg*'
  const image = { contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>' }
  const nested = source.replace('row.append(label, remove);', `
    const amount = document.createElement('input'); amount.type = 'number'; amount.value = '0'; amount.setAttribute('aria-label', '金額');
    const paid = document.createElement('input'); paid.type = 'checkbox'; paid.setAttribute('aria-label', '已付');
    const plan = document.createElement('select'); plan.setAttribute('aria-label', '付款方式'); plan.innerHTML = '<option>現金</option><option>轉帳</option>';
    label.contentEditable = 'true'; row.append(label, amount, paid, plan, remove);`)
    .replace("const list = document.querySelector('#items');", `const list = document.querySelector('#items');
    const image = document.createElement('img'); image.src = 'https://slow-image.example.test/budget.svg?' + Math.random(); document.body.append(image);
    window.addEventListener('load', () => { list.innerHTML = '<li><span>伙食</span><button class="remove">刪除</button></li>' });`)
  await page.route(imageUrl, route => route.fulfill(image))
  await open(page, nested)
  await expect.poll(() => runtime(page).locator('body').evaluate(() => document.readyState)).toBe('complete')
  await runtime(page).locator('#item').fill('電費')
  await runtime(page).locator('#add').click()
  const original = runtime(page).locator('#items li').last()
  await original.getByRole('spinbutton', { name: '金額' }).fill('875')
  await original.getByRole('checkbox', { name: '已付' }).check()
  await original.getByRole('combobox', { name: '付款方式' }).selectOption({ label: '轉帳' })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const context = await browser.newContext({ baseURL, locale: 'en' })
  let hold = false
  let release: (() => void) | undefined
  try {
    const reopened = await context.newPage()
    await reopened.route(imageUrl, async route => {
      if (hold) await new Promise<void>(resolve => { release = resolve })
      await route.fulfill(image)
    })
    await reopened.goto(page.url())
    await expect(reopened.frameLocator('iframe[title="HTML page preview"]').getByRole('spinbutton', { name: '金額' })).toHaveValue('875')
    hold = true
    await reopened.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect.poll(() => Boolean(release)).toBe(true)
    const edited = runtime(reopened).locator('#items li').last()
    await expect(edited.getByRole('spinbutton', { name: '金額' })).toHaveValue('875')
    await edited.locator('span').fill('電費已核對')
    await edited.getByRole('combobox', { name: '付款方式' }).selectOption({ label: '現金' })
    await edited.getByRole('checkbox', { name: '已付' }).uncheck()
    await edited.getByRole('spinbutton', { name: '金額' }).fill('950')
    await runtime(reopened).locator('#item').fill('網路')
    await runtime(reopened).locator('#add').click()
    await runtime(reopened).locator('#items li').last().getByRole('spinbutton', { name: '金額' }).fill('200')
    await runtime(reopened).locator('#items li').first().getByRole('button', { name: '刪除' }).click()
    expect(await runtime(reopened).locator('body').evaluate(() => document.readyState)).toBe('interactive')
    hold = false
    release!()
    await expect.poll(() => runtime(reopened).locator('body').evaluate(() => document.readyState)).toBe('complete')
    await expect(runtime(reopened).locator('#items li span')).toHaveText(['電費已核對', '網路'])
    await expect(runtime(reopened).getByRole('spinbutton', { name: '金額' }).nth(0)).toHaveValue('950')
    await expect(runtime(reopened).getByRole('spinbutton', { name: '金額' }).nth(1)).toHaveValue('200')
    await expect(runtime(reopened).getByRole('checkbox', { name: '已付' }).first()).not.toBeChecked()
    await expect(runtime(reopened).getByRole('combobox', { name: '付款方式' }).first()).toHaveValue('現金')
    await reopened.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(reopened.locator('.save-status')).toHaveText('Saved locally')
    await reopened.reload()
    const visual = reopened.frameLocator('iframe[title="HTML page preview"]')
    await expect(visual.locator('#items li span')).toHaveText(['電費已核對', '網路'])
    await expect(visual.getByRole('spinbutton', { name: '金額' }).nth(0)).toHaveValue('950')
    await expect(visual.getByRole('spinbutton', { name: '金額' }).nth(1)).toHaveValue('200')
    await reopened.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expect(runtime(reopened).locator('#items li span')).toHaveText(['電費已核對', '網路'])
    await expect(runtime(reopened).getByRole('spinbutton', { name: '金額' }).nth(0)).toHaveValue('950')
    await expect(runtime(reopened).getByRole('spinbutton', { name: '金額' }).nth(1)).toHaveValue('200')
  } finally { hold = false; release?.(); await context.close() }
})
