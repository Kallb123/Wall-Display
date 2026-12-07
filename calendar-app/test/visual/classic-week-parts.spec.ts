import { expect, test } from '@playwright/test'
import type { CustomLayout, LayoutOptions } from '../../shared/layouts'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { playServer, settle, settleWithArt } from './helpers'
import { specialDaysOn } from './fixtures/special-days'
import weather from './fixtures/weather.json' with { type: 'json' }

// The Classic week by part of day (PR 5.7b, architecture §4.6a, mocks 5m to 5r
// and 6n) at the frozen clock (Wed 28 Oct 2026, 09:41 in London): the same layout
// as the Soft view with ruled rows, dots in place of badges and the part we are
// in outlined. The Soft pictures are in week-parts.spec.ts and must not change.

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })
const classic = { styles: { week_parts: 'classic' as const } }

test('26 October to 1 November 2026, light theme (mock 5m)', async ({ page }) => {
  await playServer(page, { view: 'week_parts' }, events, null, classic)
  await page.goto('/display?id=hallway')
  await settle(page)

  await expect(page.getByTestId('week-parts-view')).toHaveAttribute('data-style', 'classic')
  await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'light')
  await expect(page.getByTestId('week-title')).toHaveText('26 October – 1 November 2026')
  await expect(page.locator('[data-testid="day-row"][data-today="true"]')).toHaveAttribute('data-date', '2026-10-28')
  await expect(page.getByTestId('part-heading')).toHaveCount(3)
  await expect(page.getByTestId('now-part')).toHaveCount(1)
  await expect(page.getByTestId('veil')).toHaveCount(1)
  await expect(page.locator('[data-testid="part-heading"].now')).toHaveAttribute('data-part', 'morning')
  await expect(page).toHaveScreenshot('classic-week-parts-light.png')
})

test('26 October to 1 November 2026, dark theme (mock 5n)', async ({ page }) => {
  await playServer(page, { view: 'week_parts' }, events, null, classic)
  await page.goto('/display?id=kitchen')
  await settle(page)

  await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('[data-testid="day-row"][data-today="true"]')).toHaveAttribute('data-date', '2026-10-28')
  await expect(page.getByTestId('now-part')).toHaveCount(1)
  await expect(page).toHaveScreenshot('classic-week-parts-dark.png')
})

test('the Classic week by part of day with the weather: the high beside the date', async ({ page }) => {
  await playServer(page, { view: 'week_parts' }, events, weather, classic)
  await page.goto('/display?id=hallway')
  await settle(page)

  await expect(page.getByTestId('day-weather')).toHaveCount(5)
  await expect(page.getByTestId('day-weather').first()).toHaveText('14°')
  await expect(page).toHaveScreenshot('classic-week-parts-weather-light.png')
})

test('the days before Halloween carry their tint and art, light theme', async ({ page }) => {
  await playServer(page, { view: 'week_parts' }, events, null, { ...classic, specialDays: specialDaysOn('2026-10-28') })
  await page.goto('/display?id=hallway')
  await settleWithArt(page)

  await expect(page.locator('[data-testid="day-row"][data-special="halloween"]')).toHaveAttribute('data-date', '2026-10-31')
  await expect(page.locator('[data-testid="day-row"][data-special="isla-birthday"]')).toHaveAttribute('data-date', '2026-10-29')
  await expect(page.getByTestId('tile-art')).toHaveCount(2)
  await expect(page.getByTestId('greeting')).toHaveCount(0)
  await expect(page).toHaveScreenshot('classic-week-parts-tiles-light.png')
})

test('Halloween takes over the Classic week by part of day (mock 5q)', async ({ page }) => {
  const halloween = new Date('2026-10-31T09:41:00Z')
  await playServer(page, { view: 'week_parts' }, events, null, { ...classic, now: halloween, specialDays: specialDaysOn('2026-10-31') })
  await page.goto('/display?id=hallway')
  await settleWithArt(page)

  await expect(page.getByTestId('stage')).toHaveAttribute('data-palette', 'night')
  await expect(page.getByTestId('greeting')).toHaveText('Happy Halloween!')
  await expect(page.locator('[data-testid="day-row"][data-today="true"]')).toHaveAttribute('data-date', '2026-10-31')
  // The greeting is on a line of its own under the title, and the rows still hold four lines.
  const title = (await page.getByTestId('week-title').boundingBox())!
  const greeting = (await page.getByTestId('greeting').boundingBox())!
  expect(greeting.y).toBeGreaterThanOrEqual(title.y + title.height)
  await expect(page).toHaveScreenshot('classic-week-parts-takeover-halloween.png')
})

test.describe('portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('light theme (mock 5o)', async ({ page }) => {
    await playServer(page, { view: 'week_parts' }, events, weather, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-orientation', 'portrait')
    await expect(page.getByTestId('week-parts-view')).toHaveAttribute('data-style', 'classic')
    await expect(page.getByTestId('now-part')).toHaveCount(1)
    await expect(page).toHaveScreenshot('classic-week-parts-portrait-light.png')
  })

  test('dark theme (mock 5p)', async ({ page }) => {
    await playServer(page, { view: 'week_parts' }, events, weather, classic)
    await page.goto('/display?id=kitchen')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'dark')
    await expect(page).toHaveScreenshot('classic-week-parts-portrait-dark.png')
  })
})

// One pane showing the week by part of day, with the options a layout can give it
// (architecture §4.8) and the style that makes it Classic.
const onePane = (id: string, options: LayoutOptions): CustomLayout => ({
  id,
  name: id,
  landscape: { rows: [{ size: 1, panes: [{ component: 'week_parts', size: 1 }] }] },
  portrait: { rows: [{ size: 1, panes: [{ component: 'week_parts', size: 1 }] }] },
  options,
  created_at: '2026-10-01T09:00:00.000Z',
  updated_at: '2026-10-01T09:00:00.000Z',
})

test('fill_events makes a line a flat strip in the person\'s fill (mock 5r)', async ({ page }) => {
  const shown = onePane('parts-fill', { week_parts: { style: 'classic', fill_events: true } })
  await playServer(page, { view: 'custom', layout: shown.id }, events, null, { layouts: [shown] })
  await page.goto('/display?id=hallway')
  await settle(page)

  await expect(page.getByTestId('week-parts-view')).toHaveAttribute('data-style', 'classic')
  const strip = page.locator('[data-kind="line"].filled').first()
  await expect(strip).toBeVisible()
  expect(await strip.evaluate(line => getComputedStyle(line).borderTopLeftRadius)).toBe('8px')
  await expect(page).toHaveScreenshot('classic-week-parts-fill.png')
})

test('the options work in Classic: no title, no initials, wrapped titles, no locations', async ({ page }) => {
  const shown = onePane('parts-options', { week_parts: { style: 'classic', show_title: false, fill_events: true, show_initials: false, wrap_titles: true, show_locations: false } })
  await playServer(page, { view: 'custom', layout: shown.id }, events, weather, { layouts: [shown] })
  await page.goto('/display?id=hallway')
  await settle(page)

  await expect(page.getByTestId('week-title')).toHaveCount(0)
  await expect(page.locator('[data-kind="line"] .dots')).toHaveCount(0)
  await expect(page.getByTestId('event-location')).toHaveCount(0)
  await expect(page).toHaveScreenshot('classic-week-parts-options.png')
})

// The design minimum, 1700×1000 (mock 6n): the pane is 1706×960 of the stage, so
// it is drawn on a virtual stage of about 1777×1000 and scaled down. A row is then
// about 108px, and Classic holds two lines a cell and one bar in the head.
const smallest: CustomLayout = {
  id: 'parts-small',
  name: 'parts-small',
  landscape: { rows: [{ size: 2, panes: [{ component: 'week_parts', size: 2 }, { component: 'agenda', size: 1 }] }, { size: 1, panes: [{ component: 'month', size: 1 }] }] },
  portrait: { rows: [{ size: 1, panes: [{ component: 'week_parts', size: 1 }] }, { size: 1, panes: [{ component: 'agenda', size: 1 }] }, { size: 1, panes: [{ component: 'month', size: 1 }] }] },
  options: { week_parts: { style: 'classic' } },
  created_at: '2026-10-01T09:00:00.000Z',
  updated_at: '2026-10-01T09:00:00.000Z',
}

test('the smallest pane holds two lines a cell and one bar in the head (mock 6n)', async ({ page }) => {
  await playServer(page, { view: 'custom', layout: smallest.id }, events, null, { layouts: [smallest] })
  await page.goto('/display?id=hallway')
  await settle(page)

  await expect(page.getByTestId('week-parts-view')).toHaveAttribute('data-style', 'classic')
  // No cell shows more than two lines, "+N more" counting as one, and no head more than one bar.
  const lines = await page.getByTestId('part-cell').evaluateAll(cells => cells.map(cell => cell.querySelectorAll('[data-kind="line"], [data-testid="more"]').length))
  expect(Math.max(...lines)).toBe(2)
  const bars = await page.getByTestId('day-row').evaluateAll(rows => rows.map(row => row.querySelectorAll('[data-kind="head"]').length))
  expect(Math.max(...bars)).toBe(1)
  await expect(page).toHaveScreenshot('classic-week-parts-smallest-pane.png')
})
