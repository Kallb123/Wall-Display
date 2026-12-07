import { expect, test } from '@playwright/test'
import { playServer, settle } from './helpers'

// The styles plumbing (PR 5.7a), without screenshots: a display's `style` and
// `styles` reach the views, which say so in `data-style`. The Classic drawings
// have their own specs. `playServer`'s `style` and `styles` change what
// /api/displays says, so no display in config.visual.yaml needs to.

test('a per-view style reaches that view and no other', async ({ page }) => {
  const server = await playServer(page, { view: 'week' }, undefined, null, { styles: { week: 'classic' } })
  await page.goto('/display?id=hallway')
  await settle(page)
  await expect(page.getByTestId('week-view')).toHaveAttribute('data-style', 'classic')

  server.send({ view: 'month' })

  await expect(page.getByTestId('month-view')).toHaveAttribute('data-style', 'soft')
})

test('the display style is every view\'s style, and a per-view choice beats it', async ({ page }) => {
  const server = await playServer(page, { view: 'month' }, undefined, null, { style: 'classic', styles: { agenda: 'soft' } })
  await page.goto('/display?id=hallway')
  await settle(page)
  await expect(page.getByTestId('month-view')).toHaveAttribute('data-style', 'classic')

  server.send({ view: 'agenda' })

  await expect(page.getByTestId('agenda-view')).toHaveAttribute('data-style', 'soft')
})

test('the week pane of the week and photo view follows the week\'s style', async ({ page }) => {
  await playServer(page, { view: 'week_photo' }, undefined, null, { styles: { week: 'classic' } })
  await page.goto('/display?id=hallway')

  await expect(page.getByTestId('week-photo-week-pane').getByTestId('week-view')).toHaveAttribute('data-style', 'classic')
})
