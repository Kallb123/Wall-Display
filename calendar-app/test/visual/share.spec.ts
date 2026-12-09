import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { SHARE_QUERY_MESSAGES } from '../../app/utils/keptShares'

// A photo shared to the installed remote (PR W.2): the browser POSTs the share to
// /remote/share, the remote's service worker (public/remote-sw.js) keeps the files in the
// Cache API and redirects to /remote?share=<key>, and the page opens the share sheet with
// them. These run against the real built server and the real worker, so nothing is played
// by `page.route` (a route would take the request before the worker saw it). Without the
// worker the server answers the POST itself (server/routes/remote/share.post.ts).

const PHOTOS = join(import.meta.dirname, '../fixtures/photos')
const CACHE = 'wall-remote-share-v1'

test.use({ viewport: { width: 390, height: 844 } })

/** What the browser does when a phone shares pictures to the installed remote: a form POST of `file` parts, as a navigation. */
async function postShare(page: Page, files: string[]) {
  await page.evaluate(() => {
    const form = document.createElement('form')
    form.id = 'share-form'
    form.method = 'post'
    form.enctype = 'multipart/form-data'
    form.action = '/remote/share?id=kitchen'
    const input = document.createElement('input')
    input.type = 'file'
    input.name = 'file'
    input.multiple = true
    input.id = 'share-files'
    form.append(input)
    document.body.append(form)
  })
  await page.locator('#share-files').setInputFiles(files)
  await page.evaluate(() => (document.getElementById('share-form') as HTMLFormElement).submit())
}

/** The number of entries in the kept shares' cache. */
const keptEntries = (page: Page) => page.evaluate(async (name) => {
  if (!(await caches.has(name))) return 0
  return (await (await caches.open(name)).keys()).length
}, CACHE)

test.describe('with the worker', () => {
  test.use({ serviceWorkers: 'allow' })

  test('keeps the files, opens the sheet with them, and forgets them when it is cancelled', async ({ page }) => {
    await page.goto('/remote?id=kitchen')
    await expect(page.getByTestId('display-name')).toHaveText('Kitchen')
    // Registered, and in charge of the page once it has claimed it.
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null)

    await postShare(page, [join(PHOTOS, 'sunset-landscape.jpg'), join(PHOTOS, 'tall-portrait.jpg')])

    await expect(page.getByTestId('share-sheet')).toBeVisible()
    await expect(page.getByTestId('share-thumb')).toHaveCount(2)
    await expect(page.getByTestId('share-count')).toHaveText('2 photos')
    // The page lands on the remote, without the share in the address, so a reload doesn't open it again.
    await expect(page).toHaveURL(/\/remote\?id=kitchen$/)
    expect(await keptEntries(page)).toBe(3)

    await page.getByTestId('share-cancel').click()

    await expect(page.getByTestId('share-sheet')).toHaveCount(0)
    await expect.poll(() => keptEntries(page)).toBe(0)
    await page.reload()
    await expect(page.getByTestId('display-name')).toHaveText('Kitchen')
    await expect(page.getByTestId('share-sheet')).toHaveCount(0)
  })

  test('says nothing came through when the share held no files', async ({ page }) => {
    await page.goto('/remote?id=kitchen')
    await expect(page.getByTestId('display-name')).toHaveText('Kitchen')
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null)

    await page.evaluate(() => {
      const form = document.createElement('form')
      form.method = 'post'
      form.enctype = 'multipart/form-data'
      form.action = '/remote/share?id=kitchen'
      form.id = 'share-form'
      document.body.append(form)
    })
    await page.evaluate(() => (document.getElementById('share-form') as HTMLFormElement).submit())

    await expect(page.getByTestId('error')).toContainText(SHARE_QUERY_MESSAGES.none)
    await expect(page).toHaveURL(/\/remote\?id=kitchen$/)
  })
})

test.describe('without the worker', () => {
  // The default for these specs: workers are blocked, as they are on a phone that has not opened the remote since it was updated.
  test('the server sends the phone back with a message to open the remote once', async ({ page }) => {
    await page.goto('/remote?id=kitchen')
    await expect(page.getByTestId('display-name')).toHaveText('Kitchen')

    await postShare(page, [join(PHOTOS, 'sunset-landscape.jpg')])

    await expect(page.getByTestId('error')).toContainText(SHARE_QUERY_MESSAGES.unavailable)
    await expect(page).toHaveURL(/\/remote\?id=kitchen$/)
    await expect(page.getByTestId('share-sheet')).toHaveCount(0)
  })
})
