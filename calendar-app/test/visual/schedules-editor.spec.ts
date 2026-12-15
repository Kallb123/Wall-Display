import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { CustomLayout } from '../../shared/layouts'
import type { Schedule } from '../../shared/schedules'
import { NOW, fontsReady } from './helpers'

// The Schedules settings tab (docs/schedules-plan.md §1, PR P.4) on a laptop
// and on a phone: the list, the week strip with the Now line, and the entries
// with their steps. The schedules and layouts are played by the test; the rest
// (/api/displays, the preferences) is the real server's, as in
// layouts-editor.spec.ts. NOW is a Wednesday at 09:41 in London.

const STAMP = '2026-10-01T10:00:00.000Z'
const LAYOUTS: Pick<CustomLayout, 'id' | 'name'>[] = [{ id: 'kitchen', name: 'Kitchen' }]

const SCHEDULES: Schedule[] = [
  {
    id: 'kitchen-week',
    name: 'Kitchen week',
    entries: [
      { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '06:30', to: '08:30', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 120 }, { view: 'month', seconds: 180 }] } },
      { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '08:30', to: '16:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 600 }, { view: 'custom', layout: 'kitchen', seconds: 300 }, { view: 'agenda', seconds: 120 }] } },
      { days: ['sat', 'sun'], from: '07:30', to: '16:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 900 }, { view: 'month', seconds: 300 }] } },
      { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '16:00', to: '22:30', action: { type: 'playlist', steps: [{ view: 'month', seconds: 300 }, { view: 'agenda', seconds: 120 }, { view: 'week_parts', seconds: 180 }] } },
      { days: ['sun', 'mon', 'tue', 'wed', 'thu'], from: '22:30', to: '06:30', action: { type: 'screen_off', wake_on_presence: false } },
      { days: ['fri', 'sat'], from: '22:30', to: '07:30', action: { type: 'screen_off', wake_on_presence: true } },
    ],
    // Date overrides (PR P.9): half term this week (one step, so the upcoming days' lines have no → for a fallback font to draw differently on CI), on top of the mornings; Christmas Day all day; and a Christmas lunch that Christmas Day hides.
    overrides: [
      { id: 'half-term', name: 'Half term', dates: { type: 'range', from: '2026-10-26', to: '2026-10-30' }, mode: 'on_top', entries: [{ from: '07:00', to: '09:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 600 }] } }] },
      { id: 'christmas', name: 'Christmas Day', dates: { type: 'yearly', month: 12, day: 25 }, mode: 'replace_day', entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 1200 }, { view: 'month', seconds: 300 }] } }] },
      { id: 'lunch', name: 'Christmas lunch', dates: { type: 'date', date: '2026-12-25' }, mode: 'replace_day', entries: [{ from: '12:00', to: '14:00', action: { type: 'screen_off', wake_on_presence: false } }] },
    ],
  },
  { id: 'holiday', name: 'Holiday', overrides: [], entries: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '08:00', to: '22:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 900 }, { view: 'month', seconds: 300 }] } }] },
]

async function playSchedules(page: Page) {
  await page.clock.setFixedTime(NOW)
  await page.route('**/api/schedules', route => route.fulfill({ json: SCHEDULES }))
  await page.route('**/api/layouts', route => route.fulfill({ json: LAYOUTS.map(layout => ({ ...layout, created_at: STAMP, updated_at: STAMP })) }))
  await page.route('**/api/remote', route => route.fulfill({ json: { pin_required: false } }))
}

async function openSchedules(page: Page) {
  await playSchedules(page)
  await page.goto('/settings/schedules')
  await expect(page.getByTestId('schedule-editor')).toBeVisible()
  // The time zone and the photo feeds come from their own requests: wait for both, so the shot never catches the page between them.
  await expect(page.getByTestId('schedule-now')).toContainText('Right now this shows')
  await expect(page.getByTestId('step-feed').first()).toBeVisible()
  await fontsReady(page)
}

test.describe('the settings tab', () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })

  test('lists the schedules and edits the first', async ({ page }) => {
    await openSchedules(page)

    await expect(page.getByTestId('schedule-row')).toHaveCount(2)
    await expect(page.getByTestId('schedule-entry')).toHaveCount(6)
    await expect(page).toHaveScreenshot('schedules-settings.png', { fullPage: true })
  })

  test('marks an entry that overlaps another, and holds Save back', async ({ page }) => {
    await openSchedules(page)
    await page.getByTestId('add-entry').click()
    await expect(page.getByTestId('entry-error').first()).toContainText('overlaps')
    await expect(page.getByTestId('schedule-save')).toBeDisabled()
    await page.evaluate(() => window.scrollTo(0, 0))

    await expect(page.getByTestId('week-strip')).toHaveScreenshot('schedules-strip-clash.png')
  })

  test('lists the date overrides, the days they change and one that is hidden', async ({ page }) => {
    await openSchedules(page)

    await expect(page.getByTestId('schedule-override-card')).toHaveCount(3)
    await expect(page.getByTestId('override-upcoming-day')).toHaveCount(3)
    await expect(page.getByTestId('override-hidden')).toHaveCount(1)
    await expect(page.getByTestId('schedule-override-card').nth(2).getByTestId('override-hidden')).toContainText('Christmas Day covers every day of this')
    await expect(page.getByTestId('schedule-overrides')).toHaveScreenshot('schedules-overrides-head.png')
    await expect(page.getByTestId('schedule-override-card').nth(2)).toHaveScreenshot('schedules-override-hidden.png')
  })

  test.describe('on a phone, dark', () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' })

    test('shows an override', async ({ page }) => {
      await openSchedules(page)

      await expect(page.getByTestId('schedule-override-card').first()).toHaveScreenshot('schedules-override-phone-dark.png')
    })

    test('looks right', async ({ page }) => {
      await openSchedules(page)

      // The top of the page: the tabs as they wrap on a phone, the list and the start of the editor. The laptop shot has the whole editor.
      await expect(page).toHaveScreenshot('schedules-settings-phone-dark.png')
    })
  })
})
