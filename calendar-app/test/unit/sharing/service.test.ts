import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDisplayControl } from '../../../server/control/service'
import type { DisplayControl } from '../../../server/control/service'
import { createEventBus } from '../../../server/events/bus'
import { sharedFileExists } from '../../../server/sharing/files'
import { createSharingService } from '../../../server/sharing/service'
import type { SharingService, SharingServiceOptions } from '../../../server/sharing/service'
import { deleteShared, getShared, listShared, sharedTotals } from '../../../server/sharing/store'
import type { CleanedPhoto } from '../../../server/sharing/clean'
import type { CleanedVideo } from '../../../server/sharing/video'
import type { ShareConfig } from '../../../server/config/schema'
import { ShareError } from '../../../server/sharing/errors'
import { MediaError } from '../../../server/photos/transcode'
import { ftyp, picture } from './helpers'
import { migratedMemoryDb } from '../db/helpers'
import { fakeTranscoder, tempDir } from '../photos/helpers'

// The sharing service over the real display control, an in-memory database and a
// real folder. The photo service is a stub: it only has to be told to list the feed.

const NOW = new Date('2026-12-09T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const idOf = (digit: string) => digit.repeat(64)

const photo = (digit: string, extra: Partial<CleanedPhoto> = {}): CleanedPhoto => ({
  id: idOf(digit), data: Buffer.from(`photo ${digit}`), width: 400, height: 300, orientation: 'landscape', takenAt: null, kind: 'photo', ...extra,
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

async function setup(config: Partial<ShareConfig> = {}, extra: { noFfmpeg?: boolean } = {}) {
  const { db } = migratedMemoryDb()
  const dir = join(await tempDir(), 'shared')
  const bus = createEventBus()
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const shareConfig: ShareConfig = { enabled: true, hold_minutes: 5, keep_days: 90, max_mb: 2000, max_video_seconds: 120, ...config }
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
  const events: string[] = []
  const prepareClip = vi.fn(async (_id: string) => true)
  const fake = fakeTranscoder()
  // The fake's poster is text; a real one is a PNG that gets turned into a WebP.
  const png = await picture('png', 64, 36)
  fake.transcoder.extractPoster = async () => png
  const runs = vi.fn()
  const runTranscode: SharingServiceOptions['runTranscode'] = (job) => {
    runs()
    return job(fake.transcoder, new AbortController().signal)
  }
  const sharing: SharingService = createSharingService({
    db, dir, config: () => shareConfig, control, displayIds: () => ['hallway', 'kitchen'], refreshFeed, log, now: () => new Date(),
    transcoder: () => (extra.noFfmpeg ? undefined : fake.transcoder), runTranscode, prepareClip, videoMaxHeight: () => 1080,
  })
  bus.on('photo.next', () => events.push('photo.next'))
  return { db, dir, control, sharing, refreshFeed, photoNext, log, prepareClip, runs, fake, events }
}

describe('share', () => {
  it('stores the photos, lists the feed, and puts them on the display before it answers', async () => {
    const { sharing, db, dir, control, refreshFeed, photoNext } = await setup()

    const stored = await sharing.share({ displayId: 'hallway', items: [photo('a'), photo('b', { width: 300, height: 400, orientation: 'portrait' })], caption: 'Beach day', minutes: 10 })

    expect(stored).toEqual([{ id: idOf('a'), width: 400, height: 300, kind: 'photo' }, { id: idOf('b'), width: 300, height: 400, kind: 'photo' }])
    expect(listShared(db).map(row => [row.id, row.caption, row.displayId, row.bytes])).toEqual(expect.arrayContaining([[idOf('a'), 'Beach day', 'hallway', 7], [idOf('b'), 'Beach day', 'hallway', 7]]))
    expect(sharedFileExists(dir, idOf('a')) && sharedFileExists(dir, idOf('b'))).toBe(true)
    expect(refreshFeed).toHaveBeenCalled()
    expect(control.getState('hallway')).toMatchObject({ view: 'photo', screen: 'on', shared: { photos: [idOf('a'), idOf('b')], index: 0, until: new Date(NOW.getTime() + 10 * 60_000).toISOString() } })
    expect(photoNext).toHaveBeenCalledWith({ displayId: 'hallway' })
    expect(control.getState('kitchen').shared).toBeNull()
  })

  it('uses the config hold when the upload says none, and holds until changed for null', async () => {
    const { sharing, control } = await setup({ hold_minutes: 7 })

    await sharing.share({ displayId: 'hallway', items: [photo('a')], caption: null, minutes: undefined })
    expect(control.getState('hallway').shared!.until).toBe(new Date(NOW.getTime() + 7 * 60_000).toISOString())

    await sharing.share({ displayId: 'kitchen', items: [photo('a')], caption: null, minutes: null })
    expect(control.getState('kitchen').shared!.until).toBeNull()
  })

  it('stores a repeated photo once and answers it once', async () => {
    const { sharing, db, control } = await setup()
    const stored = await sharing.share({ displayId: 'hallway', items: [photo('a'), photo('a'), photo('b')], caption: null, minutes: 5 })

    expect(stored.map(item => item.id)).toEqual([idOf('a'), idOf('b')])
    expect(sharedTotals(db).count).toBe(2)
    expect(control.getState('hallway').shared!.photos).toEqual([idOf('a'), idOf('b')])
  })

  it('never logs the caption', async () => {
    const { sharing, log } = await setup()
    await sharing.share({ displayId: 'hallway', items: [photo('a')], caption: 'Grandma at the beach', minutes: 5 })

    expect(log.info).toHaveBeenCalledWith('[share] hallway: 1 item shared, held 5 min')
    const everything = JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls])
    expect(everything).not.toContain('Grandma')
  })

  it('deletes the oldest photos to stay under max_mb, but never one a display is showing', async () => {
    const { sharing, db, dir, control } = await setup({ max_mb: 1 })
    await sharing.share({ displayId: 'hallway', items: [photo('a', { data: Buffer.alloc(700_000) })], caption: null, minutes: null })

    // Over the limit now, but the hallway is showing the first one, so only the new one could go, and it was just uploaded.
    vi.setSystemTime(new Date(NOW.getTime() + 1000))
    await sharing.share({ displayId: 'kitchen', items: [photo('b', { data: Buffer.alloc(700_000) })], caption: null, minutes: null })
    expect(listShared(db).map(row => row.id).sort()).toEqual([idOf('a'), idOf('b')])

    // Once the hallway has moved on from it, the oldest goes to make room for the next.
    control.applyCommand('hallway', { type: 'end_shared' })
    vi.setSystemTime(new Date(NOW.getTime() + 2000))
    await sharing.share({ displayId: 'kitchen', items: [photo('c', { data: Buffer.alloc(300_000) })], caption: null, minutes: null })

    expect(listShared(db).map(row => row.id).sort()).toEqual([idOf('b'), idOf('c')])
    expect(existsSync(join(dir, `${idOf('a')}.webp`))).toBe(false)
  })
})

describe('remove', () => {
  it('deletes the row, the file and the feed entry, and takes the photo off every share that holds it', async () => {
    const { sharing, db, dir, control, refreshFeed } = await setup()
    await sharing.share({ displayId: 'hallway', items: [photo('a'), photo('b')], caption: null, minutes: 5 })
    await sharing.share({ displayId: 'kitchen', items: [photo('a')], caption: null, minutes: 5 })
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
    await sharing.share({ displayId: 'hallway', items: [photo('a')], caption: null, minutes: null })
    await sharing.share({ displayId: 'kitchen', items: [photo('b')], caption: null, minutes: 1 })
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
    await sharing.share({ displayId: 'hallway', items: [photo('a'), photo('b')], caption: null, minutes: 5 })
    await sharing.share({ displayId: 'kitchen', items: [photo('c')], caption: null, minutes: 5 })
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
    await sharing.share({ displayId: 'hallway', items: [photo('a', { takenAt: new Date('2024-07-14T10:30:00Z') })], caption: 'Beach', minutes: null })
    vi.setSystemTime(new Date(NOW.getTime() + 1000))
    await sharing.share({ displayId: 'kitchen', items: [photo('b')], caption: null, minutes: 1 })
    vi.setSystemTime(new Date(NOW.getTime() + 2 * 60_000))
    await vi.advanceTimersByTimeAsync(0)

    expect(sharing.status()).toEqual({
      enabled: true, hold_minutes: 9, keep_days: 0, max_mb: 50, max_video_seconds: 120, bytes: 14, count: 2,
      photos: [
        { id: idOf('b'), url: `/shared/${idOf('b')}.webp`, width: 400, height: 300, caption: null, taken_at: null, shared_at: new Date(NOW.getTime() + 1000).toISOString(), display_id: 'kitchen', on_show: false, kind: 'photo', duration_ms: null },
        { id: idOf('a'), url: `/shared/${idOf('a')}.webp`, width: 400, height: 300, caption: 'Beach', taken_at: '2024-07-14T10:30:00.000Z', shared_at: NOW.toISOString(), display_id: 'hallway', on_show: true, kind: 'photo', duration_ms: null },
      ],
    })
  })
})

/** The bytes of an uploaded video: they start as an MP4 does, and say which clip they are (the fake transcoder keys on all of it). */
const upload = (name: string) => Buffer.concat([ftyp('isom', 'mp41'), Buffer.from(name)])
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const MB = 1024 * 1024

describe('prepare', () => {
  it('makes the items in upload order: a picture cleaned, a video transcoded, and a work folder that discard removes', async () => {
    const { sharing, fake, dir, runs } = await setup()
    const clip = upload('one')
    const prepared = await sharing.prepare([clip, await picture('png', 40, 20)])

    expect(prepared.items.map(item => item.kind)).toEqual(['video', 'photo'])
    const video = prepared.items[0] as CleanedVideo
    expect(video).toMatchObject({ id: sha(clip), width: 1280, height: 720, orientation: 'landscape', durationMs: 3000, takenAt: null })
    expect(video.clip && existsSync(video.clip)).toBe(true)
    expect(video.poster).not.toBeNull()
    expect(fake.options[0]).toMatchObject({ maxHeight: 1080 })
    expect(fake.options[0]!.maxSeconds).toBeUndefined()
    expect(runs).toHaveBeenCalledOnce()

    prepared.discard()
    expect(existsSync(video.clip!)).toBe(false)
    expect(readdirSync(join(dir, '.work'))).toEqual([])
  })

  it('refuses a picture over 25 MB, and pictures together over 100 MB, before any transcode starts', async () => {
    const { sharing, runs, fake, dir } = await setup()
    const refusal = async (files: Buffer[]) => sharing.prepare(files).then(() => undefined, (caught: unknown) => caught)

    expect(await refusal([upload('a'), Buffer.alloc(25 * MB + 1)])).toMatchObject({ statusCode: 413, message: 'That picture is too large. The most is 25 MB' })
    expect(await refusal([upload('a'), ...Array.from({ length: 5 }, () => Buffer.alloc(21 * MB))])).toMatchObject({ statusCode: 413 })
    expect(runs).not.toHaveBeenCalled()
    expect(fake.transcoded).toEqual([])
    expect(existsSync(join(dir, '.work'))).toBe(false)
  })

  it('refuses a video over 200 MB, and a whole upload over 250 MB', async () => {
    const { sharing, runs } = await setup()
    const big = Buffer.concat([upload('big'), Buffer.alloc(200 * MB)])
    await expect(sharing.prepare([big])).rejects.toMatchObject({ statusCode: 413, message: 'That video is too big. The most is 200 MB' })
    const nearly = Buffer.concat([upload('near'), Buffer.alloc(199 * MB)])
    await expect(sharing.prepare([nearly, Buffer.alloc(20 * MB), Buffer.alloc(20 * MB), Buffer.alloc(20 * MB)])).rejects.toMatchObject({ statusCode: 413, message: 'That upload is too large. The most is 250 MB' })
    expect(runs).not.toHaveBeenCalled()
  })

  it('probes every video before it transcodes any: a later one that is too long refuses the whole upload with nothing transcoded', async () => {
    const { sharing, runs, fake, dir } = await setup({ max_video_seconds: 120 })
    const probe = fake.transcoder.probe
    fake.transcoder.probe = async (file, options) => {
      const info = await probe(file, options)
      return (await readFile(file)).toString().includes('long') ? { ...info, durationMs: 121_000 } : info
    }

    await expect(sharing.prepare([upload('short'), upload('long')])).rejects.toMatchObject({ statusCode: 413, message: 'That video is too long. The most is 2 minutes' })

    expect(runs).not.toHaveBeenCalled()
    expect(readdirSync(join(dir, '.work'))).toEqual([])
  })

  it('refuses a bad picture after the sizes and before any probe or transcode', async () => {
    const { sharing, runs } = await setup()
    await expect(sharing.prepare([upload('a'), Buffer.from('not a picture')])).rejects.toMatchObject({ statusCode: 415, message: "That file isn't a picture" })
    expect(runs).not.toHaveBeenCalled()
  })

  it('says so when there is no ffmpeg, and for a video it cannot probe', async () => {
    const without = await setup({}, { noFfmpeg: true })
    await expect(without.sharing.prepare([upload('a')])).rejects.toMatchObject({ statusCode: 415, message: "This wall can't take videos: ffmpeg isn't installed on its server" })
    // A picture is still fine without ffmpeg.
    expect((await without.sharing.prepare([await picture('png', 10, 10)])).items).toHaveLength(1)

    const { sharing, fake } = await setup()
    fake.transcoder.probe = () => Promise.reject(new MediaError('has no video'))
    await expect(sharing.prepare([upload('audio')])).rejects.toMatchObject({ statusCode: 415, message: "That file isn't a picture or a video" })
  })

  it('transcodes the same clip once when it is twice in an upload, and not at all when it is stored already', async () => {
    const { sharing, fake } = await setup()
    const clip = upload('same')
    const prepared = await sharing.prepare([clip, clip])
    expect(fake.transcoded).toHaveLength(1)
    expect(prepared.items[0]).toBe(prepared.items[1])
    await sharing.share({ displayId: 'hallway', items: prepared.items, caption: null, minutes: 5 })
    prepared.discard()

    const again = await sharing.prepare([clip])
    expect(fake.transcoded).toHaveLength(1)
    expect(again.items[0]).toMatchObject({ kind: 'video', id: sha(clip), clip: null, poster: null, width: 1280, height: 720, durationMs: 3000 })
  })

  it('answers a transcode that fails as a video that cannot be read, and one cut off by a stop as a plain error', async () => {
    const { sharing, fake } = await setup()
    fake.failing.set(upload('bad').toString(), new MediaError('broken', 'unreadable'))
    await expect(sharing.prepare([upload('bad')])).rejects.toMatchObject({ statusCode: 415, message: "That video can't be read" })
    fake.failing.set(upload('stopped').toString(), new MediaError('stopped', 'aborted'))
    const error = await sharing.prepare([upload('stopped')]).then(() => undefined, (caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(ShareError)
  })
})

describe('share with videos', () => {
  it('stores the MP4 and the poster, and has the clip made before the wall is told', async () => {
    const { sharing, db, dir, control, prepareClip, events } = await setup()
    const clip = upload('one')
    const prepared = await sharing.prepare([clip, await picture('png', 40, 20)])
    let release = () => {}
    prepareClip.mockImplementation(async (id) => {
      events.push(`clip ${id.slice(0, 12)}`)
      await new Promise<void>(resolve => (release = resolve))
      return true
    })

    const done = sharing.share({ displayId: 'hallway', items: prepared.items, caption: 'Clip', minutes: 5 })
    await vi.advanceTimersByTimeAsync(0)
    // Still waiting for the clip: the wall has been told nothing.
    expect(control.getState('hallway').shared).toBeNull()
    expect(prepareClip).toHaveBeenCalledOnce()
    release()
    await vi.advanceTimersByTimeAsync(0)
    const answer = await done
    prepared.discard()

    const id = sha(clip)
    expect(answer).toEqual([{ id, width: 1280, height: 720, kind: 'video' }, { id: answer[1]!.id, width: 40, height: 20, kind: 'photo' }])
    expect(prepareClip).toHaveBeenCalledWith(`shared:${id}`)
    expect(events[0]).toBe(`clip ${`shared:${id}`.slice(0, 12)}`)
    expect(events.indexOf('photo.next')).toBeGreaterThan(0)
    expect(existsSync(join(dir, `${id}.mp4`)) && existsSync(join(dir, `${id}.webp`))).toBe(true)
    expect(sharedFileExists(dir, id, 'video')).toBe(true)
    const row = getShared(db, id)!
    expect(row).toMatchObject({ kind: 'video', durationMs: 3000, width: 1280, height: 720 })
    expect(row.bytes).toBe(statSync(join(dir, `${id}.mp4`)).size + statSync(join(dir, `${id}.webp`)).size)
    expect(control.getState('hallway').shared!.photos).toEqual([id, answer[1]!.id])
  })

  it('leaves out a video whose clip cannot be made, with a warning that names no path or caption, and refuses when none is left', async () => {
    const { sharing, control, prepareClip, log } = await setup()
    const [good, bad] = [upload('good'), upload('bad')]
    prepareClip.mockImplementation(async id => !id.endsWith(sha(bad)))
    const prepared = await sharing.prepare([good, bad])

    const answer = await sharing.share({ displayId: 'hallway', items: prepared.items, caption: 'Secret', minutes: 5 })
    expect(answer.map(item => item.id)).toEqual([sha(good)])
    expect(control.getState('hallway').shared!.photos).toEqual([sha(good)])
    expect(log.warn).toHaveBeenCalledOnce()
    expect(JSON.stringify(log.warn.mock.calls)).not.toMatch(/Secret|\.work|\.mp4/)

    prepareClip.mockResolvedValue(false)
    const other = await sharing.prepare([upload('other')])
    await expect(sharing.share({ displayId: 'kitchen', items: other.items, caption: null, minutes: 5 })).rejects.toMatchObject({ statusCode: 415, message: "That video can't be played" })
    expect(control.getState('kitchen').shared).toBeNull()
    prepared.discard()
    other.discard()
  })

  it('keeps an animation in the share and asks for its clip', async () => {
    const { sharing, prepareClip, control } = await setup()
    prepareClip.mockResolvedValue(false)
    const answer = await sharing.share({ displayId: 'hallway', items: [photo('a', { kind: 'animation' })], caption: null, minutes: 5 })
    expect(answer).toEqual([{ id: idOf('a'), width: 400, height: 300, kind: 'animation' }])
    expect(prepareClip).toHaveBeenCalledWith(`shared:${idOf('a')}`)
    expect(control.getState('hallway').shared!.photos).toEqual([idOf('a')])
  })

  it('treats a video with a missing file as not stored, so it is made again', async () => {
    const { sharing, dir, fake } = await setup()
    const clip = upload('gone')
    const first = await sharing.prepare([clip])
    await sharing.share({ displayId: 'hallway', items: first.items, caption: null, minutes: 5 })
    first.discard()
    rmSync(join(dir, `${sha(clip)}.mp4`))

    ;(await sharing.prepare([clip])).discard()
    expect(fake.transcoded).toHaveLength(2)
  })

  it('empties the work folder', async () => {
    const { sharing, dir } = await setup()
    mkdirSync(join(dir, '.work', 'left'), { recursive: true })
    sharing.emptyWork()
    expect(existsSync(join(dir, '.work'))).toBe(false)
  })
})
