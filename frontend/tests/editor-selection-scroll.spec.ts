import { expect, test } from './shared-workspace-fixture'
import type { Page } from '@playwright/test'

const content = '# 選取捲動測試\n\n' + Array.from({ length: 90 }, (_, index) =>
  `第 ${String(index + 1).padStart(3, '0')} 段：選取文字時保留閱讀位置。`,
).join('\n\n')

const scrollTop = (page: Page) => page.locator('.cm-scroller').evaluate(element => element.scrollTop)
const selectedText = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? '')

async function middle(page: Page) {
  await page.locator('.cm-scroller').evaluate(element => { element.scrollTop = 1400 })
  await page.waitForTimeout(200)
  const box = (await page.locator('.cm-scroller').boundingBox())!
  const point = { x: box.x + 160, y: box.y + box.height / 2 }
  await page.mouse.click(point.x, point.y)
  await page.waitForTimeout(100)
  return { ...point, box, top: await scrollTop(page) }
}

for (const typewriter of [false, true]) {
  for (const synchronized of [false, true]) {
    test(`source selection stays in place: typewriter=${typewriter}, synchronized=${synchronized}`, async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.goto('/')
      await page.locator('.cm-content').fill(content)
      if (typewriter) await page.getByRole('button', { name: 'Typewriter mode', exact: true }).click()
      if (!synchronized) await page.getByRole('button', { name: 'Toggle synchronized scrolling', exact: true }).click()

      const keyboard = await middle(page)
      for (const key of ['Shift+ArrowDown', 'Shift+ArrowUp']) {
        for (let index = 0; index < 6; index++) {
          await page.keyboard.press(key)
          await page.waitForTimeout(30)
          expect(Math.abs(await scrollTop(page) - keyboard.top)).toBeLessThan(2)
        }
      }

      for (const direction of [-1, 1]) {
        const start = await middle(page)
        await page.keyboard.down('Shift')
        await page.mouse.click(start.x, start.y + direction * 130)
        await page.keyboard.up('Shift')
        await expect.poll(() => selectedText(page)).not.toBe('')
        expect(Math.abs(await scrollTop(page) - start.top)).toBeLessThan(2)

        await middle(page)
        await page.mouse.move(start.x, start.y)
        await page.mouse.down()
        for (let index = 1; index <= 10; index++) {
          await page.mouse.move(start.x, start.y + direction * index * 16)
          await page.waitForTimeout(40)
          expect(Math.abs(await scrollTop(page) - start.top)).toBeLessThan(2)
        }
        await page.mouse.up()
        await expect.poll(() => selectedText(page)).not.toBe('')
      }

      // Crossing the viewport edge still scrolls, then stops when the drag ends.
      const start = await middle(page)
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x, start.box.y + start.box.height + 20)
      await expect.poll(() => scrollTop(page)).toBeGreaterThan(start.top)
      await page.mouse.up()
      await page.waitForTimeout(100)
      const stopped = await scrollTop(page)
      await page.waitForTimeout(200)
      expect(Math.abs(await scrollTop(page) - stopped)).toBeLessThan(2)
      expect(errors).toEqual([])
    })
  }
}

test('typewriter mode still centers keyboard navigation and typing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/')
  await page.locator('.cm-content').fill(content)
  await page.getByRole('button', { name: 'Typewriter mode', exact: true }).click()
  const start = await middle(page)
  await page.mouse.click(start.x, start.y + 180)
  await page.waitForTimeout(100)
  expect(Math.abs(await scrollTop(page) - start.top)).toBeLessThan(2)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(start.top + 120)
  const centered = await scrollTop(page)
  await page.locator('.cm-scroller').evaluate(element => { element.scrollTop -= 100 })
  await page.waitForTimeout(100)
  await page.keyboard.type('測試')
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(centered - 10)
  await expect(page.locator('.markdown-body')).toContainText('測試')
})
