import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { SavedTile, TileCheck, TilesResponse } from '../../shared/tiles'
import { NOW, fontsReady } from './helpers'

// The tiles on the Layouts settings tab (issue 73) on a laptop and on a phone: the list of
// tiles with their previews (the bins not read yet), and the editor with a reading from Home
// Assistant. The tiles and the check are played by the test; the rest is the
// real server's. NOW is a Wednesday at 09:41 in London.

const STAMP = '2026-10-01T10:00:00.000Z'
const saved = (tile: Omit<SavedTile, 'created_at' | 'updated_at' | 'size' | 'conditions' | 'displays'> & Partial<SavedTile>): SavedTile =>
  ({ conditions: [], displays: null, created_at: STAMP, updated_at: STAMP, ...tile })

const TILES: SavedTile[] = [
  saved({ id: 'outside', label: 'Outside', entity_id: 'sensor.outside_temperature', icon: 'thermometer', colour: '#3F7FBF', decimals: 1, conditions: [{ type: 'numeric', below: 5 }] }),
  saved({ id: 'washing', label: 'Washing', entity_id: 'sensor.washing_machine', icon: 'washing-machine', colour: '#C67139', states: { running: 'Running', done: 'Done' }, conditions: [{ type: 'state', not: ['idle'] }, { type: 'time', after: '07:00', before: '22:00' }] }),
  saved({ id: 'bins', label: 'Bins tomorrow', entity_id: 'sensor.bins', icon: '🗑️', displays: ['hallway'], conditions: [{ type: 'time', after: '18:00', weekdays: ['sun', 'wed'] }] }),
]

const CHECK: TileCheck = {
  entity_id: 'sensor.outside_temperature',
  name: 'Outside temperature',
  reading: { state: '3.62', unit: '°C', attributes: {}, stale: false },
  attributes: ['device_class', 'state_class'],
}

async function playTiles(page: Page, tiles: SavedTile[] = TILES, homeassistant = true) {
  await page.clock.setFixedTime(NOW)
  const readings: TilesResponse['readings'] = homeassistant
    ? { 'sensor.outside_temperature': { state: '3.62', unit: '°C', attributes: {}, stale: false }, 'sensor.washing_machine': { state: 'running', unit: null, attributes: {}, stale: false } }
    : {}
  const response: TilesResponse = { tiles, readings, chosen_by: {}, homeassistant, displays: [{ id: 'hallway', name: 'Hallway' }, { id: 'kitchen', name: 'Kitchen' }] }
  await page.route('**/api/tiles', route => route.fulfill({ json: response }))
  await page.route('**/api/tiles/check', route => route.fulfill({ json: CHECK }))
  await page.route('**/api/remote', route => route.fulfill({ json: { pin_required: false } }))
}

async function openTiles(page: Page, tiles?: SavedTile[], homeassistant?: boolean) {
  await playTiles(page, tiles, homeassistant)
  await page.goto('/settings/layouts')
  await expect(page.getByTestId('tiles-manager')).toBeVisible()
  await fontsReady(page)
}

async function editOutside(page: Page) {
  await openTiles(page)
  await page.getByTestId('tile-edit').first().click()
  await page.getByTestId('tile-read').click()
  await expect(page.getByTestId('tile-read-result')).toContainText('Outside temperature')
  await expect(page.getByTestId('tile-editor-preview').getByTestId('tile-value')).toHaveText('3.6°C')
}

test.describe('the settings tab', () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })

  test('lists the tiles, in order, with a preview of each', async ({ page }) => {
    await openTiles(page)

    await expect(page.getByTestId('tile-card')).toHaveCount(3)
    await expect(page).toHaveScreenshot('tiles-settings.png', { fullPage: true })
  })

  test('edits a tile, with its value read from Home Assistant', async ({ page }) => {
    await editOutside(page)

    await expect(page.getByTestId('tile-preview-shows')).toBeVisible()
    await expect(page.getByTestId('tile-editor')).toHaveScreenshot('tiles-editor.png')
  })

  test('gives a tile an underline that follows another entity', async ({ page }) => {
    await editOutside(page)
    await page.route('**/api/tiles/check', route => route.fulfill({ json: { ...CHECK, entity_id: 'sensor.solar_power', name: 'Solar power', reading: { ...CHECK.reading, state: '2480', unit: 'W' } } }))
    await page.getByTestId('tile-underline-switch').click()
    await page.getByTestId('tile-underline-entity').fill('sensor.solar_power')
    await page.getByTestId('tile-underline-max').fill('4000')
    await page.getByTestId('tile-underline-read').click()

    await expect(page.getByTestId('tile-underline-read-result')).toContainText('Solar power')
    await expect(page.getByTestId('tile-editor-preview').getByTestId('tile-underline')).toBeVisible()
    await expect(page.getByTestId('tile-editor')).toHaveScreenshot('tiles-editor-underline.png')
  })

  test('edits a tile as code, the preview following it (issue 202)', async ({ page }) => {
    await editOutside(page)
    await page.getByTestId('editor-mode-code').click()

    await expect(page.getByTestId('code-ok')).toBeVisible()
    await expect(page.getByTestId('tile-editor')).toHaveScreenshot('tiles-editor-code.png')
  })

  test('says what is wrong with the code, line by line', async ({ page }) => {
    await editOutside(page)
    await page.getByTestId('editor-mode-code').click()
    await page.getByTestId('code-text').fill('label: Garden\nentity_id: Outside Temperature\ndecimals: 9\n')

    await expect(page.getByTestId('code-problems')).toContainText('Line 2: entity_id')
    await expect(page.getByTestId('tile-editor')).toHaveScreenshot('tiles-editor-code-problems.png')
  })

  test('says what is wrong with a new tile once Save is tried', async ({ page }) => {
    await openTiles(page, [], false)
    await expect(page.getByTestId('tiles-empty')).toBeVisible()
    await page.getByTestId('new-tile').click()
    await page.getByTestId('condition-add').click()
    await page.getByTestId('tile-save').click()

    await expect(page.getByTestId('tile-entity-error')).toBeVisible()
    await expect(page).toHaveScreenshot('tiles-new-errors.png', { fullPage: true })
  })

  test.describe('on a phone, dark', () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' })

    test('lists the tiles', async ({ page }) => {
      await openTiles(page)
      await expect(page).toHaveScreenshot('tiles-settings-phone-dark.png', { fullPage: true })
    })

    test('edits a tile', async ({ page }) => {
      await editOutside(page)
      await expect(page.getByTestId('tile-editor')).toHaveScreenshot('tiles-editor-phone-dark.png')
    })
  })
})
