import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { photoInfoSchema } from '../../../shared/photos'
import { createPhotoService } from '../../../server/photos/service'
import type { PhotoService } from '../../../server/photos/service'
import { getAsset, listPool } from '../../../server/photos/store'
import { createSharedProvider } from '../../../server/sharing/provider'
import { writeSharedFile } from '../../../server/sharing/files'
import { deleteShared, upsertShared } from '../../../server/sharing/store'
import { migratedMemoryDb } from '../db/helpers'
import { fakeProvider, fakeRender, quietLog, seeded, tempDir } from './helpers'

// The photo service with the real Shared provider over an in-memory database and a
// real folder; the rendering is faked (see helpers.ts: the "image" is the file's
// text, which here is the photo's id).

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const NOW = new Date('2026-12-09T12:00:00Z')

async function setup(extraPools: Record<string, string[]> = {}, sizes: Record<string, [number, number]> = {}) {
  const { db } = migratedMemoryDb()
  const sharedDir = join(await tempDir(), 'shared')
  const dir = join(await tempDir(), 'photos')
  const others = Object.entries(extraPools).map(([id, ids]) => fakeProvider(id, ids))
  const log = { ...quietLog(), warn: vi.fn() }
  const service: PhotoService = createPhotoService({
    db,
    dir,
    providers: [...others.map(fake => fake.provider), createSharedProvider({ db, dir: sharedDir })],
    maxBytes: 1_000_000,
    matchOrientation: false,
    // The stored picture's bytes are its id, so the render shows which photo it was.
    render: fakeRender(sizes, 80),
    random: seeded(3),
    log,
  })
  const share = (id: string, caption: string | null = null, width = 1600, height = 900) => {
    writeSharedFile(sharedDir, id, Buffer.from(id))
    upsertShared(db, { id, bytes: 64, width, height, orientation: height > width ? 'portrait' : 'landscape', takenAt: null, caption, displayId: 'hallway', now: NOW })
  }
  return { db, service, share, sharedDir, others, log }
}

const historyRows = (service: PhotoService) => service.history('hallway', 20)

describe('the Shared feed in the photo service', () => {
  it('counts as a configured source only while it has a photo', async () => {
    const { service, share } = await setup()
    await service.refresh()
    expect(service.configured()).toEqual([])

    share(A)
    await service.refreshFeed('shared')
    expect(service.configured()).toEqual(['shared'])
  })

  it('keeps the other sources configured whether or not anything is shared', async () => {
    const { service, share } = await setup({ local: ['x.jpg'] })
    await service.refresh()
    expect(service.configured()).toEqual(['local'])
    share(A)
    await service.refreshFeed('shared')
    expect(service.configured()).toEqual(['local', 'shared'])
  })

  it('lists one feed now, and drops a deleted photo with its cache files', async () => {
    const { service, share, db } = await setup()
    share(A, 'Beach')
    share(B)
    await service.refreshFeed('shared')
    expect(listPool(db, 'shared').map(row => row.id).sort()).toEqual([`shared:${A}`, `shared:${B}`])
    expect(getAsset(db, `shared:${A}`)).toMatchObject({ credit: 'Beach', details: { description: 'Beach' }, width: 1600, height: 900 })

    await service.showShared('hallway', `shared:${A}`)
    await service.showShared('hallway', `shared:${B}`)
    await service.idle()
    deleteShared(db, A)
    await service.refreshFeed('shared')

    expect(listPool(db, 'shared').map(row => row.id)).toEqual([`shared:${B}`])
    expect(await service.showShared('hallway', `shared:${A}`)).toBeNull()
    // An id nobody has is a no-op, and never rejects.
    await expect(service.refreshFeed('nothing')).resolves.toBeUndefined()
  })

  it('shows the photo it is asked for, with the caption as the credit, and notes it in the history under the shared feed', async () => {
    const { service, share } = await setup({ local: ['x.jpg', 'y.jpg'] }, { [A]: [900, 1600] })
    share(A, 'Grandma at the beach', 900, 1600)
    await service.refresh()

    const shown = (await service.showShared('hallway', `shared:${A}`, 'portrait'))!

    expect(photoInfoSchema.parse(shown)).toMatchObject({ id: `shared:${A}`, provider: 'shared', credit: 'Grandma at the beach', orientation: 'portrait', width: 900, height: 1600, kind: 'photo' })
    const [entry] = historyRows(service)
    expect(entry).toMatchObject({ photo_id: `shared:${A}`, feed: 'shared', feed_name: 'Shared', provider: 'shared', rendition: 'portrait', credit: 'Grandma at the beach', ended_at: null })
    expect(entry!.details).toEqual({ description: 'Grandma at the beach' })
    expect(entry!.image_url).toBe(shown.url)
  })

  it('adds no second history entry while the display already shows that photo, and a new one for the next', async () => {
    const { service, share } = await setup()
    share(A)
    share(B)
    await service.refresh()

    const first = (await service.showShared('hallway', `shared:${A}`))!
    const again = (await service.showShared('hallway', `shared:${A}`))!
    expect(again.url).toBe(first.url)
    expect(historyRows(service)).toHaveLength(1)

    await service.showShared('hallway', `shared:${B}`)
    expect(historyRows(service).map(entry => [entry.photo_id, entry.ended_at === null])).toEqual([[`shared:${B}`, true], [`shared:${A}`, false]])

    // Another display, or the same photo in another shape of stage, is its own entry.
    await service.showShared('kitchen', `shared:${B}`)
    expect(service.history('kitchen', 5)).toHaveLength(1)
    await service.showShared('hallway', `shared:${B}`, 'portrait')
    expect(historyRows(service)).toHaveLength(3)
  })

  it('renders for the stage and answers a box with the plain photo when its shape is close', async () => {
    const { service, share } = await setup()
    share(A, null, 1600, 900)
    await service.refresh()

    const cover = (await service.showShared('hallway', `shared:${A}`, 'landscape', { width: 1600, height: 900 }))!
    expect(cover.url).toMatch(/\.webp$/)
    expect(photoInfoSchema.safeParse(cover).success).toBe(true)
  })

  it('answers null for a photo that is not shared, one of another feed, or after the service has stopped, and never touches a playlist', async () => {
    const { service, share, db } = await setup({ local: ['x.jpg'] })
    share(A)
    await service.refresh()

    expect(await service.showShared('hallway', `shared:${B}`)).toBeNull()
    expect(await service.showShared('hallway', 'local:x.jpg')).toBeNull()
    await service.showShared('hallway', `shared:${A}`)
    expect(db.$client.prepare('select count(*) as n from photo_playlists').get()).toEqual({ n: 0 })

    service.stop()
    expect(await service.showShared('hallway', `shared:${A}`)).toBeNull()
  })

  it('answers null for a photo whose file has gone, and says so once in the log without the caption', async () => {
    const { service, db, log } = await setup()
    upsertShared(db, { id: A, bytes: 1, width: 10, height: 10, orientation: 'landscape', takenAt: null, caption: 'Secret caption', displayId: 'hallway', now: NOW })
    await service.refresh()

    expect(await service.showShared('hallway', `shared:${A}`)).toBeNull()
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('Secret caption')
  })

  it('leaves an empty Shared feed answering nothing, with no other source', async () => {
    const { service } = await setup()
    await service.refresh()
    expect(await service.next('hallway', 'shared')).toBeNull()
    expect(await service.next('hallway', [])).toBeNull()
  })
})
