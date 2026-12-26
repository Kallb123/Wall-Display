import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { resolveStyles } from '../../shared/styles'
import type { Style } from '../../shared/styles'
import type { WeatherSnapshot } from '../../shared/weather'
import { playServer, settle } from './helpers'
import fixture from './fixtures/weather.json' with { type: 'json' }

// The forecast's wind, on a display that shows it above 20 (`wind_above`). The
// fixture's days are given a wind each: today's 47, Thursday's 12 (too little
// to show), Friday's 104 (the widest), Saturday's 38 and Sunday's 21.

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })
const WINDS = [30, 47, 12, 104, 38, 21, 20, 0]
const weather = {
  ...fixture,
  daily: fixture.daily.map((day, index) => ({ ...day, wind_speed: WINDS[index]! })),
  wind_speed_unit: 'km/h',
} as WeatherSnapshot

async function show(page: Page, view: 'month' | 'week', style: Style, windAbove: number | null = 20, windUnit: string | null = null) {
  await playServer(page, { view }, events, weather)
  await page.route(url => url.pathname === '/api/displays', async (route) => {
    const response = await route.fetch()
    const displays = await response.json() as object[]
    await route.fulfill({ response, json: displays.map(display => ({ ...display, wind_above: windAbove, wind_unit: windUnit, style, styles: resolveStyles(style, {}) })) })
  })
  await page.goto('/display?id=hallway')
  await settle(page)
}

test('the month with the wind', async ({ page }) => {
  await show(page, 'month', 'soft')
  await expect(page.getByTestId('cell-weather').getByTestId('wind')).toHaveText(['47', '104', '38', '21'])
  await expect(page.getByTestId('panel-day').getByTestId('wind')).toHaveText(['47 km/h', '104 km/h', '38 km/h'])
  await expect(page).toHaveScreenshot('month-wind.png')
})

test('the Classic month with the wind', async ({ page }) => {
  await show(page, 'month', 'classic')
  await expect(page.getByTestId('weather-wind')).toHaveText('Wind 47 km/h')
  await expect(page).toHaveScreenshot('month-wind-classic.png')
})

test('the week with the wind', async ({ page }) => {
  await show(page, 'week', 'soft')
  await expect(page.getByTestId('day-weather').getByTestId('wind')).toHaveText(['47', '104', '38', '21'])
  await expect(page).toHaveScreenshot('week-wind.png')
})

test('the wind in a unit of the display\'s own, with the threshold in it too', async ({ page }) => {
  // 47, 104, 38 and 21 km/h are 29, 65, 24 and 13 mph.
  await show(page, 'month', 'soft', 20, 'mph')
  await expect(page.getByTestId('cell-weather').getByTestId('wind')).toHaveText(['29', '65', '24'])
  await expect(page.getByTestId('panel-day').getByTestId('wind')).toHaveText(['29 mph', '65 mph', '24 mph'])
})

test('no wind on a display with no threshold', async ({ page }) => {
  await show(page, 'month', 'soft', null)
  await expect(page.getByTestId('cell-weather')).toHaveCount(5)
  await expect(page.getByTestId('wind')).toHaveCount(0)
})

test.describe('portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('the month with the wind: the narrow cards drop the unit and the low', async ({ page }) => {
    await show(page, 'month', 'soft')
    await expect(page.getByTestId('today-high-low')).toHaveText('High 14° · Low 8° · Wind 47 km/h')
    await expect(page).toHaveScreenshot('month-wind-portrait.png')
  })
})
