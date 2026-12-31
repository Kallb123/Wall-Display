import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { CustomLayout, LayoutArrangement } from '../../shared/layouts'
import type { View } from '../../shared/display'
import type { Style } from '../../shared/styles'
import type { EventBin } from '../../shared/types/events'
import type { WeatherSnapshot } from '../../shared/weather'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { playServer, settle } from './helpers'
import fixture from './fixtures/weather.json' with { type: 'json' }

// Bin days, on the evening of Wednesday 28 October: garden waste and
// recycling, both brown and told apart by their letters, go out on Thursday the
// 29th, so the wall reminds of them, in as long a pair of names as is likely. Every day of the
// forecast has the widest wind there is beside its date.

const EVENING = new Date('2026-10-28T19:41:00Z')
const BINS: Record<string, EventBin[]> = {
  'General waste bin': [{ name: 'Garden waste', colour: '#7A4E2D', initial: 'G' }, { name: 'Recycling', colour: '#7A4E2D', initial: 'R' }],
  'Recycling bin': [{ name: 'General waste', colour: '#3B3B3B' }],
}
const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })
  .map(event => BINS[event.title] ? { ...event, bins: { types: BINS[event.title]!, remind_from: '18:00' } } : event)
const weather = {
  ...fixture,
  daily: fixture.daily.map(day => ({ ...day, wind_speed: 104 })),
  wind_speed_unit: 'km/h',
} as WeatherSnapshot

const grid = (): LayoutArrangement => ({ rows: [{ size: 1, panes: [{ component: 'days', size: 1, grid: { rows: 2, columns: 4, start: 'today' } }] }] })
const today = (): LayoutArrangement => ({ rows: [{ size: 1, panes: [{ component: 'today', size: 1 }, { component: 'days', size: 1, grid: { rows: 2, columns: 3, start: 'today' } }] }] })
const layout = (id: string, arrangement: LayoutArrangement): CustomLayout => ({ id, name: id, landscape: arrangement, portrait: arrangement, options: {}, created_at: '2026-10-01T09:00:00.000Z', updated_at: '2026-10-01T09:00:00.000Z' })
const layouts = [layout('days-grid', grid()), layout('today-days', today())]

async function show(page: Page, view: View, style: Style, id?: string, now = EVENING) {
  await playServer(page, { view, ...(id && { layout: id }) }, events, weather, { style, layouts, now })
  await page.route(url => url.pathname === '/api/displays', async (route) => {
    const response = await route.fetch()
    const displays = await response.json() as object[]
    await route.fulfill({ response, json: displays.map(display => ({ ...display, wind_above: 20, wind_unit: null, style, styles: Object.fromEntries(['month', 'week', 'week_parts', 'agenda', 'days', 'today', 'stars', 'tiles'].map(key => [key, style])) })) })
  })
  await page.goto('/display?id=hallway')
  await settle(page)
}

const VIEWS: [name: string, view: View, id?: string][] = [['month', 'month'], ['week', 'week'], ['week-parts', 'week_parts'], ['agenda', 'agenda'], ['days', 'custom', 'days-grid'], ['today', 'custom', 'today-days']]

for (const style of ['soft', 'classic'] satisfies Style[]) {
  for (const [name, view, id] of VIEWS) {
    test(`${name} in ${style} shows the bins by the date and the reminder`, async ({ page }) => {
      await show(page, view, style, id)
      await expect(page.getByTestId('bins').first()).toBeVisible()
      await expect(page.getByTestId('event').filter({ hasText: /bin$/ })).toHaveCount(0)
      await expect(page.getByTestId('bin-reminder')).toHaveCount(1)
      await expect(page.getByTestId('bin-reminder').locator('.words')).toHaveText('Garden waste and Recycling out tonight')
      await expect(page).toHaveScreenshot(`bins-${name}-${style}.png`)
    })
  }
}

test('no reminder before its time', async ({ page }) => {
  await show(page, 'month', 'soft', undefined, new Date('2026-10-28T17:41:00Z'))
  await expect(page.getByTestId('bins').first()).toBeVisible()
  await expect(page.getByTestId('bin-reminder')).toHaveCount(0)
})

test.describe('portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  for (const style of ['soft', 'classic'] satisfies Style[]) {
    for (const [name, view] of [['month', 'month'], ['week', 'week'], ['agenda', 'agenda']] satisfies [string, View][]) {
      test(`${name} in ${style}`, async ({ page }) => {
        await show(page, view, style)
        await expect(page.getByTestId('bin-reminder')).toHaveCount(1)
        await expect(page).toHaveScreenshot(`bins-${name}-portrait-${style}.png`)
      })
    }
  }
})
