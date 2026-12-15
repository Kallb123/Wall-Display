import { expect, test } from '@playwright/test'
import { displayStateSchema } from '../../shared/display'
import { applyScheduleTick, evaluateSchedule } from '../../shared/schedule-tick'
import type { Schedule } from '../../shared/schedules'
import { NOW, emulateKiosk, playServer, settle } from './helpers'

// The wall runs its schedule itself while the server is out of reach
// (docs/schedules-plan.md §4.1, PR P.6). The page first sees the server once,
// so the cache holds the schedule and the run; then a new load in the same
// browser has no server at all, and the clock is run forward past a step, into
// a screen-off window and out of it. NOW is 09:41 in London (09:41Z).

const EVERY_DAY = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const SCHEDULE: Schedule = {
  id: 'morning',
  name: 'Morning',
  entries: [
    // A 10-minute cycle from 09:00: month at 09:40, agenda from 09:45.
    { days: [...EVERY_DAY], from: '09:00', to: '10:00', action: { type: 'playlist', steps: [{ view: 'month', seconds: 300 }, { view: 'agenda', seconds: 300 }] } },
    { days: [...EVERY_DAY], from: '10:00', to: '11:00', action: { type: 'screen_off', wake_on_presence: false } },
  ],
}

test('runs the schedule with the server gone: the next step, then the screen off and on again', async ({ page, context }) => {
  // The state the server's runner would have at NOW, worked out with the same code.
  const blank = displayStateSchema.parse({})
  const { tick } = evaluateSchedule(SCHEDULE, 'Europe/London', NOW, null, [])
  const running = applyScheduleTick(blank, tick, NOW)
  expect(running.view).toBe('month')

  await playServer(page, running, undefined, null, { schedules: [SCHEDULE] })
  await page.goto('/display?id=hallway')
  await settle(page)
  // The cache is written once the events have arrived, with the library.
  await expect.poll(() => page.evaluate(() => {
    const raw = localStorage.getItem('wallcal:display:hallway') ?? ''
    return raw.includes('Grandma visiting') && raw.includes('"morning"')
  })).toBe(true)

  // A new load in the same browser, with the server gone: nothing answers and the socket drops at once.
  const offline = await context.newPage()
  await emulateKiosk(offline)
  await offline.clock.install({ time: NOW })
  await offline.route('**/api/**', route => route.abort())
  await offline.routeWebSocket(/\/_ws/, socket => socket.close())
  await offline.goto('/display?id=hallway')

  await expect(offline.getByTestId('offline-badge')).toBeVisible()
  await expect(offline.getByTestId('month-view')).toBeVisible()
  await expect(offline.getByTestId('dimmer')).toHaveCSS('opacity', '0')

  // 09:46: the playlist has moved on to its second step.
  await offline.clock.fastForward('05:00')
  await expect(offline.getByTestId('agenda-view')).toBeVisible()
  await expect(offline.getByTestId('month-view')).toHaveCount(0)

  // 10:01: the screen-off window has begun, so the wall is black.
  await offline.clock.fastForward('15:00')
  await expect(offline.getByTestId('dimmer')).toHaveCSS('opacity', '1')

  // 11:01: the window is over, and the screen it turned off is on again.
  await offline.clock.fastForward('01:00:00')
  await expect(offline.getByTestId('dimmer')).toHaveCSS('opacity', '0')
  await expect(offline.getByTestId('agenda-view')).toBeVisible()
})
