import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { CustomLayout } from '../../shared/layouts'
import type { CalendarEvent } from '../../shared/types/events'
import { fontsReady, playServer, settle } from './helpers'
import { specialDaysOn } from './fixtures/special-days'
import busy from './fixtures/agenda-busy.json' with { type: 'json' }
import long from './fixtures/agenda-long.json' with { type: 'json' }
import weather from './fixtures/weather.json' with { type: 'json' }
import { fixtureEvents } from '../helpers/fixtureEvents'

// The Classic agenda (PR 5.7c, architecture §4.6a, mocks 5s to 5x and 6o) at the
// frozen clock (Wed 28 Oct 2026, 09:41 in London): a busy day in both themes and
// with and without weather, portrait, the Halloween takeover, `fill_events`, the
// smallest pane, an empty day and long titles. Soft's agenda has its own specs.

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })
/** The events up to the end of `through` (`YYYY-MM-DD`), so the greeting has a short list under it. */
const quiet = (through: string) => events.filter(event => event.start.slice(0, 10) <= through)
const HALLOWEEN = new Date('2026-10-31T14:24:00Z')

const classic = { styles: { agenda: 'classic' as const } }

/** Nothing is cut off: every row of each list is inside it, with its whole height. */
async function expectRowsInside(page: Page, days = ['day-today', 'day-tomorrow']) {
  for (const day of days) {
    const list = (await page.getByTestId(day).boundingBox())!
    const rows = await page.getByTestId(day).locator('[data-testid="event"], [data-testid="more"], [data-testid="now-marker"]').evaluateAll(elements => elements.map((element) => {
      const { top, bottom } = element.getBoundingClientRect()
      return { top, bottom, clipped: element.parentElement!.scrollHeight > element.parentElement!.clientHeight }
    }))
    expect(rows.length, day).toBeGreaterThan(0)
    for (const row of rows) {
      expect(row.top, day).toBeGreaterThanOrEqual(list.y)
      expect(row.bottom, day).toBeLessThanOrEqual(list.y + list.height - 28)
      expect(row.clipped, day).toBe(false)
    }
  }
}

/** `count` half-hour events an hour apart from `from` o'clock on `date`; the clock is at 09:41, so from 10:00 none has passed. */
const eventsOn = (date: string, count: number, first = 100, from = 8): CalendarEvent[] => Array.from({ length: count }, (_, index) => ({
  ...(busy[1] as unknown as CalendarEvent),
  id: first + index,
  title: `Appointment ${index + 1}`,
  display_title: `Appointment ${index + 1}`,
  start: `${date}T${String(from + (index % 12)).padStart(2, '0')}:00:00.000Z`,
  end: `${date}T${String(from + (index % 12)).padStart(2, '0')}:30:00.000Z`,
}))

test.describe('landscape', () => {
  test('a busy day, light theme, with the weather', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, busy, weather, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('agenda-view')).toHaveAttribute('data-style', 'classic')
    await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'light')
    await expect(page.getByTestId('clock-time')).toHaveText('09:41')
    await expect(page.getByTestId('now-marker')).toBeVisible()
    await expect(page.getByTestId('weather-card')).toBeVisible()
    await expect(page.getByTestId('agenda-weather')).toHaveCount(2)
    // Two lists side by side, and the column with the clock and the card at the right edge.
    const today = (await page.getByTestId('day-today').boundingBox())!
    const tomorrow = (await page.getByTestId('day-tomorrow').boundingBox())!
    const card = (await page.getByTestId('weather-card').boundingBox())!
    expect(today.width).toBeCloseTo(tomorrow.width, 0)
    expect(tomorrow.x).toBeCloseTo(today.x + today.width, 0)
    expect(card.x + card.width).toBeCloseTo(2560 - 64, 0)
    expect(card.width).toBe(680)
    await expectRowsInside(page)
    await expect(page).toHaveScreenshot('busy-light.png')
  })

  test('a busy day, dark theme', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, busy, weather, classic)
    await page.goto('/display?id=kitchen')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'dark')
    await expect(page.getByTestId('now-marker')).toBeVisible()
    await expectRowsInside(page)
    await expect(page).toHaveScreenshot('busy-dark.png')
  })

  test('a busy day with no weather leaves the card out and keeps the clock', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, busy, null, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('weather-card')).toHaveCount(0)
    await expect(page.getByTestId('agenda-weather')).toHaveCount(0)
    await expect(page.getByTestId('clock-time')).toHaveText('09:41')
    await expect(page).toHaveScreenshot('busy-no-weather-light.png')
  })

  test('a long day shows "+N more" in both lists and cuts no row', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, [...busy.filter(event => event.start < '2026-10-29'), ...eventsOn('2026-10-28', 12, 300, 10), ...eventsOn('2026-10-29', 16, 100, 8)], weather, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('more')).toHaveCount(2)
    await expect(page.getByTestId('day-tomorrow').getByTestId('event')).toHaveCount(11)
    await expect(page.getByTestId('day-tomorrow').getByTestId('more')).toHaveText('+5 more')
    await expect(page.getByTestId('day-today').getByTestId('more')).toBeVisible()
    await expectRowsInside(page)
    await expect(page).toHaveScreenshot('long-day-light.png')
  })

  test('the lists are as full as they can be: a day with exactly its limit of rows has no "+N more"', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, [...eventsOn('2026-10-28', 12, 100, 10), ...eventsOn('2026-10-29', 12, 200, 8)], weather, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('more')).toHaveCount(0)
    await expect(page.getByTestId('day-tomorrow').getByTestId('event')).toHaveCount(12)
    await expectRowsInside(page)
  })

  test('an empty day shows a calm state', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, [], weather, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('empty-day')).toHaveCount(2)
    await expect(page.getByTestId('empty-day').first()).toContainText('Nothing planned')
    await expect(page.getByTestId('now-marker')).toHaveCount(0)
    await expect(page).toHaveScreenshot('empty.png')
  })

  test('long titles are cut short and the layout holds', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, long, weather, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    const titles = page.getByTestId('event-title')
    const cut = await titles.evaluateAll(elements => elements.map(element => [element.textContent, element.scrollWidth > element.clientWidth]))
    const byTitle = new Map(cut as [string, boolean][])
    expect(byTitle.get('Dinner')).toBe(false)
    for (const [title, truncated] of byTitle) {
      if (title.length > 60) expect(truncated, title).toBe(true)
    }
    // Nothing is pushed out of its list, and every timed row still has its time.
    for (const day of ['day-today', 'day-tomorrow']) {
      const list = (await page.getByTestId(day).boundingBox())!
      const rows = await page.getByTestId(day).getByTestId('event').evaluateAll(elements => elements.map((element) => {
        const { left, right } = element.getBoundingClientRect()
        return { left, right }
      }))
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        expect(row.left).toBeGreaterThanOrEqual(list.x)
        expect(row.right).toBeLessThanOrEqual(list.x + list.width)
      }
    }
    const times = page.getByTestId('event-time')
    await expect(times).toHaveText(['10:30', '13:00', '18:30', '22:00', 'Until 10:00', '08:15'])
    for (const time of await times.all()) await expect(time).toBeVisible()
    await expect(page).toHaveScreenshot('long-titles.png')
  })

  test('the Halloween takeover swaps the palette and puts the greeting between the clock and the card', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, quiet('2026-11-01'), weather, { ...classic, now: HALLOWEEN, specialDays: specialDaysOn('2026-10-31') })
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-palette', 'night')
    await expect(page.getByTestId('greeting')).toHaveText('Happy Halloween!')
    const clock = (await page.getByTestId('clock-time').boundingBox())!
    const greeting = (await page.getByTestId('greeting').boundingBox())!
    const card = (await page.getByTestId('weather-card').boundingBox())!
    expect(greeting.y).toBeGreaterThanOrEqual(clock.y + clock.height)
    expect(card.y).toBeGreaterThanOrEqual(greeting.y + greeting.height)
    await expectRowsInside(page)
    await expect(page).toHaveScreenshot('halloween.png')
  })
})

test.describe('portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('a busy day, light theme: the clock, the card, then today over tomorrow', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, busy, weather, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-orientation', 'portrait')
    const clock = (await page.getByTestId('clock-time').boundingBox())!
    const card = (await page.getByTestId('weather-card').boundingBox())!
    const today = (await page.getByTestId('day-today').boundingBox())!
    const tomorrow = (await page.getByTestId('day-tomorrow').boundingBox())!
    expect(card.y).toBeGreaterThanOrEqual(clock.y + clock.height)
    expect(card.width).toBe(1312)
    expect(today.y).toBeGreaterThanOrEqual(card.y + card.height)
    expect(tomorrow.y).toBeCloseTo(today.y + today.height, 0)
    expect(tomorrow.y + tomorrow.height).toBeCloseTo(2560 - 56, 0)
    expect(today.height / tomorrow.height).toBeCloseTo(7 / 5, 1)
    await expectRowsInside(page)
    await expect(page).toHaveScreenshot('portrait-busy-light.png')
  })

  test('a busy day, dark theme', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, busy, weather, classic)
    await page.goto('/display?id=kitchen')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', 'dark')
    await expectRowsInside(page)
    await expect(page).toHaveScreenshot('portrait-busy-dark.png')
  })

  test('a long day shows "+N more" in both lists and cuts no row', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, [...busy.filter(event => event.start < '2026-10-29'), ...eventsOn('2026-10-28', 12, 300, 10), ...eventsOn('2026-10-29', 12, 100, 8)], weather, classic)
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('more')).toHaveCount(2)
    await expectRowsInside(page)
    await expect(page).toHaveScreenshot('portrait-long-light.png')
  })

  test('the Halloween takeover, with its greeting above the card', async ({ page }) => {
    await playServer(page, { view: 'agenda' }, quiet('2026-11-01'), weather, { ...classic, now: HALLOWEEN, specialDays: specialDaysOn('2026-10-31') })
    await page.goto('/display?id=hallway')
    await settle(page)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-palette', 'night')
    await expect(page.getByTestId('greeting')).toHaveText('Happy Halloween!')
    await expectRowsInside(page)
    await expect(page).toHaveScreenshot('portrait-halloween.png')
  })
})

// A pane of a custom layout: one pane fills the stage; `options` are its pane options.
function paneLayout(id: string, options: CustomLayout['options'], sizes?: { landscape: CustomLayout['landscape'], portrait: CustomLayout['portrait'] }): CustomLayout {
  const only = { rows: [{ size: 1, panes: [{ component: 'agenda' as const, size: 1 }] }] }
  return { id, name: id, landscape: sizes?.landscape ?? only, portrait: sizes?.portrait ?? only, options, created_at: '2026-10-01T09:00:00.000Z', updated_at: '2026-10-01T09:00:00.000Z' }
}

async function openPane(page: Page, shown: CustomLayout, served: CalendarEvent[] = busy as CalendarEvent[], display = 'hallway') {
  await page.route('**/api/photos/next**', route => route.fulfill({ json: { photo: null } }))
  await playServer(page, { view: 'custom', layout: shown.id }, served, weather, { layouts: [shown] })
  await page.goto(`/display?id=${display}`)
  await expect(page.getByTestId('custom-layout-view')).toBeVisible()
  await settle(page)
  await fontsReady(page)
}

test.describe('pane options', () => {
  test('fill_events: a timed row is a flat strip in the person\'s fill, with the dot kept', async ({ page }) => {
    await openPane(page, paneLayout('fill', { agenda: { style: 'classic', fill_events: true } }))

    await expect(page.getByTestId('agenda-view')).toHaveAttribute('data-style', 'classic')
    const strips = page.locator('[data-testid="event"].filled')
    expect(await strips.count()).toBeGreaterThan(0)
    // Strips have the 8px radius, and the all-day row is not one.
    await expect(strips.first()).toHaveCSS('border-top-left-radius', '8px')
    await expect(page.locator('[data-testid="event"].all-day')).not.toHaveClass(/filled/)
    await expect(page.locator('[data-testid="event"].filled .dot').first()).toBeVisible()
    await expect(page).toHaveScreenshot('fill-events.png')
  })

  test('fill_events with show_initials off drops the dots', async ({ page }) => {
    await openPane(page, paneLayout('fill-plain', { agenda: { style: 'classic', fill_events: true, show_initials: false } }))

    await expect(page.locator('[data-testid="event"] .dot')).toHaveCount(0)
    await expect(page.getByTestId('event-time').first()).toBeVisible()
    await expect(page).toHaveScreenshot('fill-events-no-dots.png')
  })

  test('wrap_titles lets a long title take more lines where there is room', async ({ page }) => {
    await openPane(page, paneLayout('wrap', { agenda: { style: 'classic', wrap_titles: true } }), long as CalendarEvent[])

    await expect(page.locator('[data-testid="event"][data-wrap="on"]').first()).toBeVisible()
    await expectRowsInside(page)
    await expect(page).toHaveScreenshot('wrap-titles.png')
  })

  test('weather_on_dates off leaves the forecast off the dates and keeps the card', async ({ page }) => {
    await openPane(page, paneLayout('no-forecast', { agenda: { style: 'classic', weather_on_dates: false } }))

    await expect(page.getByTestId('agenda-weather')).toHaveCount(0)
    await expect(page.getByTestId('weather-card')).toBeVisible()
  })

  test('the smallest pane: 1300 by 2300 laid out, shrunk into a pane of its own, holds its rows', async ({ page }) => {
    // Weights are 1 to 4, so the pane is four fifths of the stage each way (1152 by 2048): smaller than the 1300 by 2300 minimum, so it is drawn on a stage of that size and shrunk.
    const portrait = { rows: [{ size: 4, panes: [{ component: 'agenda' as const, size: 4 }, { component: 'photo' as const, size: 1 }] }, { size: 1, panes: [{ component: 'week' as const, size: 1 }] }] }
    await page.setViewportSize({ width: 1440, height: 2560 })
    await openPane(page, paneLayout('smallest', { agenda: { style: 'classic' } }, { landscape: portrait, portrait }), [...busy.filter(event => event.start < '2026-10-29'), ...eventsOn('2026-10-28', 12, 300, 10), ...eventsOn('2026-10-29', 12, 100, 8)] as CalendarEvent[])

    const pane = page.getByTestId('layout-pane-agenda')
    expect(await pane.boundingBox()).toMatchObject({ width: 1152, height: 2048 })
    const stage = pane.locator('.virtual-stage')
    expect(Number(await stage.getAttribute('data-scale'))).toBeLessThan(1)
    expect((await stage.boundingBox())!.width).toBeCloseTo(1152, 0)
    await expect(page.getByTestId('agenda-view')).toHaveAttribute('data-style', 'classic')
    await expect(page.getByTestId('more')).toHaveCount(2)
    await expectRowsInside(page)
    await expect(pane).toHaveScreenshot('smallest-pane.png')
  })
})

// A pinned day (issue 241): that day and the next, named by their weekday, beside the same clock and card.
for (const display of ['hallway', 'kitchen']) {
  test(`another day, pinned by next month or next week, on ${display}`, async ({ page }) => {
    const later = [...eventsOn('2026-12-02', 4), ...eventsOn('2026-12-03', 3, 200)]
    await playServer(page, { view: 'agenda', days: '2026-12-02', days_set_at: '2026-10-28T09:41:00.000Z' }, later, weather, classic)
    await page.goto(`/display?id=${display}`)
    await settle(page)

    await expect(page.getByTestId('day-today')).toContainText('Wednesday')
    await expect(page.getByTestId('day-today')).toContainText('2 December')
    await expect(page.getByTestId('now-marker')).toHaveCount(0)
    await expectRowsInside(page)
    await expect(page).toHaveScreenshot(`pinned-day-${display}.png`)
  })
}
