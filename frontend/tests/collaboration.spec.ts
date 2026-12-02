import type { APIRequestContext, Locator, Page, Route } from '@playwright/test'
import { expect, test as sharedTest } from './shared-workspace-fixture'

const test = sharedTest.extend<{ other: Page }>({
  other: async ({ browser, baseURL }, provide) => {
    const context = await browser.newContext({ baseURL, locale: 'en' })
    try { await provide(await context.newPage()) }
    finally { await context.close() }
  },
})

test.setTimeout(45_000)

const source = (page: Page) => page.locator('.editor-host .cm-line').allTextContents().then((lines) => lines.join('\n'))
const syncURL = (id: string) => `**/api/workspace/drafts/${id}/sync`
const stored = async (request: APIRequestContext, id = 'current'): Promise<string> => (await (await request.get(`/api/workspace/drafts/${id}`)).json()).content

async function seed(request: APIRequestContext, content: string, id = 'current', mode = 'markdown') {
  const response = await request.post(`/api/workspace/drafts/${id}`, {
    data: { content, metadata: { mode, theme: 'Light' }, expectedVersion: null },
  })
  expect(response.ok()).toBe(true)
}

async function open(page: Page, content: string, id = 'current') {
  await page.addInitScript((documentId) => {
    if (!localStorage.getItem('markword.preference.active-document')) {
      localStorage.setItem('markword.preference.active-document', JSON.stringify(documentId))
    }
  }, id)
  await page.goto('/')
  await expect(page).toHaveTitle('Markword')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.getByRole('button', { name: 'Split', exact: true }).click()
  await expect.poll(() => source(page)).toBe(content)
}

async function insert(page: Page, text: string, position: 'start' | 'end' | number = 'end') {
  await page.locator('.editor-host .cm-content').focus()
  await page.keyboard.press(position === 'end' ? 'Control+End' : 'Control+Home')
  if (typeof position === 'number') {
    for (let offset = 0; offset < position; offset++) await page.keyboard.press('ArrowRight')
  }
  await page.keyboard.insertText(text)
}

async function concurrent(pages: Page[], edit: () => Promise<unknown>, id = 'current') {
  let release!: () => void
  const ready = new Promise<void>((resolve) => { release = resolve })
  const hold = async (route: Route) => { await ready; await route.continue() }
  await Promise.all(pages.map((page) => page.route(syncURL(id), hold)))
  try { await edit() }
  finally {
    release()
    await Promise.all(pages.map((page) => page.unroute(syncURL(id), hold)))
  }
}

async function converged(pages: Page[], request: APIRequestContext, expected: string, id = 'current') {
  await expect.poll(() => stored(request, id)).toBe(expected)
  await Promise.all(pages.map(async (page) => {
    await expect.poll(() => source(page)).toBe(expected)
    await expect(page.locator('.save-status')).toHaveText('Saved locally')
  }))
}

async function merged(pages: Page[], request: APIRequestContext, fragments: string[]) {
  for (const fragment of fragments) await expect.poll(() => stored(request)).toContain(fragment)
  const content = await stored(request)
  for (const fragment of fragments) expect(content.split(fragment)).toHaveLength(2)
  await converged(pages, request, content)
  return content
}

test('independent browsers merge simultaneous source edits at different and identical positions and persist them', async ({ page, other, request, browser, baseURL }, testInfo) => {
  const initial = '# Shared document\n\nOriginal paragraph.'
  await seed(request, initial)
  await Promise.all([open(page, initial), open(other, initial)])
  const prefix = 'Written on computer A.\n\n'
  const suffix = '\n\nWritten on computer B.'
  await concurrent([page, other], () => Promise.all([
    insert(page, prefix, 'start'),
    insert(other, suffix),
  ]))
  await converged([page, other], request, prefix + initial + suffix)

  const first = ' [same-position A]'
  const second = ' [same-position B]'
  await concurrent([page, other], () => Promise.all([insert(page, first), insert(other, second)]))
  const content = await merged([page, other], request, [prefix, initial, suffix, first, second])
  await Promise.all([page.reload(), other.reload()])
  await converged([page, other], request, content)

  const fresh = await browser.newContext({ baseURL, locale: 'en' })
  try { await open(await fresh.newPage(), content) }
  finally { await fresh.close() }
  await page.screenshot({ path: testInfo.outputPath('collaboration-computer-a.png') })
  await other.screenshot({ path: testInfo.outputPath('collaboration-computer-b.png') })
})

test('offline edits survive reload and merge with edits made on another computer after reconnecting', async ({ page, other, request }) => {
  const initial = '# Offline recovery\n\nOriginal paragraph.'
  await seed(request, initial)
  await Promise.all([open(page, initial), open(other, initial)])
  let blocked = 0
  const disconnect = async (route: Route) => { blocked++; await route.abort('internetdisconnected') }
  await page.route(syncURL('current'), disconnect)
  const offline = '\n\nSaved while computer A was offline.'
  await insert(page, offline)
  await expect.poll(() => blocked).toBeGreaterThan(0)
  await page.reload()
  await expect.poll(() => source(page)).toBe(initial + offline)

  const online = '\n\nWritten on computer B while A was disconnected.'
  await insert(other, online)
  await converged([other], request, initial + online)
  await expect.poll(() => source(page)).toBe(initial + offline)
  await page.unroute(syncURL('current'), disconnect)
  const content = await merged([page, other], request, [initial, offline, online])
  await page.reload()
  await converged([page, other], request, content)
})

for (const [name, lineEnding] of [['CRLF', '\r\n'], ['CR', '\r']] as const) {
  test(`${name} documents preserve Chinese and emoji inserted around line breaks across clients and reload`, async ({ page, other, request }, testInfo) => {
    const errors: string[] = []
    for (const client of [page, other]) client.on('pageerror', (error) => errors.push(error.message))
    const lines = ['# Windows 換行 😀', '', '換行前🙂', '換行後🦊', '', '最後一段🐧。']
    const original = lines.join(lineEnding)
    const normalized = lines.join('\n')
    await seed(request, original)
    await Promise.all([open(page, normalized), open(other, normalized)])
    expect(await stored(request)).toBe(original)

    const insertOnLine = async (client: Page, line: string, text: string, edge: 'Home' | 'End') => {
      await client.locator('.editor-host .cm-line').filter({ hasText: line }).click()
      await client.keyboard.press(edge)
      await client.keyboard.insertText(text)
    }
    const remote = ' 遠端插入中文🐼'
    await insertOnLine(other, '換行前🙂', remote, 'End')
    const withRemote = normalized.replace('換行前🙂', '換行前🙂' + remote)
    await converged([page, other], request, withRemote)
    const local = '本機插入中文🚀 '
    await insertOnLine(page, '換行後🦊', local, 'Home')
    const withLocal = withRemote.replace('換行後🦊', local + '換行後🦊')
    await converged([page, other], request, withLocal)

    await concurrent([page, other], () => Promise.all([
      insertOnLine(page, '換行前🙂', '甲端🦁 ', 'Home'),
      insertOnLine(other, '換行後🦊', ' 乙端🐙', 'End'),
    ]))
    const expected = withLocal.replace('換行前🙂', '甲端🦁 換行前🙂').replace('換行後🦊', '換行後🦊 乙端🐙')
    await converged([page, other], request, expected)
    await Promise.all([page.reload(), other.reload()])
    await converged([page, other], request, expected)
    expect(errors).toEqual([])
    await page.screenshot({ path: testInfo.outputPath(`collaboration-${name.toLowerCase()}-unicode.png`) })
  })
}

test('retrying an update whose response was lost does not duplicate committed text', async ({ page, other, request }) => {
  const initial = '# Lost response\n\nOriginal paragraph.'
  await seed(request, initial)
  await Promise.all([open(page, initial), open(other, initial)])
  const addition = '\n\nThis edit must occur exactly once.'
  let dropped = false
  let retries = 0
  await page.route(syncURL('current'), async (route) => {
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    const result = await response.json()
    if (!dropped && result.draft.content.includes(addition)) {
      dropped = true
      await route.abort('failed')
    } else {
      if (dropped) retries++
      await route.fulfill({ response })
    }
  })
  await insert(page, addition)
  await expect.poll(() => dropped).toBe(true)
  await expect.poll(() => stored(request)).toBe(initial + addition)
  await expect.poll(() => retries).toBeGreaterThan(0)
  await converged([page, other], request, initial + addition)
  await page.reload()
  await converged([page, other], request, initial + addition)
})

test('Undo removes only the local edit after receiving another computer’s edit', async ({ page, other, request }) => {
  const initial = '# Separate undo histories\n\nOriginal paragraph.'
  await seed(request, initial)
  await Promise.all([open(page, initial), open(other, initial)])
  const local = ' Added by A.'
  const remote = ' Added by B.'
  await insert(page, local)
  await converged([page, other], request, initial + local)
  await insert(other, remote)
  await converged([page, other], request, initial + local + remote)
  await page.locator('.editor-host .cm-content').focus()
  await page.keyboard.press('Control+z')
  await converged([page, other], request, initial + remote)
  await other.locator('.editor-host .cm-content').focus()
  await other.keyboard.press('Control+z')
  await converged([page, other], request, initial)
})

test('switching documents keeps incoming updates and later edits in their own documents', async ({ page, other, request }) => {
  const initial = '# First document\n\nOriginal first paragraph.'
  const second = '# Second document\n\nOriginal second paragraph.'
  await seed(request, initial)
  await seed(request, second, 'second')
  await Promise.all([open(page, initial), open(other, initial)])
  await page.locator('.documents-trigger').click()
  const documentButton = (title: string) => page.locator('#workspace-documents .document-list__open').filter({ has: page.getByText(title, { exact: true }) })
  await documentButton('Second document').click()
  await expect.poll(() => source(page)).toBe(second)
  await insert(other, ' Remote change to first.')
  await converged([other], request, initial + ' Remote change to first.')
  await expect.poll(() => source(page)).toBe(second)
  await insert(page, ' Local change to second.')
  await converged([page], request, second + ' Local change to second.', 'second')
  await documentButton('First document').click()
  await converged([page, other], request, initial + ' Remote change to first.')
  await documentButton('Second document').click()
  await converged([page], request, second + ' Local change to second.', 'second')
  await page.reload()
  await converged([page], request, second + ' Local change to second.', 'second')
  expect(await stored(request)).toBe(initial + ' Remote change to first.')
})

async function caretPrefix(leaf: Locator) {
  return leaf.evaluate((element) => {
    const selection = element.ownerDocument.getSelection()
    if (!selection?.anchorNode || !element.contains(selection.anchorNode)) return null
    const before = element.ownerDocument.createRange()
    before.selectNodeContents(element)
    before.setEnd(selection.anchorNode, selection.anchorOffset)
    return before.toString()
  })
}

for (const mode of ['markdown', 'html'] as const) {
  test(`${mode} visual editing retains the caret and IME text while another computer changes earlier content`, async ({ page, other, request }, testInfo) => {
    const errors: string[] = []
    for (const client of [page, other]) client.on('pageerror', (error) => errors.push(error.message))
    const initial = mode === 'markdown'
      ? '# Visual collaboration\n\nBefore.\n\nEditing stays here.'
      : '<html><head></head><body><h1>Visual collaboration</h1>\n<p>Before.</p>\n<p>Editing stays here.</p></body></html>'
    const insertionPoint = mode === 'markdown' ? 0 : initial.indexOf('<body>') + '<body>'.length
    const prepend = (content: string, paragraph: string) => content.slice(0, insertionPoint) + paragraph + content.slice(insertionPoint)
    await seed(request, initial, 'current', mode)
    await Promise.all([open(page, initial), open(other, initial)])
    await page.getByRole('button', { name: 'Write', exact: true }).click()
    const leaf = mode === 'markdown'
      ? page.locator('.markdown-body p [contenteditable]').filter({ hasText: /^Editing / })
      : page.frameLocator('iframe[title="HTML page preview"]').locator('p[data-markword-edit-rich]').filter({ hasText: /^Editing / })
    await leaf.focus()
    await leaf.press('Home')
    for (let offset = 0; offset < 'Editing '.length; offset++) await page.keyboard.press('ArrowRight')
    await page.keyboard.insertText('A ')
    const local = initial.replace('Editing stays here.', 'Editing A stays here.')
    await converged([page, other], request, local)

    const earlier = mode === 'markdown' ? 'Remote paragraph.\n\n' : '<p>Remote paragraph.</p>\n'
    await insert(other, earlier, insertionPoint)
    await converged([page, other], request, prepend(local, earlier))
    await expect(leaf).toBeFocused()
    await expect.poll(() => caretPrefix(leaf)).toBe('Editing A ')
    await page.keyboard.insertText('still ')
    const continued = prepend(local, earlier).replace('Editing A stays here.', 'Editing A still stays here.')
    await converged([page, other], request, continued)

    await leaf.press('End')
    const cdp = await page.context().newCDPSession(page)
    try {
      await cdp.send('Input.imeSetComposition', { text: '輸', selectionStart: 1, selectionEnd: 1 })
      await expect(leaf).toContainText('輸')
      const duringComposition = mode === 'markdown' ? 'Another remote paragraph.\n\n' : '<p>Another remote paragraph.</p>\n'
      await insert(other, duringComposition, insertionPoint)
      await expect.poll(() => source(page)).toContain(duringComposition)
      await expect(leaf).toBeFocused()
      await expect(leaf).toContainText('輸')
      await cdp.send('Input.imeSetComposition', { text: '輸入', selectionStart: 2, selectionEnd: 2 })
      await cdp.send('Input.insertText', { text: '輸入' })
      const composed = prepend(continued, duringComposition).replace('Editing A still stays here.', 'Editing A still stays here.輸入')
      await converged([page, other], request, composed)
      await expect(leaf).toHaveText('Editing A still stays here.輸入')
    } finally { await cdp.detach() }
    expect(errors).toEqual([])
    await page.screenshot({ path: testInfo.outputPath(`collaboration-${mode}-visual.png`) })
  })
}

test('HTML caret stays in its paragraph at adjacent editable boundaries', async ({ page, other, request }) => {
  const initial = '<html><head></head><body><p>Before.</p><p>Target paragraph.</p></body></html>'
  await seed(request, initial, 'current', 'html')
  await Promise.all([open(page, initial), open(other, initial)])
  await page.getByRole('button', { name: 'Write', exact: true }).click()
  const leaf = page.frameLocator('iframe[title="HTML page preview"]').locator('p[data-markword-edit-rich]').filter({ hasText: 'Target paragraph.' })
  await leaf.focus()
  await leaf.press('Home')
  await insert(other, 'Remote ', initial.indexOf('Before.'))
  const changed = initial.replace('Before.', 'Remote Before.')
  await converged([page, other], request, changed)
  await expect(leaf).toBeFocused()
  await expect.poll(() => caretPrefix(leaf)).toBe('')
  await page.keyboard.insertText('A ')
  const local = changed.replace('Target paragraph.', 'A Target paragraph.')
  await converged([page, other], request, local)

  await leaf.press('End')
  const trailing = '<p>New trailing paragraph.</p>'
  await insert(other, trailing, local.indexOf('</body>'))
  const extended = local.replace('</body>', trailing + '</body>')
  await converged([page, other], request, extended)
  await expect(leaf).toBeFocused()
  await expect.poll(() => caretPrefix(leaf)).toBe('A Target paragraph.')
  await page.keyboard.insertText(' local tail')
  await converged([page, other], request, extended.replace('A Target paragraph.', 'A Target paragraph. local tail'))
})

const pendingContents = (page: Page, id = 'current') => page.evaluate((documentId) =>
  Object.keys(localStorage)
    .filter((key) => key.startsWith('markword.pending.' + encodeURIComponent(documentId) + '.'))
    .map((key) => JSON.parse(localStorage.getItem(key)!).draft.content as string), id)

async function selectDocument(page: Page, title: string) {
  if (!await page.locator('#workspace-documents').isVisible()) await page.locator('.documents-trigger').click()
  await page.locator('#workspace-documents .document-list__open').filter({ has: page.getByText(title, { exact: true }) }).click()
}

for (const failure of ['500', 'offline'] as const) {
  test(failure + ' synchronization errors allow switching documents and retry the original edit in the background', async ({ page, request }, testInfo) => {
    const initial = '# First document\n\nOriginal paragraph.'
    const second = '# Second document\n\nOther document.'
    await seed(request, initial)
    await seed(request, second, 'second')
    await open(page, initial)
    let failures = 0
    const fail = async (route: Route) => {
      failures++
      if (failure === 'offline') await route.abort('internetdisconnected')
      else await route.fulfill({ status: 500, json: { detail: 'Synchronization unavailable' } })
    }
    await page.route(syncURL('current'), fail)
    const local = '\n\nWritten before switching while disconnected.'
    await insert(page, local)
    await expect.poll(() => failures).toBeGreaterThan(0)
    await expect.poll(() => pendingContents(page)).toContain(initial + local)
    await selectDocument(page, 'Second document')
    await converged([page], request, second, 'second')
    expect(await stored(request)).toBe(initial)
    await expect.poll(() => pendingContents(page)).toContain(initial + local)

    const secondEdit = '\n\nWritten after switching.'
    await insert(page, secondEdit)
    await converged([page], request, second + secondEdit, 'second')
    if (failure === 'offline') {
      await page.reload()
      await converged([page], request, second + secondEdit, 'second')
      await expect.poll(() => pendingContents(page)).toContain(initial + local)
      expect(await stored(request)).toBe(initial)
    }
    await page.unroute(syncURL('current'), fail)
    await expect.poll(() => stored(request), { timeout: 10_000 }).toBe(initial + local)
    await expect.poll(() => pendingContents(page)).toEqual([])
    await converged([page], request, second + secondEdit, 'second')
    await page.reload()
    await converged([page], request, second + secondEdit, 'second')
    await page.screenshot({ path: testInfo.outputPath('background-sync-' + failure + '.png') })
    await selectDocument(page, 'First document')
    await converged([page], request, initial + local)
  })
}

test('an in-flight synchronization request does not block switching and later merges changes from another computer', async ({ page, other, request }, testInfo) => {
  const initial = '# First document\n\nOriginal paragraph.'
  const second = '# Second document\n\nOther document.'
  await seed(request, initial)
  await seed(request, second, 'second')
  await Promise.all([open(page, initial), open(other, initial)])
  let release!: () => void
  let blocked = false
  const ready = new Promise<void>((resolve) => { release = resolve })
  const hold = async (route: Route) => { blocked = true; await ready; await route.continue() }
  await page.route(syncURL('current'), hold)
  const local = '\n\nWritten by A before switching.'
  const remote = '\n\nWritten by B while A waits for synchronization.'
  try {
    await insert(page, local)
    await expect.poll(() => blocked).toBe(true)
    await selectDocument(page, 'Second document')
    await converged([page], request, second, 'second')
    await expect.poll(() => pendingContents(page)).toContain(initial + local)
    await insert(other, remote)
    await converged([other], request, initial + remote)
  } finally { release() }
  const content = await merged([other], request, [initial, local, remote])
  await expect.poll(() => pendingContents(page)).toEqual([])
  await converged([page], request, second, 'second')
  await page.reload()
  await converged([page], request, second, 'second')
  await selectDocument(page, 'First document')
  await converged([page, other], request, content)
  await other.reload()
  await converged([page, other], request, content)
  await page.screenshot({ path: testInfo.outputPath('switch-during-synchronization.png') })
})

test('full browser storage keeps unsynchronized edits open until they can be saved', async ({ page, request }, testInfo) => {
  const initial = '# First document\n\nOriginal paragraph.'
  const second = '# Second document\n\nOther document.'
  await seed(request, initial)
  await seed(request, second, 'second')
  await open(page, initial)
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('markword.pending.')) throw new DOMException('Storage is full', 'QuotaExceededError')
      return setItem.call(this, key, value)
    }
  })
  let failures = 0
  const fail = async (route: Route) => { failures++; await route.abort('internetdisconnected') }
  await page.route(syncURL('current'), fail)
  const local = '\n\nKeep this edit when browser storage is full.'
  await insert(page, local)
  await expect.poll(() => failures).toBeGreaterThan(0)
  expect(await pendingContents(page)).toEqual([])
  await selectDocument(page, 'Second document')
  await expect(page.locator('#workspace-documents [role="alert"]')).toContainText('Browser storage is full. Download a backup before switching.')
  await expect.poll(() => source(page)).toBe(initial + local)
  await expect(page.locator('#workspace-documents [aria-current="page"]')).toContainText('First document')
  expect(await stored(request)).toBe(initial)
  expect(await stored(request, 'second')).toBe(second)
  await page.screenshot({ path: testInfo.outputPath('storage-full-keeps-unsynchronized-edit.png') })

  await page.unroute(syncURL('current'), fail)
  await expect.poll(() => stored(request), { timeout: 10_000 }).toBe(initial + local)
  await converged([page], request, initial + local)
  await selectDocument(page, 'Second document')
  await converged([page], request, second, 'second')
  await page.reload()
  await converged([page], request, second, 'second')
  await selectDocument(page, 'First document')
  await converged([page], request, initial + local)
})
