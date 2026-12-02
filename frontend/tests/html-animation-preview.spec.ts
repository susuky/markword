import { expect, freshTest as test } from './shared-workspace-fixture'

const animatedPage = (continuous: boolean) => `<!doctype html><html><head><meta charset="utf-8"></head><body>
<h1>Animated lesson</h1><p>Keep this editable.</p><canvas id="chart" width="200" height="100"></canvas>
<output id="status">Rendering chart</output><input aria-label="Quantity" value="1">
<script>
const canvas = document.getElementById('chart'), context = canvas.getContext('2d');
let start, frames = 0;
function draw(time) {
  if (start === undefined) start = time;
  const progress = Math.min(1, (time - start) / 350);
  context.clearRect(0, 0, 200, 100);
  context.fillStyle = '#047857';
  context.fillRect(0, 0, 200 * progress, 100);
  frames += 1;
  if (${continuous} || progress < 1) requestAnimationFrame(draw);
  else document.getElementById('status').textContent = 'Chart complete';
}
requestAnimationFrame(draw);
</script></body></html>`

test('editable HTML waits for the initial canvas animation to finish before taking its preview', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Animated lesson.html', mimeType: 'text/html', buffer: Buffer.from(animatedPage(false)) })
  const frame = page.frameLocator('iframe[title="HTML page preview"]')
  await expect(frame.locator('#status')).toHaveText('Chart complete')
  await expect(frame.locator('img#chart')).toBeVisible()
  const pixel = await frame.locator('img#chart').evaluate(async element => {
    const image = element as HTMLImageElement
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 200; canvas.height = 100
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    return Array.from(context.getImageData(190, 50, 1, 1).data)
  })
  expect(pixel).toEqual([4, 120, 87, 255])
  await frame.locator('p [data-markword-edit-text]').fill('Chart lesson revised.')
  await expect(page.locator('.save-status')).toHaveText('Saved locally')
  await page.reload()
  await expect(frame.locator('#status')).toHaveText('Chart complete')
  await expect(frame.locator('p')).toHaveText('Chart lesson revised.')
  await page.screenshot({ path: testInfo.outputPath('completed-canvas-preview.png') })
})

test('a continuous animation produces a usable preview within the capture deadline and interactive saves stay immediate', async ({ page, request }) => {
  await page.goto('/')
  const start = Date.now()
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Continuous lesson.html', mimeType: 'text/html', buffer: Buffer.from(animatedPage(true)) })
  const frame = page.frameLocator('iframe[title="HTML page preview"]')
  await expect(frame.locator('img#chart')).toBeVisible({ timeout: 6000 })
  expect(Date.now() - start).toBeLessThan(6000)
  await frame.locator('p [data-markword-edit-text]').fill('Editable while the original animation loops.')
  await page.getByRole('button', { name: 'Interactive preview', exact: true }).click()
  const runtime = page.frameLocator('iframe[title="Interactive HTML preview"]').frameLocator('iframe[title="HTML runtime document"]')
  await runtime.getByRole('textbox', { name: 'Quantity', exact: true }).fill('4')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const id = new URL(page.url()).searchParams.get('document')!
  await expect.poll(async () => {
    const draft = await (await request.get('/api/workspace/drafts/' + id)).json()
    return draft.content.includes('"value":"4"')
  }, { timeout: 2000 }).toBe(true)
})
