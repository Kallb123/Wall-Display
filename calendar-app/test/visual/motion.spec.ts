import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { customLayoutSchema } from '../../shared/layouts'
import type { CalendarEvent } from '../../shared/types/events'
import fixture from './fixtures/events.json' with { type: 'json' }
import { playServer, settle } from './helpers'

// The calendar's change animations (`useCalendarMotion`), in a real browser: the
// layout and the Web Animations it needs are not in the unit tests' DOM. The
// browser's animation clock is stopped once a page has settled, and the test puts
// each animation at the moment it wants to look at, so nothing here is a race.

const events = fixture as CalendarEvent[]
const GHOST = '[data-motion-ghost]'

/** Stops the animation clock, so whatever starts next waits at its beginning. A view moves nothing in its first second, so that is let by first. */
async function freeze(page: Page) {
  await page.waitForTimeout(1100)
  const session = await page.context().newCDPSession(page)
  await session.send('Animation.enable')
  await session.send('Animation.setPlaybackRate', { playbackRate: 0 })
}

/** Puts every animation at `ms`. */
const seek = (page: Page, ms: number) => page.evaluate((time) => {
  for (const animation of document.getAnimations()) {
    animation.pause()
    animation.currentTime = time
  }
}, ms)

/** Lets every animation end. */
const finish = (page: Page) => page.evaluate(() => {
  for (const animation of document.getAnimations()) animation.finish()
})

const tile = (page: Page, date: string) => page.locator(`[data-testid="day-tile"][data-date="${date}"]`)
const boxOf = async (page: Page, date: string) => (await tile(page, date).boundingBox())!

const rows = [{ size: 1, panes: [{ component: 'days', size: 1, grid: { rows: 4, columns: 7, start: 'week' } }] }]
const fourWeeks = customLayoutSchema.parse({ id: 'weeks', name: 'Four weeks', landscape: { rows }, portrait: { rows }, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z' })

test('the next week comes in from the right as the old one leaves, clear of the hour labels', async ({ page }) => {
  const server = await playServer(page, { view: 'week' })
  await page.goto('/display?id=hallway')
  await settle(page)
  const gutter = await page.getByTestId('gutter').boundingBox()
  const monday = await boxOf(page, '2026-10-26')
  await freeze(page)

  server.send({ week: '2026-11-02' })
  await expect(page.locator(`.days > ${GHOST}`)).toHaveCount(1)
  await seek(page, 0)
  // At the start the old week is where it was, and the new one a whole week's width to the right.
  expect((await page.locator(`.days > ${GHOST}`).boundingBox())!.x).toBeCloseTo(monday.x, 0)
  expect((await boxOf(page, '2026-11-02')).x).toBeGreaterThan(monday.x + monday.width * 7)

  // Seek and measure in one go: the new week's events may arrive after the seek, and put its slide back on the stopped clock, at the start.
  const { old, next } = await page.evaluate((ghost) => {
    for (const animation of document.getAnimations()) {
      animation.pause()
      animation.currentTime = 450
    }
    const box = (selector: string) => {
      const { x, width } = document.querySelector(selector)!.getBoundingClientRect()
      return { x, width }
    }
    return { old: box(`.days > ${ghost}`), next: box('[data-testid="day-tile"][data-date="2026-11-02"]') }
  }, GHOST)
  expect(old.x).toBeLessThan(monday.x)
  // The two are side by side: the new week starts where the old one ends, after the gap between two days.
  expect(Math.abs(next.x - (old.x + old.width + 14))).toBeLessThanOrEqual(1)
  // The labels stay in their column. They may glide up or down, as the all-day strip above them is as tall as the week needs.
  expect((await page.getByTestId('gutter').boundingBox())!.x).toBe(gutter!.x)
  expect(await page.locator('[data-motion-dates="x"]').evaluate(element => getComputedStyle(element).overflowX)).toBe('clip')

  await finish(page)
  await expect(page.locator(GHOST)).toHaveCount(0)
  expect((await boxOf(page, '2026-11-02')).x).toBeCloseTo(monday.x, 0)
  expect(await page.locator('[data-motion-dates="x"]').evaluate(element => element.style.overflow)).toBe('')
})

test('a grid of weeks rolls up by a row: the first week leaves, and the ones still shown move with the new one', async ({ page }) => {
  const server = await playServer(page, { view: 'custom', layout: 'weeks' }, events, null, { layouts: [fourWeeks] })
  await page.goto('/display?id=hallway')
  await settle(page)
  const first = await boxOf(page, '2026-10-26')
  const second = await boxOf(page, '2026-11-02')
  await freeze(page)

  server.send({ days: '2026-11-04' })
  await expect(tile(page, '2026-11-23')).toHaveCount(1)
  await expect(page.locator(`[data-testid="day-grid-tiles"] > ${GHOST}`)).toHaveCount(1)
  await seek(page, 0)
  // Not a jump: the week that stays starts from the row it was in.
  expect(Math.abs((await boxOf(page, '2026-11-02')).y - second.y)).toBeLessThanOrEqual(1)
  await finish(page)
  expect(Math.abs((await boxOf(page, '2026-11-02')).y - first.y)).toBeLessThanOrEqual(1)
})

test('a second change in the middle of a slide carries on from there', async ({ page }) => {
  const server = await playServer(page, { view: 'week' })
  await page.goto('/display?id=hallway')
  await settle(page)
  const monday = await boxOf(page, '2026-10-26')
  await freeze(page)

  server.send({ week: '2026-11-02' })
  await expect(page.locator(`.days > ${GHOST}`)).toHaveCount(1)
  const before = await boxOf(page, '2026-11-02')
  server.send({ week: '2026-11-09' })
  await expect(page.locator(`.days > ${GHOST}`)).toHaveCount(2)
  // The clock is stopped, so the week that was arriving is exactly where it was, now as a copy.
  const copies = await page.locator(`.days > ${GHOST}`).evaluateAll(ghosts => ghosts.map(ghost => ghost.getBoundingClientRect().x))
  expect(copies.some(x => Math.abs(x - before.x) <= 1)).toBe(true)
  await finish(page)
  await expect(page.locator(GHOST)).toHaveCount(0)
  expect((await boxOf(page, '2026-11-09')).x).toBeCloseTo(monday.x, 0)
})

test('an event that is removed fades out where it was, and one that is added fades in', async ({ page }) => {
  const server = await playServer(page, { view: 'week' })
  await page.goto('/display?id=hallway')
  await settle(page)
  const blocks = page.locator('[data-testid="event"][data-kind="block"]')
  const count = await blocks.count()
  const title = await blocks.first().locator('.name').innerText()
  const place = (await blocks.first().boundingBox())!
  await freeze(page)

  const removed = events.filter(event => event.title === title).map(event => event.id)
  expect(removed.length).toBeGreaterThan(0)
  server.sendEvents(events.filter(event => !removed.includes(event.id)))
  const ghost = page.locator(GHOST, { hasText: title }).first()
  await expect(ghost).toBeVisible()
  await expect(blocks).toHaveCount(count - removed.length)
  const box = (await ghost.boundingBox())!
  expect(Math.abs(box.x - place.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(box.y - place.y)).toBeLessThanOrEqual(1)
  await finish(page)
  await expect(page.locator(GHOST)).toHaveCount(0)

  server.sendEvents(events)
  await expect(blocks).toHaveCount(count)
  const added = blocks.filter({ hasText: title }).first()
  await expect.poll(() => added.evaluate(element => element.getAnimations().length)).toBe(1)
  await seek(page, 0)
  await expect(added).toHaveCSS('opacity', '0')
  await finish(page)
  await expect(added).not.toHaveCSS('opacity', '0')
})

test('a wall that starts with a pinned week shows it at once', async ({ page }) => {
  await page.addInitScript(() => {
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      document.documentElement.dataset.animated = 'yes'
      return animate.apply(this, args)
    }
  })
  await playServer(page, { view: 'week', week: '2026-12-07' })
  await page.goto('/display?id=hallway')
  await expect(tile(page, '2026-12-07')).toHaveCount(1)
  await page.waitForTimeout(100)
  await expect(page.locator('html')).not.toHaveAttribute('data-animated')
})

test('nothing moves with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const server = await playServer(page, { view: 'week' })
  await page.goto('/display?id=hallway')
  await settle(page)
  await freeze(page)
  server.send({ week: '2026-11-02' })
  await expect(tile(page, '2026-11-02')).toHaveCount(1)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  await expect(page.locator(GHOST)).toHaveCount(0)
})
