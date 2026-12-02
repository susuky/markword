import { expect, freshTest as test } from './shared-workspace-fixture'

for (const width of [1440, 390]) {
  test(`browser history returns to the first document and preserves its forward destination at ${width}px`, async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width, height: 844 })
    for (const [id, content] of [['current', '# First notes\n\nFirst document only.'], ['doc-second', '# Second notes\n\nSecond document only.']]) {
      expect((await request.post('/api/workspace/drafts/' + id, { data: { content, metadata: { mode: 'markdown' }, expectedVersion: null } })).ok()).toBe(true)
    }
    await page.goto('/')
    await expect(page.locator('.document-heading')).toContainText('First notes')
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
    const documents = page.getByRole('complementary', { name: 'Documents', exact: true })
    if (!await documents.isVisible()) await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
    await documents.locator('.document-list__open').filter({ hasText: 'Second notes' }).click()
    await expect(page.locator('.document-heading')).toContainText('Second notes')
    await expect(page).toHaveURL(/document=doc-second/)
    await page.goBack()
    await expect(page.locator('.document-heading')).toContainText('First notes', { timeout: 2500 })
    await expect(page.locator('.markdown-body')).toContainText('First document only.')
    await expect(page.locator('.markdown-body')).not.toContainText('Second document only.')
    await expect(page).toHaveURL(/document=current$/)
    await page.screenshot({ path: testInfo.outputPath('after-back.png') })
    await page.locator('.markdown-body p [data-markdown-edit-text]').fill('First revised from history.')
    await page.goForward()
    await expect(page.locator('.document-heading')).toContainText('Second notes')
    await expect(page.locator('.markdown-body')).toContainText('Second document only.')
    await expect.poll(async () => (await (await request.get('/api/workspace/drafts/current')).json()).content).toBe('# First notes\n\nFirst revised from history.')
    const second = await (await request.get('/api/workspace/drafts/doc-second')).json()
    expect(second.content).toBe('# Second notes\n\nSecond document only.')
    await page.screenshot({ path: testInfo.outputPath('after-forward.png') })
    await page.goBack()
    await expect(page.locator('.markdown-body')).toContainText('First revised from history.')
    await page.reload()
    await expect(page.locator('.document-heading')).toContainText('First notes')
    await expect(page.locator('.markdown-body')).toContainText('First revised from history.')
  })
}
