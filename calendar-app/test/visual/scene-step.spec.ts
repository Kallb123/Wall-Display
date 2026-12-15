import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { displayStateSchema } from '../../shared/display'
import type { SceneLook } from '../../shared/display'
import { applyScheduleTick, evaluateSchedule } from '../../shared/schedule-tick'
import type { Schedule } from '../../shared/schedules'
import { resolvePreview } from '../../shared/special-days'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { DAYS, SCENES } from './fixtures/special-days'
import { NOW, playServer, settleWithArt } from './helpers'

// A scene step (docs/schedules-plan.md §2.3, PR P.10): the Birthday scene's
// takeover on the wall for the step's length, as Preview on wall shows it but
// with no badge. The server's runner is played with the same code it uses, and
// the look it sends is the real `resolvePreview`. The birthday scene has portrait
// art (and Isla's balloon over it), so the portrait wall draws the tall cuts.

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })
const quiet = events.filter(event => event.start.slice(0, 10) <= '2026-10-28')

const EVERY_DAY = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const SCHEDULE: Schedule = {
  id: 'morning',
  name: 'Morning',
  overrides: [],
  entries: [{ days: [...EVERY_DAY], from: '09:00', to: '10:00', action: { type: 'playlist', steps: [{ view: 'scene', scene: 'birthday', seconds: 1800 }, { view: 'agenda', seconds: 300 }] } }],
}

const LOOKS: Record<string, SceneLook> = {
  birthday: { name: 'Birthday', special_days: resolvePreview(DAYS, SCENES, { scene: 'birthday' }, '2026-10-28') },
}

/** The state the server's runner has at NOW: the scene step in force. */
function runningState() {
  const { tick } = evaluateSchedule(SCHEDULE, 'Europe/London', NOW, null, [], {}, ['birthday'])
  return applyScheduleTick(displayStateSchema.parse({}), tick, NOW)
}

async function open(page: Page) {
  const state = runningState()
  expect(state).toMatchObject({ view: 'month', schedule: { scene: 'birthday' } })
  await playServer(page, state, quiet, null, { schedules: [SCHEDULE], sceneLooks: LOOKS })
  await page.goto('/display?id=hallway')
  await settleWithArt(page)
}

test.describe('landscape', () => {
  test('a scene step shows the scene as Preview on wall does, with no badge', async ({ page }) => {
    await open(page)

    const stage = page.getByTestId('stage')
    await expect(stage).toHaveAttribute('data-orientation', 'landscape')
    await expect(stage).toHaveAttribute('data-scene-step', 'true')
    await expect(stage).not.toHaveAttribute('data-preview')
    await expect(stage).toHaveAttribute('data-palette', 'sage')
    await expect(page.getByTestId('preview-badge')).toHaveCount(0)
    await expect(page.getByTestId('takeover-full')).toHaveAttribute('src', '/special-days/birthday-light.svg')
    await expect(page).toHaveScreenshot('scene-step-landscape.png')
  })
})

test.describe('portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('a scene step on a portrait wall draws the portrait art', async ({ page }) => {
    await open(page)

    const stage = page.getByTestId('stage')
    await expect(stage).toHaveAttribute('data-orientation', 'portrait')
    await expect(stage).toHaveAttribute('data-scene-step', 'true')
    await expect(page.getByTestId('preview-badge')).toHaveCount(0)
    await expect(page.getByTestId('takeover-full')).toHaveAttribute('src', '/special-days/birthday-light-tall.svg')
    await expect(page).toHaveScreenshot('scene-step-portrait.png')
  })
})
