import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { photoInfoSchema } from '../../../shared/photos'
import { createPhotoService } from '../../../server/photos/service'
import type { PhotoService, PhotoServiceOptions } from '../../../server/photos/service'
import { getAsset, getRendition, markUnplayable } from '../../../server/photos/store'
import { PhotoProviderError } from '../../../server/photos/types'
import { migratedMemoryDb } from '../db/helpers'
import { fakeProvider, fakeRender, fakeTranscoder, MediaError, quietLog, seeded, tempDir } from './helpers'

// The clips of a share (PR W.3): `prepareClip`, `runTranscode`, a provider's own
// clip (`fetchClip`) and a share showing an item that moves. The feed with id
// `shared` is a fake provider here, with a clip that is the text `clip of <id>`.

const VIDEO = { width: 1920, height: 1080, kind: 'video' as const }
const ANIMATION = { width: 800, height: 600, kind: 'animation' as const }

async function setup(options: { withClips?: boolean, transcoder?: boolean, local?: string[], service?: Partial<PhotoServiceOptions> } = {}) {
  const { db } = migratedMemoryDb()
  const dir = join(await tempDir(), 'photos')
  const fake = fakeTranscoder()
  const shared = fakeProvider('shared', [])
  const fetchedClips: string[] = []
  if (options.withClips !== false) {
    // What the Shared feed does: the file is the clip already.
    shared.provider.fetchClip = async (providerAssetId, dest) => {
      if (shared.fetchFails) throw new PhotoProviderError('shared', 'The server did not answer')
      fetchedClips.push(providerAssetId)
      await writeFile(dest, `clip of ${providerAssetId}`)
    }
  }
  const local = fakeProvider('local', options.local ?? [])
  for (const id of options.local ?? []) local.items.set(id, VIDEO)
  const log = { ...quietLog(), warn: vi.fn() }
  const service: PhotoService = createPhotoService({
    db,
    dir,
    providers: [shared.provider, local.provider],
    maxBytes: 1_000_000,
    matchOrientation: false,
    render: fakeRender(),
    random: seeded(5),
    log,
    ...(options.transcoder === false ? {} : { transcoder: () => fake.transcoder }),
    ...options.service,
  })
  return { db, dir, service, fake, shared, local, fetchedClips, log }
}

type Context = Awaited<ReturnType<typeof setup>>

/** Puts items in the Shared feed and lists it. */
async function share(context: Context, items: Record<string, typeof VIDEO | typeof ANIMATION | { width: number, height: number }>) {
  for (const [id, item] of Object.entries(items)) context.shared.items.set(id, item)
  await context.service.refresh()
}

const gate = () => {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

describe('a provider\'s own clip', () => {
  it('stores it as it is, without transcoding, and learns its length from a probe', async () => {
    const context = await setup()
    await share(context, { v: VIDEO })

    expect(await context.service.prepareClip('shared:v')).toBe(true)

    expect(context.fetchedClips).toEqual(['v'])
    expect(context.shared.fetchedFiles).toEqual([])
    expect(context.fake.transcoded).toEqual([])
    expect(getRendition(context.db, 'shared:v', 'video')).toMatchObject({ cacheBytes: 'clip of v'.length })
    const info = (await context.service.showShared('hallway', 'shared:v'))!
    // The fake probe says five seconds.
    expect(info).toMatchObject({ kind: 'video', duration_ms: 5000 })
  })

  it('leaves the item unmade when the provider is down, and asks again at once when someone is waiting for it', async () => {
    const context = await setup()
    await share(context, { v: VIDEO })
    context.shared.fetchFails = true

    expect(await context.service.prepareClip('shared:v')).toBe(false)
    expect(getAsset(context.db, 'shared:v')!.unplayable).toBeNull()
    context.shared.fetchFails = false

    expect(await context.service.prepareClip('shared:v')).toBe(true)
  })
})

describe('prepareClip', () => {
  it('is true at once for a clip that is cached already, and makes it only once', async () => {
    const context = await setup()
    await share(context, { v: VIDEO })

    expect(await context.service.prepareClip('shared:v')).toBe(true)
    expect(await context.service.prepareClip('shared:v')).toBe(true)

    expect(context.fetchedClips).toEqual(['v'])
  })

  it('makes a clip that goes through the transcoder and resolves true when it is there', async () => {
    const context = await setup({ withClips: false })
    await share(context, { v: VIDEO })

    expect(await context.service.prepareClip('shared:v')).toBe(true)

    expect(context.fake.transcoded).toEqual(['v'])
    expect(getRendition(context.db, 'shared:v', 'video')).toBeDefined()
  })

  it('raises a clip that is waiting for the rotation above the others waiting', async () => {
    const context = await setup({ withClips: false, local: ['l1', 'l2', 'l3'] })
    await share(context, { s: VIDEO })
    const hold = gate()
    context.fake.gate = hold.promise

    // The rotation asks for two clips of the local feed (one starts, one waits), then the shared one waits behind them.
    await context.service.next('hallway', 'local')
    await context.service.next('hallway', 'shared')
    const prepared = context.service.prepareClip('shared:s')
    hold.open()
    await prepared
    await context.service.idle()

    expect(context.fake.transcoded).toHaveLength(3)
    expect(context.fake.transcoded[1]).toBe('s')
  })

  it('is false for a still, an item that is not there, an unplayable item and when there is no transcoder', async () => {
    const context = await setup()
    await share(context, { p: { width: 1600, height: 900 }, v: VIDEO, w: VIDEO })
    markUnplayable(context.db, 'shared:w', 'could not be read as a video')

    expect(await context.service.prepareClip('shared:p')).toBe(false)
    expect(await context.service.prepareClip('shared:nothing')).toBe(false)
    expect(await context.service.prepareClip('shared:w')).toBe(false)

    const without = await setup({ transcoder: false })
    await share(without, { v: VIDEO })
    expect(await without.service.prepareClip('shared:v')).toBe(false)
  })

  it('settles with false when the service stops before the clip is made', async () => {
    const context = await setup({ withClips: false })
    await share(context, { v: VIDEO })
    const hold = gate()
    context.fake.gate = hold.promise

    const prepared = context.service.prepareClip('shared:v')
    await vi.waitFor(() => expect(context.fake.transcoded).toEqual(['v']))
    context.service.stop()
    hold.open()

    expect(await prepared).toBe(false)
    expect(await context.service.prepareClip('shared:v')).toBe(false)
  })
})

describe('runTranscode', () => {
  it('runs the job with the tools and resolves with what it returns', async () => {
    const context = await setup()

    const result = await context.service.runTranscode(async (tools, signal) => ({ same: tools === context.fake.transcoder, aborted: signal.aborted }))

    expect(result).toEqual({ same: true, aborted: false })
  })

  it('goes ahead of the clips waiting for the rotation', async () => {
    const context = await setup({ withClips: false, local: ['l1', 'l2', 'l3'] })
    await context.service.refresh()
    const hold = gate()
    context.fake.gate = hold.promise
    // One clip is running and one waits.
    await context.service.next('hallway', 'local')
    await vi.waitFor(() => expect(context.fake.transcoded).toHaveLength(1))
    const doneBefore: number[] = []

    const upload = context.service.runTranscode(async () => { doneBefore.push(context.fake.transcoded.length) })
    hold.open()
    await upload
    await context.service.idle()

    // Only the one that was already running had started when the upload ran.
    expect(doneBefore).toEqual([1])
    expect(context.fake.transcoded).toHaveLength(2)
  })

  it('rejects with unavailable when there is no transcoder', async () => {
    const context = await setup({ transcoder: false })

    const error = await context.service.runTranscode(async () => 1).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(MediaError)
    expect(error).toMatchObject({ code: 'unavailable' })
  })

  it('rejects an upload that is still waiting with aborted when the service stops', async () => {
    const context = await setup({ withClips: false, local: ['l1', 'l2'] })
    await context.service.refresh()
    const hold = gate()
    context.fake.gate = hold.promise
    await context.service.next('hallway', 'local')
    await vi.waitFor(() => expect(context.fake.transcoded).toHaveLength(1))
    const job = vi.fn(async () => 1)

    const upload = context.service.runTranscode(job)
    const outcome = upload.catch((e: unknown) => e)
    context.service.stop()
    hold.open()

    expect(await outcome).toMatchObject({ code: 'aborted' })
    expect(job).not.toHaveBeenCalled()
    await expect(context.service.runTranscode(job)).rejects.toMatchObject({ code: 'aborted' })
  })

  it('passes the job\'s own error to the caller and goes on with the next job', async () => {
    const context = await setup()
    const failing = context.service.runTranscode(async () => { throw new MediaError('could not be read as a video', 'unreadable') })

    await expect(failing).rejects.toMatchObject({ code: 'unreadable', message: 'could not be read as a video' })
    await expect(context.service.runTranscode(async () => 'next')).resolves.toBe('next')
  })
})

describe('showing an item that moves in a share', () => {
  it('shows a video once, with its clip made first, even when short videos loop', async () => {
    const context = await setup({ service: { video: { max_seconds: 60, long: 'trim', loop_short: true, max_height: 1080 }, intervalSeconds: () => 60 } })
    await share(context, { v: VIDEO })

    const info = (await context.service.showShared('hallway', 'shared:v'))!

    expect(photoInfoSchema.parse(info)).toEqual(info)
    expect(info).toMatchObject({ id: 'shared:v', kind: 'video', duration_ms: 5000, loop: false, provider: 'shared' })
    expect(info.video_url).toMatch(/^\/photos\/[0-9a-f]{64}\.mp4$/)
    expect(info.url).toMatch(/^\/photos\/[0-9a-f]{64}\.webp$/)
    const [entry] = context.service.history('hallway', 5)
    expect(entry).toMatchObject({ photo_id: 'shared:v', feed: 'shared', kind: 'video', duration_ms: 5000 })
    expect(getRendition(context.db, 'shared:v', 'video')!.lastShownAt).not.toBeNull()
    // Asked again while it rests there, it is the same clip and no second history entry.
    expect((await context.service.showShared('hallway', 'shared:v'))!.video_url).toBe(info.video_url)
    expect(context.service.history('hallway', 5)).toHaveLength(1)
  })

  it('loops an animation for its turn', async () => {
    const context = await setup({ withClips: false })
    await share(context, { g: ANIMATION })

    const info = (await context.service.showShared('hallway', 'shared:g'))!

    expect(info).toMatchObject({ kind: 'animation', loop: true, duration_ms: null })
    expect(info.video_url).toMatch(/\.mp4$/)
    expect(context.fake.transcoded).toEqual(['g'])
  })

  it('shows an animation as a still when there is no ffmpeg, and answers null for a video', async () => {
    const context = await setup({ transcoder: false })
    await share(context, { g: ANIMATION, v: VIDEO })

    expect(await context.service.showShared('hallway', 'shared:g')).toMatchObject({ kind: 'photo', video_url: null, loop: false })
    expect(await context.service.showShared('hallway', 'shared:v')).toBeNull()
  })

  it('answers null for a video whose clip can\'t be made, and warns about it once with no path', async () => {
    const context = await setup()
    await share(context, { v: VIDEO })
    context.shared.fetchFails = true

    expect(await context.service.showShared('hallway', 'shared:v')).toBeNull()
    expect(await context.service.showShared('hallway', 'shared:v')).toBeNull()

    const warnings = context.log.warn.mock.calls.map(([message]) => String(message)).filter(message => message.includes('shared video'))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).not.toContain(context.dir)
  })

  it('answers null for a video that ffmpeg can\'t read, which is then marked unplayable', async () => {
    const context = await setup({ withClips: false })
    await share(context, { v: VIDEO })
    context.fake.failing.set('v', new MediaError('could not be read as a video', 'unreadable'))

    expect(await context.service.showShared('hallway', 'shared:v')).toBeNull()

    expect(getAsset(context.db, 'shared:v')!.unplayable).toBe('could not be read as a video')
  })
})
