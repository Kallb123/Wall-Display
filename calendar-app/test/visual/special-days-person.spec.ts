import { expect, test } from '@playwright/test'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { playServer, settleWithArt } from './helpers'
import { linkedDayOn } from './fixtures/special-days-person'
import weather from './fixtures/weather.json' with { type: 'json' }

// A special day linked to a person (PR S.5): the tile is tinted with their colour
// and carries their initial beside the art (Soft) or a dot (Classic), and the
// takeover's greeting has the badge beside it. Theo's birthday is from
// fixtures/special-days-person.ts, with no `who`, so the greeting's name is his.

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })

const FRIDAY_30 = new Date('2026-10-30T09:41:00Z')
const THEO_TILE = '[data-testid="day-tile"][data-special="theo-birthday"]'

test('the tile of a linked birthday is tinted in the person\'s colour with their initial, Soft month', async ({ page }) => {
  await playServer(page, { view: 'month' }, events, weather, { specialDays: linkedDayOn('2026-10-28') })
  await page.goto('/display?id=hallway')
  await settleWithArt(page)

  await expect(page.locator(THEO_TILE)).toHaveAttribute('data-date', '2026-10-30')
  await expect(page.getByTestId('special-person')).toHaveCount(1)
  await expect(page.getByTestId('special-person')).toHaveAttribute('data-variant', 'badge')
  await expect(page.getByTestId('special-person')).toHaveText('T')
  await expect(page).toHaveScreenshot('person-tile-soft.png')
})

test('the tile of a linked birthday has a dot in the Classic month', async ({ page }) => {
  await playServer(page, { view: 'month' }, events, weather, { styles: { month: 'classic' }, specialDays: linkedDayOn('2026-10-28') })
  await page.goto('/display?id=hallway')
  await settleWithArt(page)

  await expect(page.getByTestId('special-person')).toHaveAttribute('data-variant', 'dot')
  await expect(page).toHaveScreenshot('person-tile-classic.png')
})

test('the takeover of a linked birthday has the badge beside the greeting, with his name filled in', async ({ page }) => {
  await playServer(page, { view: 'month' }, events, weather, { now: FRIDAY_30, specialDays: linkedDayOn('2026-10-30') })
  await page.goto('/display?id=hallway')
  await settleWithArt(page)

  await expect(page.getByTestId('greeting')).toContainText('Happy 4th birthday, Theo!')
  await expect(page.getByTestId('greeting').getByTestId('special-person')).toBeVisible()
  await expect(page).toHaveScreenshot('person-takeover-soft.png')
})
