import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SharedPhotos from '~/components/settings/SharedPhotos.vue'
import { PIN_HEADER } from '../../shared/remote'
import type { SharedPhotoSummary, SharedPhotosStatus } from '../../shared/sharing'

// The Shared list of Settings → Photos against a pretend server: `$fetch`
// answers as GET /api/shared and DELETE /api/shared/:id do, and every request
// is recorded.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

const MB = 1024 * 1024
const ID_A = 'a'.repeat(64)
const ID_B = 'b'.repeat(64)

const photo = (changes: Partial<SharedPhotoSummary> = {}): SharedPhotoSummary => ({
  id: ID_A,
  url: `/shared/${ID_A}.webp`,
  width: 4000,
  height: 3000,
  caption: 'Isla\'s first day',
  taken_at: '2026-10-27T14:20:00.000Z',
  shared_at: '2026-10-28T09:30:00.000Z',
  display_id: 'hallway',
  on_show: false,
  kind: 'photo',
  duration_ms: null,
  ...changes,
})

const shared = (changes: Partial<SharedPhotosStatus> = {}): SharedPhotosStatus => ({
  enabled: true,
  hold_minutes: 5,
  keep_days: 90,
  max_mb: 2000,
  bytes: 48 * MB,
  count: 2,
  max_video_seconds: 120,
  photos: [photo({ on_show: true }), photo({ id: ID_B, url: `/shared/${ID_B}.webp`, caption: null, shared_at: '2026-10-27T18:00:00.000Z' })],
  ...changes,
})

let response: SharedPhotosStatus
let requests: { method: string, url: string, pin: string | null }[]
/** What a write answers with instead of success, or null. */
let failure: { code: number, message: string } | null
/** The PIN the server wants, or null. */
let pin: string | null
/** Whether GET /api/shared is a route at all. */
let routeExists: boolean

function refusal(code: number, message: string) {
  return Object.assign(new Error(`${code}`), { statusCode: code, data: { statusCode: code, message } })
}

async function server(url: string, options: { method?: string, headers?: Record<string, string> } = {}) {
  const method = options.method ?? 'GET'
  const sentPin = options.headers?.[PIN_HEADER] ?? null
  requests.push({ method, url, pin: sentPin })
  if (method === 'GET') {
    if (url === '/api/shared' && routeExists) return structuredClone(response)
    throw refusal(404, `Not found: ${url}`)
  }
  if (url === '/api/remote/pin') {
    if (sentPin !== pin) throw refusal(401, 'Wrong PIN')
    return undefined
  }
  if (pin !== null && sentPin !== pin) throw refusal(401, 'PIN required')
  if (failure) throw refusal(failure.code, failure.message)
  const id = url.replace('/api/shared/', '')
  response = { ...response, photos: response.photos.filter(item => item.id !== id), count: response.count - 1 }
  return undefined
}

const mounted: { unmount: () => void }[] = []

async function mountSection() {
  const wrapper = await mountSuspended(SharedPhotos)
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof mountSection>>
const find = (wrapper: Wrapper, testid: string) => wrapper.find(`[data-testid="${testid}"]`)
const writes = () => requests.filter(request => request.method !== 'GET' && request.url !== '/api/remote/pin')

beforeEach(() => {
  fetchMock.mockImplementation(server)
  response = shared()
  requests = []
  failure = null
  pin = null
  routeExists = true
  localStorage.clear()
})

afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  fetchMock.mockReset()
})

describe('the Shared list', () => {
  it('says how many photos there are, what they take up, how long they are kept and how long they stay on the wall', async () => {
    const wrapper = await mountSection()

    expect(find(wrapper, 'shared-summary').text()).toBe('2 photos, 48 MB of 2,000 MB · kept for 90 days · shared photos stay on the wall for 5 minutes')
  })

  it('says "kept until deleted" when photos are kept for ever', async () => {
    response = shared({ keep_days: 0, hold_minutes: 60, count: 1, bytes: 3 * MB })
    const wrapper = await mountSection()

    expect(find(wrapper, 'shared-summary').text()).toBe('1 photo, 3 MB of 2,000 MB · kept until deleted · shared photos stay on the wall for 1 hour')
  })

  it('lists each photo with its thumbnail, caption and the date shared', async () => {
    const wrapper = await mountSection()

    const tiles = wrapper.findAll('[data-testid="shared-photo"]')
    expect(tiles).toHaveLength(2)
    const picture = tiles[0]!.find('img')
    expect(picture.attributes('src')).toBe(`/shared/${ID_A}.webp`)
    expect(picture.attributes('loading')).toBe('lazy')
    expect(picture.attributes('alt')).toBe('Isla\'s first day')
    expect(tiles[0]!.find('[data-testid="shared-caption"]').text()).toBe('Isla\'s first day')
    expect(tiles[0]!.find('[data-testid="shared-when"]').text()).toMatch(/^Shared \w{3} 28 Oct 2026, \d\d:\d\d$/)
    expect(tiles[1]!.find('[data-testid="shared-caption"]').exists()).toBe(false)
    expect(tiles[1]!.find('img').attributes('src')).toBe(`/shared/${ID_B}.webp`)
  })

  it('gives a video its poster with a play mark and its length, an animation a loop mark, and a photo no mark', async () => {
    const VIDEO = 'c'.repeat(64)
    const GIF = 'd'.repeat(64)
    response = shared({ count: 3, photos: [
      photo({ id: VIDEO, url: `/shared/${VIDEO}.jpg`, kind: 'video', duration_ms: 83_400 }),
      photo({ id: GIF, url: `/shared/${GIF}.webp`, kind: 'animation' }),
      photo({ id: ID_B }),
    ] })
    const wrapper = await mountSection()

    const tiles = wrapper.findAll('[data-testid="shared-photo"]')
    expect(tiles[0]!.find('img').attributes('src')).toBe(`/shared/${VIDEO}.jpg`)
    expect(tiles[0]!.find('[data-testid="shared-mark"]').attributes('data-kind')).toBe('video')
    expect(tiles[0]!.find('[data-testid="shared-mark"]').text()).toBe('1:23')
    expect(tiles[1]!.find('[data-testid="shared-mark"]').attributes('data-kind')).toBe('animation')
    expect(tiles[1]!.find('[data-testid="shared-mark"]').text()).toBe('Animation')
    expect(tiles[2]!.find('[data-testid="shared-mark"]').exists()).toBe(false)
  })

  it('marks the photo that is on the wall now, and only that one', async () => {
    const wrapper = await mountSection()

    const tiles = wrapper.findAll('[data-testid="shared-photo"]')
    expect(tiles[0]!.find('[data-testid="shared-on-show"]').text()).toBe('On the wall')
    expect(tiles[1]!.find('[data-testid="shared-on-show"]').exists()).toBe(false)
  })

  it('says what will be listed when there are none', async () => {
    response = shared({ photos: [], count: 0, bytes: 0 })
    const wrapper = await mountSection()

    expect(find(wrapper, 'shared-empty').text()).toBe('Photos shared to the wall will be listed here.')
    expect(find(wrapper, 'shared-list').exists()).toBe(false)
    expect(find(wrapper, 'shared-summary').text()).toContain('0 photos')
  })

  it('shows nothing when sharing is off', async () => {
    response = shared({ enabled: false, photos: [], count: 0, bytes: 0 })
    const wrapper = await mountSection()

    expect(find(wrapper, 'shared-section').exists()).toBe(false)
  })

  it('shows nothing, and no error, when the server has no such route', async () => {
    routeExists = false
    const wrapper = await mountSection()

    expect(find(wrapper, 'shared-section').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })
})

describe('deleting a photo', () => {
  it('asks first, and does nothing when the answer is Cancel', async () => {
    const wrapper = await mountSection()

    await wrapper.findAll('[data-testid="shared-delete"]')[0]!.trigger('click')
    expect(find(wrapper, 'confirm-dialog').exists()).toBe(true)
    expect(find(wrapper, 'confirm-message').text()).toContain('on the wall now')
    await find(wrapper, 'confirm-cancel').trigger('click')

    expect(find(wrapper, 'confirm-dialog').exists()).toBe(false)
    expect(writes()).toEqual([])
    expect(wrapper.findAll('[data-testid="shared-photo"]')).toHaveLength(2)
  })

  it('deletes the photo, then reads the list again', async () => {
    const wrapper = await mountSection()

    await wrapper.findAll('[data-testid="shared-delete"]')[1]!.trigger('click')
    expect(find(wrapper, 'confirm-message').text()).not.toContain('on the wall now')
    await find(wrapper, 'confirm-ok').trigger('click')
    await flushPromises()

    expect(writes()).toEqual([{ method: 'DELETE', url: `/api/shared/${ID_B}`, pin: null }])
    expect(wrapper.findAll('[data-testid="shared-photo"]')).toHaveLength(1)
    expect(find(wrapper, 'shared-note').text()).toBe('Deleted the photo.')
    expect(requests.filter(request => request.method === 'GET' && request.url === '/api/shared')).toHaveLength(2)
  })

  it('asks for the PIN when the server wants one, then deletes with it', async () => {
    pin = '4821'
    const wrapper = await mountSection()

    await wrapper.findAll('[data-testid="shared-delete"]')[0]!.trigger('click')
    await find(wrapper, 'confirm-ok').trigger('click')
    await flushPromises()
    expect(find(wrapper, 'pin-dialog').exists()).toBe(true)
    await find(wrapper, 'pin-input').setValue('4821')
    await find(wrapper, 'pin-dialog').find('form').trigger('submit')
    await flushPromises()

    expect(find(wrapper, 'pin-dialog').exists()).toBe(false)
    expect(writes().map(request => request.pin)).toEqual([null, '4821'])
    expect(wrapper.findAll('[data-testid="shared-photo"]')).toHaveLength(1)
  })

  it('says so when the server refuses, and keeps the list', async () => {
    failure = { code: 500, message: 'boom' }
    const wrapper = await mountSection()

    await wrapper.findAll('[data-testid="shared-delete"]')[0]!.trigger('click')
    await find(wrapper, 'confirm-ok').trigger('click')
    await flushPromises()

    expect(find(wrapper, 'shared-note').text()).toBe('The server couldn\'t delete the photo')
    expect(find(wrapper, 'confirm-dialog').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="shared-photo"]')).toHaveLength(2)
  })

  it('takes a photo that has already gone as deleted, and reads the list again', async () => {
    failure = { code: 404, message: 'Unknown shared photo' }
    const wrapper = await mountSection()

    await wrapper.findAll('[data-testid="shared-delete"]')[0]!.trigger('click')
    await find(wrapper, 'confirm-ok').trigger('click')
    await flushPromises()

    expect(find(wrapper, 'shared-note').exists()).toBe(false)
    expect(requests.filter(request => request.method === 'GET' && request.url === '/api/shared')).toHaveLength(2)
  })
})
