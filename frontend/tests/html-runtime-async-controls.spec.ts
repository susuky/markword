import type { Page } from '@playwright/test'
import { expect, freshTest as test } from './shared-workspace-fixture'

const source = '<!doctype html><html><head><title>Delayed form update</title></head><body><h1>Daily plan</h1><label>Note <textarea id="notes">Original note</textarea></label><label>Quantity <input id="quantity" type="number" value="2"></label><label>Done <input id="done" type="checkbox"></label><label>Plan <select id="plan"><option>Standard</option><option>Express</option></select></label><label>Time <select id="time"><option>Morning</option><option>Evening</option></select></label><button id="prepare">Prepare</button><script>document.getElementById("prepare").onclick=()=>{setTimeout(()=>{document.getElementById("notes").value="Prepared later";document.getElementById("quantity").value="7";document.getElementById("done").checked=true;document.getElementById("plan").selectedIndex=1;document.getElementById("time").options[1].selected=true;},250)};</script></body></html>'
const runtime = (page: Page) => page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')

async function expectPrepared(page: Page) {
  await expect(runtime(page).locator('#notes')).toHaveValue('Prepared later')
  await expect(runtime(page).locator('#quantity')).toHaveValue('7')
  await expect(runtime(page).locator('#done')).toBeChecked()
  await expect(runtime(page).locator('#plan')).toHaveValue('Express')
  await expect(runtime(page).locator('#time')).toHaveValue('Evening')
}

test('delayed programmatic form updates autosave and reopen on another device', async ({ page, request, browser, baseURL }) => {
  expect((await request.post('/api/workspace/drafts/current', { data: { content: source, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
  await page.goto('/')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  await runtime(page).locator('#prepare').click()
  await expectPrepared(page)
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  const mobile = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, locale: 'en' })
  try {
    const other = await mobile.newPage()
    await other.goto(page.url())
    await other.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expectPrepared(other)
    await page.reload()
    await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
    await expectPrepared(page)
  } finally { await mobile.close() }
})
