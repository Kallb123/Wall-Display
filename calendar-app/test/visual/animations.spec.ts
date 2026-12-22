import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { FullScreenAnimation, WeatherAnimations } from '../../shared/animations'
import type { Theme } from '../../shared/display'
import type { WeatherCondition, WeatherSnapshot } from '../../shared/weather'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { NOW, playServer, settle, settleWithArt } from './helpers'
import { specialDaysOn } from './fixtures/special-days'

// The full-screen animations over the wall: a special day's own, and the one a
// display plays for the weather. Every frame is told it is the first, so each
// screenshot is of the scene at 0 seconds, which already fills the stage.

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })
const THURSDAY_29 = new Date('2026-10-29T09:41:00Z')

const weatherOf = (condition: WeatherCondition): WeatherSnapshot => ({
  current: { condition, temperature: 4 },
  daily: [],
  hourly: [],
  temperature_unit: '°C',
  updated_at: NOW.toISOString(),
})

/** Call it after `playServer`, whose frozen clock puts a `requestAnimationFrame` of its own in place. */
async function holdFrames(page: Page) {
  await page.addInitScript(() => {
    const request = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = callback => request(() => callback(1000))
  })
}

/** Gives every display these weather animations (and theme), without changing config.visual.yaml. */
async function withWeatherAnimations(page: Page, animations: WeatherAnimations, theme: Theme = 'light') {
  await page.route('**/api/displays', async (route) => {
    const response = await route.fetch()
    const displays = (await response.json()) as object[]
    await route.fulfill({ response, json: displays.map(settings => ({ ...settings, weather_animations: animations, theme })) })
  })
}

const animation = (page: Page) => page.getByTestId('animation')
const plays = async (page: Page, name: FullScreenAnimation) => {
  await expect(animation(page)).toHaveAttribute('data-animation', name)
  // Faded in and drawn.
  await expect(animation(page)).not.toHaveClass(/view-fade/)
  await expect.poll(() => animation(page).evaluate((canvas: HTMLCanvasElement) => canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.some(value => value > 0))).toBe(true)
}

test('confetti falls over a birthday that takes over', async ({ page }) => {
  const specialDays = specialDaysOn('2026-10-29')
  await playServer(page, { view: 'month' }, events, null, { now: THURSDAY_29, specialDays: { ...specialDays, takeover: { ...specialDays.takeover!, animation: 'confetti' } } })
  await holdFrames(page)
  await page.goto('/display?id=hallway')
  await settleWithArt(page)

  await plays(page, 'confetti')
  await expect(page).toHaveScreenshot('confetti-birthday.png')
})

test('raindrops fall while it rains', async ({ page }) => {
  await playServer(page, { view: 'month' }, events, weatherOf('rainy'))
  await holdFrames(page)
  await withWeatherAnimations(page, { rainy: 'raindrops' })
  await page.goto('/display?id=hallway')
  await settle(page)

  await plays(page, 'raindrops')
  await expect(page).toHaveScreenshot('raindrops-weather.png')
})

test('snow falls on a dark portrait wall while it snows', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 1280 })
  await playServer(page, { view: 'month' }, events, weatherOf('snowy'))
  await holdFrames(page)
  await withWeatherAnimations(page, { snowy: 'snowfall' }, 'dark')
  await page.goto('/display?id=hallway')
  await settle(page)

  await plays(page, 'snowfall')
  await expect(page).toHaveScreenshot('snowfall-portrait.png')
})

test('nothing is drawn for a device that asks for reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await playServer(page, { view: 'month' }, events, weatherOf('rainy'))
  await withWeatherAnimations(page, { rainy: 'raindrops' })
  await page.goto('/display?id=hallway')
  await settle(page)

  await expect(animation(page)).toBeAttached()
  const drawn = await animation(page).evaluate(async (canvas: HTMLCanvasElement) => {
    await new Promise(resolve => setTimeout(resolve, 300))
    return canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.some(value => value > 0)
  })
  expect(drawn).toBe(false)
})
