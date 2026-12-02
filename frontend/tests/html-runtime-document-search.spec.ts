import { expect, freshTest as test } from './shared-workspace-fixture'

const source = `<!doctype html><html><head><style>body{font:16px/1.6 system-ui;margin:24px}li{margin:12px 0}</style></head><body>
<header id="title"><h1>Daily planner</h1></header>
<label>Task <input id="task"></label><button id="add">Add task</button>
<ul id="tasks"><li>Original groceries</li></ul><button id="remove">Remove first</button>
<p hidden>HiddenOnlyNeedle</p><p aria-hidden="true">AriaOnlyNeedle</p><p style="display:none">DisplayOnlyNeedle</p>
<script>
window.scriptNote = 'ScriptOnlyNeedle';
document.querySelector('#add').onclick = () => {
  const row = document.createElement('li');
  const label = document.createElement('span'); label.textContent = document.querySelector('#task').value;
  const hidden = document.createElement('span'); hidden.hidden = true; hidden.textContent = 'PrivateRowNeedle';
  row.append(label, hidden); document.querySelector('#tasks').append(row);
  document.querySelector('#task').value = '';
  document.querySelector('#title').innerHTML = '<h1>Weekly planner</h1><p>Current tasks</p>';
};
document.querySelector('#remove').onclick = () => document.querySelector('#tasks li')?.remove();
</script></body></html>`

test('saved runtime rows update document search, title and counts and open the matching passage', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.locator('.app-header').getByRole('button', { name: 'Paste HTML', exact: true }).click()
  const paste = page.getByRole('dialog', { name: 'Paste HTML', exact: true })
  await paste.getByRole('textbox', { name: 'HTML source', exact: true }).fill(source)
  await paste.getByRole('button', { name: 'Open HTML', exact: true }).click()
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('h1')).toHaveText('Daily planner')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  const runtime = page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')
  await runtime.locator('#task').fill('櫻花專案最新待辦')
  await runtime.locator('#add').click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await expect(page.locator('.document-heading > span').first()).toHaveText('Weekly planner')
  const visibleText = 'Weekly planner Current tasks Task Add task Original groceries 櫻花專案最新待辦 Remove first'
  await expect(page.getByRole('button', { name: 'Word count', exact: true })).toHaveText('Characters ' + visibleText.replace(/\s/g, '').length)

  await page.locator('.activity-rail').getByRole('button', { name: 'Documents', exact: true }).click()
  const library = page.getByRole('complementary', { name: 'Documents', exact: true })
  const search = library.getByRole('searchbox', { name: 'Search documents', exact: true })
  for (const hidden of ['HiddenOnlyNeedle', 'AriaOnlyNeedle', 'DisplayOnlyNeedle', 'ScriptOnlyNeedle', 'PrivateRowNeedle']) {
    await search.fill(hidden)
    await expect(library.locator('.document-list__open')).toHaveCount(0)
  }
  await search.fill('櫻花專案最新待辦')
  await expect(library.locator('.document-list__open')).toHaveCount(1)
  await expect(library.locator('.document-list__excerpt')).toContainText('櫻花專案最新待辦')
  await library.locator('.document-list__open').click()
  await expect(page.getByRole('textbox', { name: 'Find in document', exact: true })).toHaveValue('櫻花專案最新待辦')
  await expect(page.locator('.visual-search output')).toHaveText('1 of 1')
  await expect(page.frameLocator('iframe[title="HTML page preview"]').locator('#tasks li').last()).toBeInViewport()
})
