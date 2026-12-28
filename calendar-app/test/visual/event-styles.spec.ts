import { expect, test } from '@playwright/test'
import type { CalendarEvent } from '../../shared/types/events'
import type { Style } from '../../shared/styles'
import type { CustomLayout, LayoutArrangement, LayoutComponent } from '../../shared/layouts'
import type { View } from '../../shared/display'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { playServer, settle } from './helpers'

// Events given a colour and an emoji by an event style, in each view and style.
// The layouts don't colour whole events here, so only the styled ones stand out
// among the timed ones: an all-day event, a timed one with one person and one
// with several.

const GREEN = '#6BA368'
const styled = (events: CalendarEvent[]) => events.map((event, index) => index % 3 === 0 ? { ...event, icon: '🍔', style_colour: GREEN } : event)
const events = styled(fixtureEvents({ configFile: 'test/visual/config.visual.yaml' }))

/** The day grid is only a layout's component, so it is seen in a layout of its own. */
const grid = (): LayoutArrangement => ({ rows: [{ size: 1, panes: [{ component: 'days', size: 1, grid: { rows: 2, columns: 4, start: 'today' } }] }] })
const days: CustomLayout = { id: 'days-grid', name: 'Days', landscape: grid(), portrait: grid(), options: {}, created_at: '2026-10-01T09:00:00.000Z', updated_at: '2026-10-01T09:00:00.000Z' }

const VIEWS: [View, string][] = [['month', 'month-view'], ['week', 'week-view'], ['week_parts', 'week-parts-view'], ['agenda', 'agenda-view'], ['custom', 'day-grid-view']]

for (const style of ['soft', 'classic'] satisfies Style[]) {
  for (const [view, testId] of VIEWS) {
    test(`${view} in ${style} draws styled events in their colour`, async ({ page }) => {
      await playServer(page, { view, ...(view === 'custom' && { layout: days.id }) }, events, null, { style, layouts: [days] })
      await page.goto('/display?id=hallway')
      await settle(page)

      await expect(page.getByTestId(testId)).toBeVisible()
      await expect(page.getByTestId(testId)).toContainText('🍔')
      await expect(page).toHaveScreenshot(`event-styles-${view === 'custom' ? 'days' : view}-${style}.png`)
    })
  }
}

// The same events made transparent, in a layout that colours whole events: the
// styled ones have no background at all, and the others keep theirs.
const transparent = events.map(event => event.style_colour ? { ...event, style_colour: 'transparent' } : event)
const filled = { fill_events: true }
const components: [LayoutComponent, string][] = [['month', 'month-view'], ['week', 'week-view'], ['week_parts', 'week-parts-view'], ['agenda', 'agenda-view'], ['days', 'day-grid-view'], ['today', 'today-view']]

for (const style of ['soft', 'classic'] satisfies Style[]) {
  for (const [component, testId] of components) {
    test(`${component} in ${style} draws transparent events with no background`, async ({ page }) => {
      const pane = { component, size: 1, ...(component === 'days' && { grid: { rows: 2, columns: 4, start: 'today' as const } }) }
      const arrangement: LayoutArrangement = { rows: [{ size: 1, panes: [pane] }] }
      const layout: CustomLayout = { ...days, id: 'transparent', landscape: arrangement, portrait: arrangement, options: component === 'week' ? {} : { [component]: filled } }
      await playServer(page, { view: 'custom', layout: layout.id }, transparent, null, { style, layouts: [layout] })
      await page.goto('/display?id=hallway')
      await settle(page)

      await expect(page.getByTestId(testId)).toBeVisible()
      const backgrounds = await page.getByTestId(/^(event|band-item)$/).filter({ hasText: '🍔' }).evaluateAll(found => found.map(element => getComputedStyle(element).backgroundColor + getComputedStyle(element).backgroundImage))
      expect(backgrounds.length).toBeGreaterThan(0)
      expect(new Set(backgrounds)).toEqual(new Set(['rgba(0, 0, 0, 0)none']))
      await expect(page).toHaveScreenshot(`transparent-${component}-${style}.png`)
    })
  }
}
