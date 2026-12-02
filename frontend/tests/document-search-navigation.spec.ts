import { expect, freshTest as test } from './shared-workspace-fixture'

for (const width of [1440, 390]) {
  for (const mode of ['markdown', 'html']) {
    test('library search opens and edits the matching ' + mode + ' passage at ' + width + 'px', async ({ page, request }, testInfo) => {
      await page.setViewportSize({ width, height: 844 })
      const paragraphs = Array.from({ length: 45 }, (_, i) => 'Paragraph ' + (i + 1) + ': background notes to scroll past.')
      const content = mode === 'html'
        ? '<!doctype html><html><head><style>body{padding:24px;line-height:1.6}</style><script>window.keep = "needle";</script></head><body><h1>Long report</h1>'
          + paragraphs.map(text => '<p>' + text + '</p>').join('') + '<p>Before needle after.</p><p>Another needle here.</p></body></html>'
        : '# Long report\n\n' + paragraphs.join('\n\n') + '\n\nBefore needle after.\n\nAnother needle here.\n'
      for (const [id, source, metadata] of [
        ['current', '# Start\n\nKeep this document.', { mode: 'markdown' }],
        ['doc-result', content, { mode, folder: 'Reading' }],
      ] as const) expect((await request.post('/api/workspace/drafts/' + id, { data: { content: source, metadata, expectedVersion: null } })).ok()).toBe(true)
      await page.goto('/')
      const library = page.getByRole('complementary', { name: 'Documents', exact: true })
      if (!await library.isVisible()) await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
      await library.getByRole('searchbox', { name: 'Search documents' }).fill('Reading needle')
      await library.locator('.document-list__open').click()
      const find = page.getByRole('textbox', { name: 'Find in document', exact: true })
      await expect(find).toHaveValue('needle')
      await expect(page.locator('.visual-search output')).toHaveText('1 of 2')
      if (width < 900) await expect(page.getByRole('dialog', { name: 'Documents', exact: true })).toHaveCount(0)
      const paragraph = mode === 'html'
        ? page.frameLocator('iframe[title="HTML page preview"]').locator('p').filter({ hasText: 'Before needle after.' })
        : page.locator('.markdown-body p').filter({ hasText: 'Before needle after.' })
      await expect(paragraph).toBeInViewport()
      await page.screenshot({ path: testInfo.outputPath('matched-passage.png') })
      await page.getByRole('button', { name: 'Close search', exact: true }).click()
      await page.keyboard.insertText('revised')
      await expect(paragraph).toHaveCount(0)
      const revised = mode === 'html'
        ? page.frameLocator('iframe[title="HTML page preview"]').locator('p').filter({ hasText: 'Before revised after.' })
        : page.locator('.markdown-body p').filter({ hasText: 'Before revised after.' })
      await expect(revised).toBeVisible()
      await expect.poll(async () => (await (await request.get('/api/workspace/drafts/doc-result')).json()).content).toBe(content.replace('Before needle after.', 'Before revised after.'))
      await page.reload()
      await expect(revised).toBeVisible()
      expect((await (await request.get('/api/workspace/drafts/current')).json()).content).toBe('# Start\n\nKeep this document.')
    })
  }
}

test('a title-only library match opens the document without an empty find panel', async ({ page, request }) => {
  await request.post('/api/workspace/drafts/current', { data: { content: '# Start', metadata: { mode: 'markdown' }, expectedVersion: null } })
  await request.post('/api/workspace/drafts/named', { data: { content: '# Body\n\nDifferent content.', metadata: { mode: 'markdown', name: 'Special title' }, expectedVersion: null } })
  await page.goto('/')
  const library = page.getByRole('complementary', { name: 'Documents', exact: true })
  if (!await library.isVisible()) await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  await library.getByRole('searchbox', { name: 'Search documents' }).fill('Special')
  await library.locator('.document-list__open').click()
  await expect(page.locator('.document-heading')).toContainText('Special title')
  await expect(page.getByRole('textbox', { name: 'Find in document', exact: true })).toHaveCount(0)
})
