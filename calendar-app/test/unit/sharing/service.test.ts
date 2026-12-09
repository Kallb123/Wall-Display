import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDisplayControl } from '../../../server/control/service'
import type { DisplayControl } from '../../../server/control/service'
import { createEventBus } from '../../../server/events/bus'
import { sharedFileExists } from '../../../server/sharing/files'
import { createSharingService } from '../../../server/sharing/service'
import type { SharingService } from '../../../server/sharing/service'
import { deleteShared, getShared, listShared, sharedTotals } from '../../../server/sharing/store'
import type { CleanedPhoto } from '../../../server/sharing/clean'
import type { ShareConfig } from '../../../server/config/schema'
import { migratedMemoryDb } from '../db/helpers'
import { tempDir } from '../photos/helpers'

// The sharing service over the real display control, an in-memory database and a
// real folder. The photo service is a stub: it only has to be told to list the feed.

const NOW = new Date('2026-12-09T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const idOf = (digit: string) => digit.repeat(64)

const photo = (digit: string, extra: Partial<CleanedPhoto> = {}): CleanedPhoto => ({
  id: idOf(digit), data: Buffer.from(`photo ${digit}`), width: 400, height: 300, orientation: 'landscape', takenAt: null, ...extra,
})

let controls: DisplayControl[] = []

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})

afterEach(() => {
  for (const control of controls) control.stop()
  controls = []
  vi.useRealTimers()
})

async function setup(config: Partial<ShareConfig> = {}) {
  const { db } = migratedMemoryDb()
  const dir = join(await tempDir(), 'shared')
  const bus = createEventBus()
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const shareConfig: ShareConfig = { enabled: true, hold_minutes: 5, keep_days: 90, max_mb: 2000, ...config }
  const control = createDisplayControl({
    db,
    shareHoldMinutes: () => shareConfig.hold_minutes,
    displays: [{ id: 'hallway', month_return_minutes: 15, week_start: 'monday' }, { id: 'kitchen', month_return_minutes: 15, week_start: 'monday' }],
    timeZone: 'Europe/London',
    bus,
    refresh: () => Promise.resolve(),
    sharedPhotoExists: id => getShared(db, id) !== undefined,
    log,
  })
  controls.push(control)
  const refreshFeed = vi.fn(async () => {})
  const photoNext = vi.fn()
  bus.on('photo.next', photoNext)
  const sharing: SharingService = createSharingService({ db, dir, config: () => shareConfig, control, displayIds: () => ['hallway', 'kitchen'], refreshFeed, log, now: () => new Date() })
  return { db, dir, control, sharing, refreshFeed, photoNext, log }
}

describe('share', () => {
  it('stores the photos, lists the feed, and puts them on the display before it answers', async () => {
    const { sharing, db, dir, control, refreshFeed, photoNext } = await setup()

    const stored = await sharing.share({ displayId: 'hallway', photos: [photo('a'), photo('b', { width: 300, height: 400, orientation: 'portrait' })], caption: 'Beach day', minutes: 10 })

    expect(stored).toEqual([{ id: idOf('a'), width: 400, height: 300 }, { id: idOf('b'), width: 300, height: 400 }])
    expect(listShared(db).map(row => [row.id, row.caption, row.displayId, row.bytes])).toEqual(expect.arrayContaining([[idOf('a'), 'Beach day', 'hallway', 7], [idOf('b'), 'Beach day', 'hallway', 7]]))
    expect(sharedFileExists(dir, idOf('a')) && sharedFileExists(dir, idOf('b'))).toBe(true)
    expect(refreshFeed).toHaveBeenCalled()
    expect(control.getState('hallway')).toMatchObject({ view: 'photo', screen: 'on', shared: { photos: [idOf('a'), idOf('b')], index: 0, until: new Date(NOW.getTime() + 10 * 60_000).toISOString() } })
    expect(photoNext).toHaveBeenCalledWith({ displayId: 'hallway' })
    expect(control.getState('kitchen').shared).toBeNull()
  })

  it('uses the config hold when the upload says none, and holds until changed for null', async () => {
    const { sharing, control } = await setup({ hold_minutes: 7 })

    await sharing.share({ displayId: 'hallway', photos: [photo('a')], caption: null, minutes: undefined })
    expect(control.getState('hallway').shared!.until).toBe(new Date(NOW.getTime() + 7 * 60_000).toISOString())

    await sharing.share({ displayId: 'kitchen', photos: [photo('a')], caption: null, minutes: null })
    expect(control.getState('kitchen').shared!.until).toBeNull()
  })

  it('stores a repeated photo once and answers it once', async () => {
    const { sharing, db, control } = await setup()
    const stored = await sharing.share({ displayId: 'hallway', photos: [photo('a'), photo('a'), photo('b')], caption: null, minutes: 5 })

    expect(stored.map(item => item.id)).toEqual([idOf('a'), idOf('b')])
    expect(sharedTotals(db).count).toBe(2)
    expect(control.getState('hallway').shared!.photos).toEqual([idOf('a'), idOf('b')])
  })

  it('never logs the caption', async () => {
    const { sharing, log } = await setup()
    await sharing.share({ displayId: 'hallway', photos: [photo('a')], caption: 'Grandma at the beach', minutes: 5 })

    expect(log.info).toHaveBeenCalledWith('[share] hallway: 1 photo shared, held 5 min')
    const everything = JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls])
    expect(everything).not.toContain('Grandma')
  })

  it('deletes the oldest photos to stay under max_mb, but never one a display is showing', async () => {
    const { sharing, db, dir, control } = await setup({ max_mb: 1 })
    await sharing.share({ displayId: 'hallway', photos: [photo('a', { data: Buffer.alloc(700_000) })], caption: null, minutes: null })

    // Over the limit now, but the hallway is showing the first one, so only the new one could go, and it was just uploaded.
    vi.setSystemTime(new Date(NOW.getTime() + 1000))
    await sharing.share({ displayId: 'kitchen', photos: [photo('b', { data: Buffer.alloc(700_000) })], caption: null, minutes: null })
    expect(listShared(db).map(row => row.id).sort()).toEqual([idOf('a'), idOf('b')])

    // Once the hallway has moved on from it, the oldest goes to make room for the next.
    control.applyCommand('hallway', { type: 'end_shared' })
    vi.setSystemTime(new Date(NOW.getTime() + 2000))
    await sharing.share({ displayId: 'kitchen', photos: [photo('c', { data: Buffer.alloc(300_000) })], caption: null, minutes: null })

    expect(listShared(db).map(row => row.id).sort()).toEqual([idOf('b'), idOf('c')])
    expect(existsSync(join(dir, `${idOf('a')}.webp`))).toBe(false)
  })
})

describe('remove', () => {
  it('deletes the row, the file and the feed entry, and takes the photo off every share that holds it', async () => {
    const { sharing, db, dir, control, refreshFeed } = await setup()
    await sharing.share({ displayId: 'hallway', photos: [photo('a'), photo('b')], caption: null, minutes: 5 })
    await sharing.share({ displayId: 'kitchen', photos: [photo('a')], caption: null, minutes: 5 })
    refreshFeed.mockClear()

    expect(await sharing.remove(idOf('a'))).toBe(true)

    expect(getShared(db, idOf('a'))).toBeUndefined()
    expect(existsSync(join(dir, `${idOf('a')}.webp`))).toBe(false)
    expect(refreshFeed).toHaveBeenCalledOnce()
    // The hallway carries on with the one that is left; the kitchen's share was only that photo, so it has ended.
    expect(control.getState('hallway').shared).toMatchObject({ photos: [idOf('b')], index: 0 })
    expect(control.getState('kitchen').shared).toBeNull()
  })

  it('says no for a photo that is not stored and for something that is not an id', async () => {
    const { sharing, refreshFeed } = await setup()
    expect(await sharing.remove(idOf('f'))).toBe(false)
    expect(await sharing.remove('../../etc/passwd')).toBe(false)
    expect(refreshFeed).not.toHaveBeenCalled()
  })
})

describe('prune', () => {
  it('deletes what is past keep_days, and not what a display is showing', async () => {
    const { sharing, db, control } = await setup({ keep_days: 30 })
    await sharing.share({ displayId: 'hallway', photos: [photo('a')], caption: null, minutes: null })
    await sharing.share({ displayId: 'kitchen', photos: [photo('b')], caption: null, minutes: 1 })
    vi.setSystemTime(new Date(NOW.getTime() + 40 * DAY))
    await vi.advanceTimersByTimeAsync(0)
    expect(control.getState('kitchen').shared).toBeNull()

    expect(await sharing.prune()).toEqual([idOf('b')])
    expect(listShared(db).map(row => row.id)).toEqual([idOf('a')])
    expect(control.getState('hallway').shared!.photos).toEqual([idOf('a')])
  })
})

describe('forgetMissing', () => {
  it('takes photos that are no longer stored off the shares that name them', async () => {
    const { sharing, db, control, dir } = await setup()
    await sharing.share({ displayId: 'hallway', photos: [photo('a'), photo('b')], caption: null, minutes: 5 })
    await sharing.share({ displayId: 'kitchen', photos: [photo('c')], caption: null, minutes: 5 })
    // The row goes without the control being told (a restore of an old database), and a file goes without its row.
    deleteShared(db, idOf('a'))
    rmSync(join(dir, `${idOf('c')}.webp`))

    sharing.forgetMissing()

    expect(control.getState('hallway').shared).toMatchObject({ photos: [idOf('b')] })
    expect(control.getState('kitchen').shared).toBeNull()
  })
})

describe('status', () => {
  it('lists the photos newest first, with the config, the totals and which are on a wall', async () => {
    const { sharing } = await setup({ hold_minutes: 9, keep_days: 0, max_mb: 50 })
    await sharing.share({ displayId: 'hallway', photos: [photo('a', { takenAt: new Date('2024-07-14T10:30:00Z') })], caption: 'Beach', minutes: null })
    vi.setSystemTime(new Date(NOW.getTime() + 1000))
    await sharing.share({ displayId: 'kitchen', photos: [photo('b')], caption: null, minutes: 1 })
    vi.setSystemTime(new Date(NOW.getTime() + 2 * 60_000))
    await vi.advanceTimersByTimeAsync(0)

    expect(sharing.status()).toEqual({
      enabled: true, hold_minutes: 9, keep_days: 0, max_mb: 50, bytes: 14, count: 2,
      photos: [
        { id: idOf('b'), url: `/shared/${idOf('b')}.webp`, width: 400, height: 300, caption: null, taken_at: null, shared_at: new Date(NOW.getTime() + 1000).toISOString(), display_id: 'kitchen', on_show: false },
        { id: idOf('a'), url: `/shared/${idOf('a')}.webp`, width: 400, height: 300, caption: 'Beach', taken_at: '2024-07-14T10:30:00.000Z', shared_at: NOW.toISOString(), display_id: 'hallway', on_show: true },
      ],
    })
  })
})
