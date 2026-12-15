import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { photoResponseSchema } from '../../shared/photos'
import type { PhotoInfo } from '../../shared/photos'
import { NOW, playServer } from './helpers'

// Photos keep turning while the server is out of reach (docs/schedules-plan.md
// §4.2, PR P.7). Online, the photo frame is given two of the server's real
// renders, which the display's service worker keeps in `wall-photos` and the
// page lists in localStorage. Then the network goes, the page is reloaded from
// the worker's shell, and the frame turns through the kept photos on the
// server's last interval with nothing from the server.

test.use({ serviceWorkers: 'allow' })

const INTERVAL_SECONDS = 30

/** The server's next photo for a display no spec shows, until it is the one wanted (see photo.spec.ts). */
async function photoNamed(request: APIRequestContext, id: string): Promise<PhotoInfo> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await request.get('/api/photos/next?display=kitchen')
    const { photo } = photoResponseSchema.parse(await response.json())
    if (photo?.id === id) return photo
    if (!photo) await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`The server never offered ${id}`)
}

test('the photo frame turns through the kept photos with the server gone', async ({ page, context, request }) => {
  const sunset = await photoNamed(request, 'local:sunset-landscape.jpg')
  const tall = await photoNamed(request, 'local:tall-portrait.jpg')
  let answer = sunset
  await page.route('**/api/photos/next**', route => route.fulfill({ json: { photo: answer, interval_seconds: INTERVAL_SECONDS } }))
  await page.clock.install({ time: NOW })
  const server = await playServer(page, { view: 'photo' }, undefined, null, { ownClock: true })
  await page.goto('/display?id=hallway')
  const top = page.locator('[data-testid^="photo-layer-"].top')
  await expect(top).toHaveAttribute('src', sunset.url)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)

  // Load once more under the worker, so it sees the shell and the photos; then show the second photo.
  await page.reload()
  await expect(top).toHaveAttribute('src', sunset.url)
  answer = tall
  server.sendPhotoNext()
  await expect(top).toHaveAttribute('src', tall.url)
  await expect.poll(() => page.evaluate(async () => (await (await caches.open('wall-photos')).keys()).map(key => new URL(key.url).pathname).sort())).toEqual([sunset.url, tall.url].sort())
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('wallcal:photos:hallway') ?? '{}').photos?.length)).toBe(2)

  await context.setOffline(true)
  await page.unroute('**/api/photos/next**')
  await page.route('**/api/photos/next**', route => route.abort())
  await page.routeWebSocket(/\/_ws/, socket => socket.close())
  await page.reload()

  await expect(page.getByTestId('offline-badge')).toBeVisible()
  // The oldest kept photo first, then on by itself after the interval, round and round.
  await expect(top).toHaveAttribute('src', sunset.url)
  await expect.poll(() => top.evaluate(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0)).toBe(true)
  await page.clock.fastForward(INTERVAL_SECONDS * 1000)
  await expect(top).toHaveAttribute('src', tall.url)
  await expect.poll(() => top.evaluate(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0)).toBe(true)
  await page.clock.fastForward(INTERVAL_SECONDS * 1000)
  await expect(top).toHaveAttribute('src', sunset.url)
  await context.setOffline(false)
})
