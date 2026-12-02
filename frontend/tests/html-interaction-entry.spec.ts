import { expect, freshTest as test } from './shared-workspace-fixture'

for (const locale of ['en', 'zh-TW']) {
  test(`mobile interaction entry has a readable action and keeps edits in ${locale}`, async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await page.addInitScript(locale => { if (window === window.top) localStorage.setItem('markword.preference.locale', locale) }, locale)
    const source = '<!doctype html><html><body><h1>Weekly plan</h1><label>Minutes <input id="minutes" type="number" value="30"></label><button id="calculate">Calculate</button><output id="total">210</output><script>document.getElementById("calculate").onclick=()=>document.getElementById("total").textContent=Number(document.getElementById("minutes").value)*7;</script></body></html>'
    expect((await request.post('/api/workspace/drafts/current', { data: { content: source, metadata: { mode: 'html' }, expectedVersion: null } })).ok()).toBe(true)
    await page.goto('/')
    const chinese = locale === 'zh-TW'
    const interact = page.getByRole('button', { name: chinese ? '互動預覽' : 'Interactive preview', exact: true })
    await expect(interact.getByText(chinese ? '互動' : 'Interact', { exact: true })).toBeVisible()
    await expect(interact).toBeInViewport()
    expect(await page.locator('.html-edit-toolbar').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await interact.click()
    const frame = page.frameLocator(`iframe[title="${chinese ? 'HTML 互動預覽' : 'Interactive HTML preview'}"]`).frameLocator('iframe')
    await frame.locator('#minutes').fill('45')
    await frame.getByRole('button', { name: 'Calculate', exact: true }).click()
    await expect(frame.locator('#total')).toHaveText('315')
    const edit = page.getByRole('button', { name: chinese ? '編輯頁面' : 'Edit page', exact: true })
    await expect(edit.getByText(chinese ? '編輯' : 'Edit', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('mobile-interaction.png') })
    await edit.click()
    const preview = page.frameLocator(`iframe[title="${chinese ? 'HTML 頁面預覽' : 'HTML page preview'}"]`)
    await expect(preview.locator('#total')).toHaveText('315')
    await page.reload()
    await expect(preview.locator('#minutes')).toHaveValue('45')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}
