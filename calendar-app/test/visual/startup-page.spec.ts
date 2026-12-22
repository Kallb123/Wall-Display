import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'

// The kiosk's startup page (kiosk/startup.html), opened from disk as the Pi opens it. It is here and not with the
// kiosk's own tests because it needs a browser. No screenshots: only what it says and when it opens the display.
const PAGE = resolve('../kiosk/startup.html')

let dir: string
let statusFile: string
let seq = 0

function writeStatus(status: Record<string, unknown> = {}) {
  writeFileSync(statusFile, `wallcalStatus(${JSON.stringify({
    seq: ++seq,
    ready: false,
    up: 65,
    waited: 5,
    url: 'http://server.invalid/display',
    headline: 'Waiting for Wi-Fi',
    note: '',
    error: '',
    steps: [
      { state: 'done', title: 'Raspberry Pi', detail: 'Started.' },
      { state: 'waiting', title: 'Wi-Fi', detail: 'Looking for <b>Home</b>.' },
    ],
    ...status,
  })})\n`)
}

test.beforeEach(() => {
  // A space in the path, as the page has to cope with one.
  dir = mkdtempSync(join(tmpdir(), 'wallcal startup-'))
  statusFile = join(dir, 'startup-status.js')
})
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('startup page: shows the steps and follows the status file', async ({ page }) => {
  writeStatus()
  await page.goto(`file://${PAGE}#${statusFile}`)
  await expect(page.getByRole('heading')).toHaveText('Waiting for Wi-Fi')
  await expect(page.locator('li')).toHaveCount(2)
  // A network's name is text, never markup.
  await expect(page.locator('li.waiting .detail')).toHaveText('Looking for <b>Home</b>.')
  await expect(page.locator('#times')).toContainText('The Pi started 1 min')

  writeStatus({ headline: 'Waiting for the server', error: 'Connection refused' })
  await expect(page.getByRole('heading')).toHaveText('Waiting for the server')
  await expect(page.locator('#error')).toHaveText('Connection refused')
})

test('startup page: opens the display once the server is ready', async ({ page, baseURL }) => {
  writeStatus()
  await page.goto(`file://${PAGE}#${statusFile}`)
  await expect(page.getByRole('heading')).toHaveText('Waiting for Wi-Fi')
  writeStatus({ ready: true, url: `${baseURL}/api/health` })
  await page.waitForURL('**/api/health')
})

test('startup page: turns with the display and stays on the screen', async ({ page }) => {
  writeStatus({ url: 'http://server.invalid/display?id=kitchen&rotate=90' })
  await page.goto(`file://${PAGE}#${statusFile}`)
  await expect(page.locator('#stage')).toHaveClass('side')
  // Upright on a panel on its side: the stage covers the window, and the list runs down the window's width.
  expect(await page.locator('#stage').boundingBox()).toMatchObject({ x: 0, y: 0, width: 2560, height: 1440 })
  const heading = (await page.getByRole('heading').boundingBox())!
  const steps = (await page.locator('#steps').boundingBox())!
  expect(heading.x).toBeGreaterThan(steps.x)
})
