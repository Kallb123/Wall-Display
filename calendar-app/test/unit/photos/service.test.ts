import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PhotoSource } from '../../../shared/display'
import { photoInfoSchema, photoUrl } from '../../../shared/photos'
import { REFRESH_INTERVAL_MS, createPhotoService } from '../../../server/photos/service'
import type { PhotoService, PhotoServiceOptions } from '../../../server/photos/service'
import { photoHistory, photoPlaylists } from '../../../server/db/schema'
import { getAsset, getRendition, listPool } from '../../../server/photos/store'
import { migratedMemoryDb } from '../db/helpers'
import { fakeProvider, fakeRender, fakeTranscoder, MediaError, quietLog, seeded, tempDir } from './helpers'
import type { FakeProvider } from './helpers'

// The service over fake providers, an in-memory database and a real cache
// folder. Rendering is faked too (see helpers.ts): what is being tested is
// which photo is chosen, when it is fetched and what stays in the cache.

afterEach(() => {
  vi.useRealTimers()
})

interface Setup {
  service: PhotoService
  db: ReturnType<typeof migratedMemoryDb>['db']
  dir: string
  providers: Record<string, FakeProvider>
  files: () => string[]
  log: ReturnType<typeof quietLog> & { warn: ReturnType<typeof vi.fn> }
}

async function setup(
  pools: Partial<Record<PhotoSource, string[]>> = { local: ['a', 'b', 'c'] },
  options: Partial<PhotoServiceOptions> & { sizes?: Record<string, [number, number]>, bytes?: number } = {},
  existing?: { db: Setup['db'], dir: string },
): Promise<Setup> {
  const db = existing?.db ?? migratedMemoryDb().db
  const dir = existing?.dir ?? join(await tempDir(), 'photos')
  const providers = Object.fromEntries(Object.entries(pools).map(([id, ids]) => [id, fakeProvider(id as PhotoSource, ids)]))
  const log = { ...quietLog(), warn: vi.fn() }
  const { sizes, bytes, ...rest } = options
  const service = createPhotoService({
    db,
    dir,
    providers: Object.values(providers).map(fake => fake.provider),
    maxBytes: 1_000_000,
    matchOrientation: false,
    render: fakeRender(sizes, bytes),
    random: seeded(7),
    log,
    ...rest,
  })
  const files = () => existsSync(dir) ? readdirSync(dir).filter(name => !name.startsWith('.')) : []
  return { service, db, dir, providers, files, log }
}

/** Lists the providers, as start() does, and waits for it. */
async function listed(context: Setup) {
  await context.service.refresh()
  return context
}

describe('history', () => {
  it('notes each photo handed out, with what its source said, and ends the one before', async () => {
    let clock = new Date('2026-10-28T12:00:00Z')
    const { service, providers, files } = await setup({ local: ['a', 'b'] }, { now: () => clock })
    providers.local!.provider.list = async () => ['a', 'b'].map(providerAssetId => ({ providerAssetId, width: 1600, height: 900, credit: 'Photo by Jane', details: { location: `Place ${providerAssetId}`, people: ['Ada'] } }))
    await service.refresh()

    const first = (await service.next('hallway', 'local'))!
    clock = new Date('2026-10-28T12:05:00Z')
    const second = (await service.next('hallway', 'local'))!
    await service.idle()

    const entries = service.history('hallway', 10)
    expect(entries.map(entry => entry.photo_id)).toEqual([second.id, first.id])
    expect(entries[0]).toMatchObject({
      feed: 'local',
      feed_name: 'Local folder',
      provider: 'local',
      rendition: 'landscape',
      shown_at: '2026-10-28T12:05:00.000Z',
      ended_at: null,
      image_url: second.url,
      width: 1600,
      height: 900,
      orientation: 'landscape',
      taken_at: null,
      credit: 'Photo by Jane',
      details: { location: `Place ${second.id.split(':')[1]}`, people: ['Ada'] },
    })
    expect(entries[1]).toMatchObject({ shown_at: '2026-10-28T12:00:00.000Z', ended_at: '2026-10-28T12:05:00.000Z', image_url: first.url })
    expect(files()).toContain(first.url.split('/').pop())
    expect(service.history('kitchen', 10)).toEqual([])
    expect(service.history('hallway', 1)).toHaveLength(1)
  })

  it('has no image once the file has left the cache, and no feed name once the feed is gone', async () => {
    const context = await setup({ local: ['a'] }, { maxBytes: 150, bytes: 100 })
    const { service, providers } = context
    providers.local!.provider.list = async () => [{ providerAssetId: 'a', width: 1600, height: 900 }]
    await service.refresh()
    const photo = (await service.next('hallway', 'local'))!
    await service.idle()
    expect(service.history('hallway', 10)[0]!.image_url).toBe(photo.url)

    // The photo leaves the pool: its row and renditions go, but the history stays.
    providers.local!.provider.list = async () => []
    await service.refresh({ force: true })

    expect(service.history('hallway', 10)).toHaveLength(1)
    expect(service.history('hallway', 10)[0]).toMatchObject({ photo_id: 'local:a', image_url: null })
  })

  it('names a pool by its own name', async () => {
    const { service, providers } = await setup({ local: ['a'] })
    await service.setPools({ providers: [], groups: [{ id: 'holiday', name: 'Holiday', members: ['local'] }] })
    await service.refresh()
    void providers

    await service.next('hallway', 'holiday')
    await service.idle()

    expect(service.history('hallway', 10)[0]).toMatchObject({ feed: 'holiday', feed_name: 'Holiday', provider: 'local' })
    await service.setPools({ providers: [], groups: [] })
    expect(service.history('hallway', 10)[0]).toMatchObject({ feed: 'holiday', feed_name: null })
  })

  it('records the stage rendition asked for, not the cover file shown', async () => {
    const { service } = await listed(await setup({ local: ['a'] }))

    await service.next('hallway', 'local', 'landscape', { width: 1600, height: 900 })

    expect(service.history('hallway', 10)[0]).toMatchObject({ rendition: 'landscape' })
  })

  it('never stops the frame when the history can\'t be written', async () => {
    const context = await setup({ local: ['a'] })
    await context.service.refresh()
    context.db.$client.exec('drop table photo_history')

    const photo = await context.service.next('hallway', 'local')

    expect(photo).not.toBeNull()
    expect(context.log.warn).toHaveBeenCalledWith(expect.stringContaining('history'))
  })
})

describe('next', () => {
  it('answers a photo from the pool, with where to load it', async () => {
    const { service, files } = await listed(await setup({ local: ['a'] }))

    const photo = await service.next('hallway', 'local')

    expect(photoInfoSchema.parse(photo)).toEqual({
      id: 'local:a',
      url: photoUrl(files()[0]!),
      width: 1600,
      height: 900,
      orientation: 'landscape',
      taken_at: null,
      provider: 'local',
      credit: null,
      // The answer always says what it is; the API leaves these out unless asked (`?media=1`).
      kind: 'photo',
      video_url: null,
      duration_ms: null,
      loop: false,
    })
    expect(photo!.url).toMatch(/^\/photos\/[0-9a-f]{64}\.webp$/)
  })

  it('keeps a feed of the same source apart by its id, and reports the source on the photo', async () => {
    const db = migratedMemoryDb().db
    const dir = join(await tempDir(), 'photos')
    const mountains = fakeProvider('mountains', ['m1', 'm2'], { source: 'unsplash', name: 'Mountains' })
    const lakes = fakeProvider('lakes', ['l1'], { source: 'unsplash' })
    const service = createPhotoService({
      db, dir, providers: [mountains.provider, lakes.provider], maxBytes: 1_000_000, matchOrientation: false, render: fakeRender(), random: seeded(7), log: quietLog(),
    })
    await service.refresh()

    const photo = await service.next('hallway', ['lakes'])
    expect(photo).toMatchObject({ id: 'lakes:l1', provider: 'unsplash' })
    // A reference that names nothing set up falls through to the next, then to the first source's provider.
    expect((await service.next('hallway', ['nothing', 'mountains']))!.id).toMatch(/^mountains:m/)
    expect((await service.next('hallway', 'nothing'))!.id).toMatch(/^mountains:m/)
    expect(service.configured()).toEqual(['unsplash'])
    expect(service.status().providers.map(({ id, name }) => [id, name])).toEqual([['mountains', 'Mountains'], ['lakes', 'Unsplash']])
  })

  it('shows every photo once before any repeats, and then starts again', async () => {
    const { service } = await listed(await setup({ local: ['a', 'b', 'c', 'd'] }))

    const shown: string[] = []
    for (let i = 0; i < 8; i++) shown.push((await service.next('hallway', 'local'))!.id)

    expect([...shown.slice(0, 4)].sort()).toEqual(['local:a', 'local:b', 'local:c', 'local:d'])
    expect([...shown.slice(4)].sort()).toEqual(['local:a', 'local:b', 'local:c', 'local:d'])
    expect(shown[4]).not.toBe(shown[3])
  })

  it('keeps a playlist for each display', async () => {
    const { service } = await listed(await setup({ local: ['a', 'b', 'c'] }))

    const hallway = [(await service.next('hallway', 'local'))!.id, (await service.next('hallway', 'local'))!.id]
    const kitchen = [(await service.next('kitchen', 'local'))!.id, (await service.next('kitchen', 'local'))!.id]

    expect(new Set(hallway).size).toBe(2)
    expect(new Set(kitchen).size).toBe(2)
  })

  it('gives two requests at once for one display two different photos', async () => {
    const { service } = await listed(await setup({ local: ['a', 'b', 'c'] }))

    const [first, second] = await Promise.all([service.next('hallway', 'local'), service.next('hallway', 'local')])

    expect(first!.id).not.toBe(second!.id)
  })

  it('carries on where it left off after a restart', async () => {
    const first = await listed(await setup({ local: ['a', 'b', 'c', 'd', 'e'] }))
    const seen = [(await first.service.next('hallway', 'local'))!.id, (await first.service.next('hallway', 'local'))!.id]
    first.service.stop()

    // A new service, a different random seed, the same database and cache.
    const second = await listed(await setup({ local: ['a', 'b', 'c', 'd', 'e'] }, { random: seeded(99) }, { db: first.db, dir: first.dir }))
    const rest = []
    for (let i = 0; i < 3; i++) rest.push((await second.service.next('hallway', 'local'))!.id)

    expect([...seen, ...rest].sort()).toEqual(['local:a', 'local:b', 'local:c', 'local:d', 'local:e'])
  })

  it('records when a photo was shown', async () => {
    const now = new Date('2026-10-28T12:00:00Z')
    const { service, db } = await listed(await setup({ local: ['a'] }, { now: () => now }))

    await service.next('hallway', 'local')

    expect(listPool(db, 'local')[0]).toMatchObject({ lastShownAt: now })
    expect(getRendition(db, 'local:a', 'landscape')).toMatchObject({ lastShownAt: now, fetchedAt: now })
  })

  it('answers null when there is nothing in the pool', async () => {
    const { service } = await listed(await setup({ local: [] }))

    expect(await service.next('hallway', 'local')).toBeNull()
  })

  it('answers null when no provider is set up', async () => {
    const { service } = await listed(await setup({}))

    expect(await service.next('hallway', 'immich')).toBeNull()
  })

  it('waits for the first listing when the pool is still empty', async () => {
    const context = await setup({ local: ['a'] })
    context.service.start()

    const photo = await context.service.next('hallway', 'local')

    expect(photo?.id).toBe('local:a')
  })
})

describe('which provider', () => {
  it('uses the one the display asks for, if it is set up', async () => {
    const { service } = await listed(await setup({ local: ['a'], immich: ['x'], google: ['g'] }))

    expect((await service.next('hallway', 'google'))!.provider).toBe('google')
    expect((await service.next('hallway', 'local'))!.provider).toBe('local')
    expect((await service.next('hallway', 'immich'))!.provider).toBe('immich')
  })

  it('otherwise uses the first that is: Immich, then Google, then the folder', async () => {
    expect((await (await listed(await setup({ local: ['a'], google: ['g'] }))).service.next('hallway', 'immich'))!.provider).toBe('google')
    expect((await (await listed(await setup({ local: ['a'] }))).service.next('hallway', 'immich'))!.provider).toBe('local')
    expect((await (await listed(await setup({ local: ['a'], immich: ['x'] }))).service.next('hallway', 'google'))!.provider).toBe('immich')
  })

  it('keeps a separate playlist for each provider', async () => {
    const { service } = await listed(await setup({ local: ['a', 'b'], immich: ['x', 'y'] }))

    const local = (await service.next('hallway', 'local'))!.id
    await service.next('hallway', 'immich')
    const localAgain = (await service.next('hallway', 'local'))!.id

    expect(local).not.toBe(localAgain)
  })

  it('lists which providers are set up', async () => {
    const { service } = await setup({ local: [], immich: [] })

    expect(service.configured().sort()).toEqual(['immich', 'local'])
  })
})

describe('photo pools', () => {
  /** A service over the fake `local` provider, with pool providers `~a` and `~b` and a group `mix` of them. */
  async function pooled(options: Partial<PhotoServiceOptions> = {}) {
    const context = await setup({ local: ['l1'] }, options)
    const a = fakeProvider('~a', ['a1', 'a2'], { source: 'unsplash', name: 'Unsplash "a"' })
    const b = fakeProvider('~b', ['b1', 'b2'], { source: 'immich', name: 'Immich album b' })
    const groups = [{ id: 'mix', name: 'Mix', members: ['~a', '~b'] }]
    return { ...context, a, b, groups }
  }

  it('draws from every member of a group, each photo credited to the provider it belongs to', async () => {
    const { service, a, b, groups } = await pooled()
    service.start()
    await service.setPools({ providers: [a.provider, b.provider], groups })
    await service.refresh()

    const seen = []
    for (let i = 0; i < 4; i++) seen.push(await service.next('hallway', 'mix'))

    expect(seen.map(photo => photo!.id).sort()).toEqual(['~a:a1', '~a:a2', '~b:b1', '~b:b2'])
    expect(seen.find(photo => photo!.id === '~a:a1')!.provider).toBe('unsplash')
    expect(seen.find(photo => photo!.id === '~b:b1')!.provider).toBe('immich')
    // Fetched by the provider each belongs to.
    expect(a.fetched.sort()).toEqual(['a1', 'a2'])
    expect(b.fetched.sort()).toEqual(['b1', 'b2'])
  })

  it('keeps the playlist under the group\'s id, apart from its members\'', async () => {
    const { service, db, a, b, groups } = await pooled()
    await service.setPools({ providers: [a.provider, b.provider], groups })
    service.start()
    await service.refresh()

    await service.next('hallway', 'mix')

    const keys = db.select().from(photoPlaylists).all().map(row => row.provider)
    expect(keys).toEqual(['mix'])
  })

  it('skips a group with no running member like an unknown feed', async () => {
    const { service, a, b } = await pooled()
    await service.refresh()
    await service.setPools({ providers: [a.provider, b.provider], groups: [{ id: 'empty', name: 'Empty', members: ['gone'] }, { id: 'mix', name: 'Mix', members: ['~a'] }] })
    await service.refresh()

    expect((await service.next('hallway', ['empty', 'mix']))!.id).toMatch(/^~a:/)
    expect((await service.next('hallway', ['empty']))!.id).toBe('local:l1')
  })

  it('still shows a group\'s other members while one is down', async () => {
    const { service, a, b, groups } = await pooled()
    await service.setPools({ providers: [a.provider, b.provider], groups })
    await service.refresh()
    a.fetchFails = true

    const ids = []
    for (let i = 0; i < 3; i++) ids.push((await service.next('hallway', 'mix'))!.id)

    expect(ids.every(id => id.startsWith('~b:'))).toBe(true)
  })

  it('lists the providers a pool adds at once, and only those', async () => {
    const { service, a, providers } = await pooled()
    service.start()
    await service.idle()
    const before = providers.local!.listCalls

    await service.setPools({ providers: [a.provider], groups: [] })

    expect(a.listCalls).toBe(1)
    expect(providers.local!.listCalls).toBe(before)
    expect(service.status().providers.map(provider => [provider.id, provider.photos])).toEqual([['local', 1], ['~a', 2]])
  })

  it('keeps the running instance of a provider passed again, and refreshes the pool providers too', async () => {
    const { service, a } = await pooled()
    service.start()
    await service.setPools({ providers: [a.provider], groups: [] })
    const again = fakeProvider('~a', ['other'], { source: 'unsplash' })

    await service.setPools({ providers: [again.provider], groups: [] })
    await service.refresh({ force: true })

    expect(again.listCalls).toBe(0)
    expect(a.listCalls).toBe(2)
  })

  it('purges a removed provider\'s photos and files, unless it is also set up in the config', async () => {
    const { service, a, b, db, files } = await pooled()
    service.start()
    await service.setPools({ providers: [a.provider, b.provider], groups: [{ id: 'mix', name: 'Mix', members: ['~a', '~b'] }] })
    await service.refresh()
    for (let i = 0; i < 4; i++) await service.next('hallway', 'mix')
    await service.idle()
    expect(listPool(db, '~b')).toHaveLength(2)
    const before = files().length

    await service.setPools({ providers: [a.provider], groups: [{ id: 'mix', name: 'Mix', members: ['~a'] }] })

    expect(listPool(db, '~b')).toEqual([])
    expect(listPool(db, '~a')).toHaveLength(2)
    expect(files().length).toBeLessThan(before)
    expect(service.status().providers.map(provider => provider.id)).toEqual(['local', '~a'])
    // A pool provider with a static provider's id is ignored, and its removal never touches the static rows.
    await service.setPools({ providers: [fakeProvider('local', ['x']).provider], groups: [] })
    expect(listPool(db, 'local')).toHaveLength(1)
    expect(service.status().providers.map(provider => provider.id)).toEqual(['local'])
  })
})

describe('the cache', () => {
  it('fetches a photo when it is first asked for, and the one after it in the background', async () => {
    const { service, providers, files } = await listed(await setup({ local: ['a', 'b', 'c', 'd'] }))
    const local = providers.local!

    expect(local.fetched).toEqual([])
    const first = await service.next('hallway', 'local')
    await service.idle()

    expect(local.fetched).toHaveLength(2)
    expect(local.fetched[0]).toBe(first!.id.slice('local:'.length))
    expect(files()).toHaveLength(2)

    // The one that was prepared is served from the cache.
    const second = await service.next('hallway', 'local')
    expect(local.fetched).toContain(second!.id.slice('local:'.length))
    expect(local.fetched.filter(id => id === second!.id.slice('local:'.length))).toHaveLength(1)
  })

  it('fetches a photo shown twice only once', async () => {
    const { service, providers } = await listed(await setup({ local: ['a'] }))

    await service.next('hallway', 'local')
    await service.next('hallway', 'local')
    await service.next('hallway', 'local')
    await service.idle()

    expect(providers.local!.fetched).toEqual(['a'])
  })

  it('fetches again a photo whose file has gone', async () => {
    const { service, providers, files, dir } = await listed(await setup({ local: ['a'] }))
    await service.next('hallway', 'local')
    const { rmSync } = await import('node:fs')
    rmSync(join(dir, files()[0]!))

    const photo = await service.next('hallway', 'local')

    expect(providers.local!.fetched).toEqual(['a', 'a'])
    expect(existsSync(join(dir, photo!.url.split('/').pop()!))).toBe(true)
  })

  it('stays under its cap by evicting what was shown longest ago', async () => {
    let clock = 0
    const { service, db, files } = await listed(await setup({ local: ['a', 'b', 'c', 'd', 'e', 'f'] }, { maxBytes: 350, bytes: 100, now: () => new Date(Date.UTC(2026, 9, 28) + clock++ * 1000) }))

    const shown: string[] = []
    for (let i = 0; i < 6; i++) {
      shown.push((await service.next('hallway', 'local'))!.id)
      await service.idle()
    }

    expect(files().length).toBeLessThanOrEqual(3)
    const cached = listPool(db, 'local').filter(row => getRendition(db, row.id, 'landscape')).map(row => row.id)
    // The photo on the display is always one of them.
    expect(cached).toContain(shown.at(-1))
    expect(service.status().cache_bytes).toBeLessThanOrEqual(350)
  })

  it('never evicts the photo on a display or the one prepared next, even with a cap of one photo', async () => {
    const { service, db } = await listed(await setup({ local: ['a', 'b', 'c', 'd'] }, { maxBytes: 100, bytes: 100 }))

    for (let i = 0; i < 4; i++) {
      const photo = await service.next('hallway', 'local')
      await service.idle()
      const rendition = getRendition(db, photo!.id, 'landscape')
      expect(rendition).toBeDefined()
      expect(photo!.url).toBe(photoUrl(rendition!.cacheFile))
    }
  })

  it('never evicts a photo that is on another display', async () => {
    const { service, db } = await listed(await setup({ local: ['a', 'b', 'c', 'd'] }, { maxBytes: 100, bytes: 100 }))
    const onKitchen = await service.next('kitchen', 'local')

    for (let i = 0; i < 3; i++) {
      await service.next('hallway', 'local')
      await service.idle()
    }

    expect(getRendition(db, onKitchen!.id, 'landscape')).toBeDefined()
  })

  it('removes a photo from the cache once the provider no longer lists it, except the one on a display', async () => {
    const context = await listed(await setup({ local: ['a', 'b'] }))
    const { service, providers, db } = context
    await service.next('hallway', 'local')
    await service.next('hallway', 'local')
    await service.idle()
    expect(context.files()).toHaveLength(2)

    providers.local!.items.clear()
    await service.refresh()

    // Both were cached and both have gone from the pool. The one on the display stays until it moves on.
    expect(listPool(db, 'local')).toEqual([])
    expect(context.files()).toHaveLength(1)
    expect(await service.next('hallway', 'local')).toBeNull()
  })

  it('removes files nothing refers to when it starts', async () => {
    const { service, dir, files } = await setup({ local: ['a'] })
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${'0'.repeat(64)}.webp`), 'x')
    writeFileSync(join(dir, `.${'1'.repeat(64)}.webp.abc.tmp`), 'x')

    service.start()
    await service.refresh()

    expect(readdirSync(dir)).toEqual([])
    expect(files()).toEqual([])
  })
})

describe('a provider that is down', () => {
  it('keeps the pool it had when it can\'t be listed, and says so once', async () => {
    const { service, providers, log } = await listed(await setup({ local: ['a', 'b'] }))
    providers.local!.listFails = true

    await service.refresh()
    await service.refresh()

    expect((await service.next('hallway', 'local'))).not.toBeNull()
    expect(service.status().providers[0]).toMatchObject({ id: 'local', photos: 2, last_error: 'The server did not answer' })
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('The server did not answer')
  })

  it('has no photos if it was never reachable, and none cached', async () => {
    const { service, providers } = await setup({ local: ['a'] })
    providers.local!.listFails = true
    await service.refresh()

    expect(await service.next('hallway', 'local')).toBeNull()
  })

  it('recovers: the error clears at the next good listing', async () => {
    const { service, providers, log } = await listed(await setup({ local: ['a'] }))
    providers.local!.listFails = true
    await service.refresh()
    providers.local!.listFails = false

    await service.refresh()

    expect(service.status().providers[0]!.last_error).toBeNull()
    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  it('goes on rotating the photos that are cached when fetching fails', async () => {
    const { service, providers } = await listed(await setup({ local: ['a', 'b', 'c', 'd', 'e', 'f'] }))
    // Cache two of them while it is up.
    const cached = new Set<string>()
    for (let i = 0; i < 2; i++) cached.add((await service.next('hallway', 'local'))!.id)
    await service.idle()
    // The photo prepared behind the second is cached too.
    const preparedToo = providers.local!.fetched.map(id => `local:${id}`)
    const allCached = new Set([...cached, ...preparedToo])
    providers.local!.fetchFails = true
    providers.local!.listFails = true

    const shown: string[] = []
    for (let i = 0; i < 8; i++) shown.push((await service.next('hallway', 'local'))!.id)

    expect(new Set(shown)).toEqual(allCached)
    expect(allCached.size).toBeLessThan(6)
  })

  it('answers null when fetching fails and nothing is cached', async () => {
    const { service, providers } = await listed(await setup({ local: ['a', 'b'] }))
    providers.local!.fetchFails = true

    expect(await service.next('hallway', 'local')).toBeNull()
    expect(service.status().providers[0]!.last_error).toBe('The server did not answer')
  })

  it('still shows each cached photo once a round when fetching fails part-way', async () => {
    const { service, providers } = await listed(await setup({ local: ['a', 'b', 'c'] }))
    const first = (await service.next('hallway', 'local'))!.id
    await service.idle()
    providers.local!.fetchFails = true

    const second = (await service.next('hallway', 'local'))!.id
    const third = await service.next('hallway', 'local')

    // The two cached photos are shown in turn (the one prepared behind the first, then back to the first).
    expect(second).not.toBe(first)
    expect(third!.id).toBe(first)
  })
})

describe('photos that can\'t be drawn', () => {
  it('skips a photo that can\'t be rendered, says so, and doesn\'t try it again', async () => {
    const { service, providers, log } = await listed(await setup({ local: ['bad', 'good1', 'good2'] }))

    const shown: string[] = []
    for (let i = 0; i < 6; i++) shown.push((await service.next('hallway', 'local'))!.id)

    expect(shown).not.toContain('local:bad')
    expect(new Set(shown)).toEqual(new Set(['local:good1', 'local:good2']))
    expect(providers.local!.fetched.filter(id => id === 'bad')).toHaveLength(1) // not again, not even in the background
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('local:bad'))
  })

  it('answers null when every photo is bad, without spinning', async () => {
    const { service } = await listed(await setup({ local: ['bad', 'x/bad'] }))

    expect(await service.next('hallway', 'local')).toBeNull()
  })
})

describe('renditions', () => {
  it('renders a portrait request to a file of its own, apart from the landscape one of the same photo', async () => {
    const { service, db, files } = await listed(await setup({ local: ['a'] }))

    const landscape = await service.next('hallway', 'local', 'landscape')
    const portrait = await service.next('hallway', 'local', 'portrait')

    expect(portrait!.id).toBe(landscape!.id)
    expect(portrait!.url).not.toBe(landscape!.url)
    expect(getRendition(db, 'local:a', 'landscape')!.cacheFile).toBe(landscape!.url.split('/').pop())
    expect(getRendition(db, 'local:a', 'portrait')!.cacheFile).toBe(portrait!.url.split('/').pop())
    expect(files()).toHaveLength(2)
  })

  it('is landscape when no rendition is named', async () => {
    const { service, db } = await listed(await setup({ local: ['a'] }))

    await service.next('hallway', 'local')

    expect(getRendition(db, 'local:a', 'landscape')).toBeDefined()
    expect(getRendition(db, 'local:a', 'portrait')).toBeUndefined()
  })

  it('prepares the photo after this one in the same rendition', async () => {
    const { service, db } = await listed(await setup({ local: ['a', 'b', 'c'] }))

    await service.next('hallway', 'local', 'portrait')
    await service.idle()

    expect(listPool(db, 'local').filter(row => getRendition(db, row.id, 'portrait'))).toHaveLength(2)
    expect(listPool(db, 'local').filter(row => getRendition(db, row.id, 'landscape'))).toHaveLength(0)
  })

  it('keeps one playlist for both shapes of a display', async () => {
    const { service } = await listed(await setup({ local: ['a', 'b', 'c'] }))

    const shown = [
      (await service.next('hallway', 'local', 'landscape'))!.id,
      (await service.next('hallway', 'local', 'portrait'))!.id,
      (await service.next('hallway', 'local', 'landscape'))!.id,
    ]

    expect(new Set(shown).size).toBe(3)
  })

  it('protects the photo a display shows in each rendition from eviction', async () => {
    // Room for two files, and a photo in two shapes on one display is two.
    const { service, db } = await listed(await setup({ local: ['a', 'b', 'c', 'd'] }, { maxBytes: 200, bytes: 100 }))
    const landscape = await service.next('hallway', 'local', 'landscape')
    const portrait = await service.next('hallway', 'local', 'portrait')

    for (let i = 0; i < 3; i++) {
      await service.next('kitchen', 'local', 'landscape')
      await service.idle()
    }

    expect(getRendition(db, landscape!.id, 'landscape')?.cacheFile).toBe(landscape!.url.split('/').pop())
    expect(getRendition(db, portrait!.id, 'portrait')?.cacheFile).toBe(portrait!.url.split('/').pop())
  })

  it('counts a photo as cached when any of its renditions is', async () => {
    const context = await listed(await setup({ local: ['a', 'b'] }))

    await context.service.next('hallway', 'local', 'portrait')
    await context.service.idle()

    expect(context.service.status().providers[0]).toMatchObject({ photos: 2, cached: 2 })
  })
})

describe('the box a photo is drawn in', () => {
  const wide = { width: 1920, height: 1080 }
  /** A service whose listing says each photo's size, which is also what rendering finds. */
  async function sized(sizes: Record<string, [number, number]>, options: Parameters<typeof setup>[1] = {}) {
    const context = await setup({ local: Object.keys(sizes) }, { ...options, sizes })
    for (const [id, [width, height]] of Object.entries(sizes)) context.providers.local!.items.set(id, { width, height })
    return listed(context)
  }

  it('serves a photo close to the box\'s shape as its cover file, and others as the composite', async () => {
    const { service, db } = await sized({ phone: [4032, 3024], tall: [3024, 4032], wide: [1600, 900] })
    const seen = new Map<string, string>()
    for (let i = 0; i < 3; i++) {
      const photo = (await service.next('hallway', 'local', 'landscape', wide))!
      seen.set(photo.id, photo.url.split('/').pop()!)
    }

    expect(getRendition(db, 'local:phone', 'cover')!.cacheFile).toBe(seen.get('local:phone'))
    expect(getRendition(db, 'local:wide', 'cover')!.cacheFile).toBe(seen.get('local:wide'))
    expect(getRendition(db, 'local:tall', 'cover')).toBeUndefined()
    expect(getRendition(db, 'local:tall', 'landscape')!.cacheFile).toBe(seen.get('local:tall'))
    expect(getRendition(db, 'local:phone', 'landscape')).toBeUndefined()
  })

  it('judges by the box, not the stage: a portrait box on a landscape display covers a 3:4 photo', async () => {
    const { service, db } = await sized({ a: [3024, 4032] })

    await service.next('hallway', 'local', 'portrait', { width: 900, height: 1200 })

    expect(getRendition(db, 'local:a', 'cover')).toBeDefined()
    expect(getRendition(db, 'local:a', 'portrait')).toBeUndefined()
  })

  it('is as before without a box', async () => {
    const { service, db } = await sized({ a: [4032, 3024] })

    await service.next('hallway', 'local', 'landscape')

    expect(getRendition(db, 'local:a', 'cover')).toBeUndefined()
    expect(getRendition(db, 'local:a', 'landscape')).toBeDefined()
  })

  it('prepares the next photo in the rendition it will be shown in', async () => {
    const { service, db } = await sized({ a: [4032, 3024], b: [4032, 3024] })

    await service.next('hallway', 'local', 'landscape', wide)
    await service.idle()

    expect(listPool(db, 'local').filter(row => getRendition(db, row.id, 'cover'))).toHaveLength(2)
    expect(listPool(db, 'local').filter(row => getRendition(db, row.id, 'landscape'))).toHaveLength(0)
  })

  it('renders a photo of unknown size as the composite first, then as the cover file if it turns out close', async () => {
    const context = await setup({ local: ['a'] }, { sizes: { a: [4032, 3024] } })
    context.providers.local!.items.set('a', { width: 0, height: 0 })
    await listed(context)
    expect(getAsset(context.db, 'local:a')!.width).toBe(0)

    const photo = (await context.service.next('hallway', 'local', 'landscape', wide))!

    expect(photo).toMatchObject({ width: 4032, height: 3024 })
    expect(getRendition(context.db, 'local:a', 'cover')!.cacheFile).toBe(photo.url.split('/').pop())
    expect(getRendition(context.db, 'local:a', 'landscape')).toBeDefined()
  })

  it('serves the composite for an unknown size that turns out not to be close', async () => {
    const context = await setup({ local: ['a'] }, { sizes: { a: [3024, 4032] } })
    context.providers.local!.items.set('a', { width: 0, height: 0 })
    await listed(context)
    expect(getAsset(context.db, 'local:a')!.width).toBe(0)

    const photo = (await context.service.next('hallway', 'local', 'landscape', wide))!

    expect(getRendition(context.db, 'local:a', 'landscape')!.cacheFile).toBe(photo.url.split('/').pop())
    expect(getRendition(context.db, 'local:a', 'cover')).toBeUndefined()
  })

  it('protects the cover file a display shows from eviction', async () => {
    const { service, db } = await sized({ a: [4032, 3024], b: [4032, 3024], c: [4032, 3024], d: [4032, 3024] }, { maxBytes: 200, bytes: 100 })
    const shown = await service.next('hallway', 'local', 'landscape', wide)

    for (let i = 0; i < 3; i++) {
      await service.next('kitchen', 'local', 'landscape', wide)
      await service.idle()
    }

    expect(getRendition(db, shown!.id, 'cover')?.cacheFile).toBe(shown!.url.split('/').pop())
  })

  it('falls back to a cached composite when the cover file can\'t be made because the provider is down', async () => {
    const { service, providers, db } = await sized({ a: [4032, 3024] })
    await service.next('hallway', 'local', 'landscape') // no box: the composite is cached
    providers.local!.fetchFails = true

    const photo = await service.next('hallway', 'local', 'landscape', wide)

    expect(photo!.id).toBe('local:a')
    expect(getRendition(db, 'local:a', 'landscape')!.cacheFile).toBe(photo!.url.split('/').pop())
    expect(getRendition(db, 'local:a', 'cover')).toBeUndefined()
  })

  it('is null when it is down and neither the cover file nor the composite is cached', async () => {
    const { service, providers } = await sized({ a: [4032, 3024] })
    providers.local!.fetchFails = true

    expect(await service.next('hallway', 'local', 'landscape', wide)).toBeNull()
  })

  it('keeps the composite of a photo of unknown size when the cover step fails', async () => {
    const context = await setup({ local: ['a'] }, { sizes: { a: [4032, 3024] } })
    context.providers.local!.items.set('a', { width: 0, height: 0 })
    await listed(context)
    const fetchOnce = context.providers.local!.provider.fetch
    let calls = 0
    context.providers.local!.provider.fetch = async (id) => {
      if (++calls > 1) throw new Error('down')
      return fetchOnce(id)
    }

    const photo = await context.service.next('hallway', 'local', 'landscape', wide)

    expect(photo!.id).toBe('local:a')
    expect(getRendition(context.db, 'local:a', 'landscape')!.cacheFile).toBe(photo!.url.split('/').pop())
  })

  it('still leaves out photos of the other orientation when the shapes are to match', async () => {
    const { service } = await sized({ wide: [4032, 3024], tall: [3024, 4032] }, { matchOrientation: true })

    const shown = new Set<string>()
    for (let i = 0; i < 4; i++) shown.add((await service.next('hallway', 'local', 'landscape', wide))!.id)

    expect(shown).toEqual(new Set(['local:wide']))
  })
})

describe('matching the orientation', () => {
  /** Two wide photos and two tall ones, all sized by the listing. */
  async function mixed(matchOrientation: boolean) {
    const context = await setup({ local: ['wide1', 'tall1', 'wide2', 'tall2'] }, { matchOrientation, sizes: { tall1: [900, 1600], tall2: [900, 1600] } })
    for (const id of ['tall1', 'tall2']) context.providers.local!.items.set(id, { width: 900, height: 1600 })
    await context.service.refresh()
    return context
  }
  const rounds = async (context: Setup, rendition: 'landscape' | 'portrait', count: number, displayId = 'hallway') => {
    const shown: string[] = []
    for (let i = 0; i < count; i++) shown.push((await context.service.next(displayId, 'local', rendition))!.id)
    return shown
  }

  it('leaves out portrait photos on a landscape display, and never fetches them', async () => {
    const context = await mixed(true)

    const shown = await rounds(context, 'landscape', 6)
    await context.service.idle()

    expect(new Set(shown)).toEqual(new Set(['local:wide1', 'local:wide2']))
    expect(context.providers.local!.fetched).not.toContain('tall1')
    expect(context.providers.local!.fetched).not.toContain('tall2')
  })

  it('leaves out landscape photos on a portrait display', async () => {
    const context = await mixed(true)

    const shown = await rounds(context, 'portrait', 6)
    await context.service.idle()

    expect(new Set(shown)).toEqual(new Set(['local:tall1', 'local:tall2']))
    expect(context.providers.local!.fetched).not.toContain('wide1')
  })

  it('serves the photos it passed over to a display of the other shape', async () => {
    const context = await mixed(true)

    // A landscape request goes first and passes over the tall ones, which keep their place.
    const wide = await rounds(context, 'landscape', 2)
    const tall = await rounds(context, 'portrait', 2)

    expect(new Set(wide)).toEqual(new Set(['local:wide1', 'local:wide2']))
    expect(new Set(tall)).toEqual(new Set(['local:tall1', 'local:tall2']))
  })

  it('keeps a round going for each shape without one starving the other', async () => {
    const context = await mixed(true)

    const shown: string[] = []
    for (let i = 0; i < 2; i++) {
      shown.push((await context.service.next('hallway', 'local', 'landscape'))!.id)
      shown.push((await context.service.next('hallway', 'local', 'portrait'))!.id)
    }

    expect(new Set(shown)).toEqual(new Set(['local:wide1', 'local:wide2', 'local:tall1', 'local:tall2']))
  })

  it('shows photos of every shape on either display when it is off', async () => {
    const context = await mixed(false)

    expect(new Set(await rounds(context, 'portrait', 4))).toEqual(new Set(['local:wide1', 'local:wide2', 'local:tall1', 'local:tall2']))
  })

  it('finds out a photo has the other shape when it renders it, and passes over it from then on', async () => {
    const context = await setup({ local: ['wide', 'tall'] }, { matchOrientation: true, sizes: { tall: [900, 1600] } })
    context.providers.local!.items.set('wide', undefined)
    context.providers.local!.items.set('tall', undefined)
    await context.service.refresh()

    const shown = await rounds(context, 'landscape', 5)

    expect(new Set(shown)).toEqual(new Set(['local:wide']))
    expect(getAsset(context.db, 'local:tall')).toMatchObject({ orientation: 'portrait', width: 900, height: 1600 })
    // And it is there for a portrait display.
    expect(new Set(await rounds(context, 'portrait', 3, 'kitchen'))).toEqual(new Set(['local:tall']))
  })

  it('answers null when no photo has the shape asked for', async () => {
    const context = await setup({ local: ['tall'] }, { matchOrientation: true, sizes: { tall: [900, 1600] } })
    context.providers.local!.items.set('tall', { width: 900, height: 1600 })
    await context.service.refresh()

    expect(await context.service.next('hallway', 'local', 'landscape')).toBeNull()
    expect((await context.service.next('hallway', 'local', 'portrait'))!.id).toBe('local:tall')
  })

  it('only offers the cached photos of the right shape when the provider is down', async () => {
    const context = await mixed(true)
    await rounds(context, 'portrait', 2)
    await context.service.idle()
    context.providers.local!.fetchFails = true
    context.providers.local!.listFails = true

    const shown = await rounds(context, 'portrait', 4)

    expect(new Set(shown)).toEqual(new Set(['local:tall1', 'local:tall2']))
    // Nothing of the other shape is cached, and nothing can be fetched.
    expect(await context.service.next('hallway', 'local', 'landscape')).toBeNull()
  })
})

describe('when the pool changes', () => {
  it('shows a new photo before the round ends, and not a removed one', async () => {
    const { service, providers } = await listed(await setup({ local: ['a', 'b', 'c', 'd', 'e', 'f'] }))
    const first = (await service.next('hallway', 'local'))!.id
    await service.idle()

    providers.local!.items.set('new', { width: 1600, height: 900 })
    const gone = [...providers.local!.items.keys()].find(id => `local:${id}` !== first && id !== 'new')!
    providers.local!.items.delete(gone)
    await service.refresh()

    const rest: string[] = []
    for (let i = 0; i < 5; i++) rest.push((await service.next('hallway', 'local'))!.id)

    expect(rest).toContain('local:new')
    expect(rest).not.toContain(`local:${gone}`)
    expect(rest).not.toContain(first)
  })
})

describe('refreshing', () => {
  it('lists every provider at start and every ten minutes after', async () => {
    vi.useFakeTimers()
    const { service, providers } = await setup({ local: ['a'], immich: ['x'] })

    service.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(providers.local!.listCalls).toBe(1)
    expect(providers.immich!.listCalls).toBe(1)

    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS - 1)
    expect(providers.local!.listCalls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(providers.local!.listCalls).toBe(2)
    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS)
    expect(providers.local!.listCalls).toBe(3)
    service.stop()
  })

  it('uses the interval it is given', async () => {
    vi.useFakeTimers()
    const { service, providers } = await setup({ local: ['a'] }, { refreshIntervalMs: 1000 })

    service.start()
    await vi.advanceTimersByTimeAsync(3500)

    expect(providers.local!.listCalls).toBe(4)
    service.stop()
  })

  describe('a provider with an interval of its own', () => {
    const HOUR = 60 * 60 * 1000
    const slow = (fake: FakeProvider) => { (fake.provider as { refreshIntervalMs?: number }).refreshIntervalMs = HOUR }

    it('is listed at start, then skipped by the ticks until its interval has passed', async () => {
      vi.useFakeTimers()
      const { service, providers } = await setup({ local: ['a'], unsplash: ['x'] })
      slow(providers.unsplash!)

      service.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(providers.unsplash!.listCalls).toBe(1)

      // Five ticks at 10 minutes: the other provider keeps going, this one waits.
      await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS * 5)
      expect(providers.local!.listCalls).toBe(6)
      expect(providers.unsplash!.listCalls).toBe(1)

      // The sixth tick is exactly an hour on: due.
      await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS)
      expect(providers.unsplash!.listCalls).toBe(2)
      service.stop()
    })

    it('is tried again at the next tick after a failure, not after its whole interval', async () => {
      vi.useFakeTimers()
      const { service, providers } = await setup({ unsplash: ['x'] })
      slow(providers.unsplash!)
      providers.unsplash!.listFails = true

      service.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(providers.unsplash!.listCalls).toBe(1)
      await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS)
      expect(providers.unsplash!.listCalls).toBe(2)

      providers.unsplash!.listFails = false
      await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS)
      expect(providers.unsplash!.listCalls).toBe(3)
      await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS)
      expect(providers.unsplash!.listCalls).toBe(3)
      service.stop()
    })

    it('is listed again by a forced refresh, and by nothing else in between', async () => {
      vi.useFakeTimers()
      const { service, providers } = await setup({ unsplash: ['x'] })
      slow(providers.unsplash!)

      await service.refresh()
      await service.refresh()
      expect(providers.unsplash!.listCalls).toBe(1)

      await service.refresh({ force: true })
      expect(providers.unsplash!.listCalls).toBe(2)
    })
  })

  it('shares one listing between callers that ask at once', async () => {
    const { service, providers } = await setup({ local: ['a'] })

    await Promise.all([service.refresh(), service.refresh(), service.refresh()])

    expect(providers.local!.listCalls).toBe(1)
  })

  it('stops listing, and answers nothing, once stopped', async () => {
    vi.useFakeTimers()
    const { service, providers } = await setup({ local: ['a'] })
    service.start()
    await vi.advanceTimersByTimeAsync(0)

    service.stop()
    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS * 3)

    expect(providers.local!.listCalls).toBe(1)
    await service.refresh()
    expect(providers.local!.listCalls).toBe(1)
    expect(await service.next('hallway', 'local')).toBeNull()
  })

  it('ignores a listing that finishes after it was stopped', async () => {
    const { service, providers, db } = await setup({ local: ['a'] })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const list = providers.local!.provider.list.bind(providers.local!.provider)
    providers.local!.provider.list = async () => { await gate; return list() }

    service.start()
    service.stop()
    release()
    await service.refresh()
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(listPool(db, 'local')).toEqual([])
  })

  it('reports each provider\'s state', async () => {
    const context = await setup({ local: ['a', 'b'] }, { now: () => new Date('2026-10-28T12:00:00Z') })
    expect(context.service.status()).toEqual({
      providers: [{ id: 'local', source: 'local', name: 'Local folder', photos: 0, kinds: { photo: 0, animation: 0, video: 0 }, cached: 0, last_success_at: null, last_error: null }],
      cache_bytes: 0,
      cache_by_kind: { photo: 0, animation: 0, video: 0 },
      transcoding: { available: false, waiting: 0, current: null },
      unplayable: [],
      unplayable_count: 0,
    })

    await context.service.refresh()
    await context.service.next('hallway', 'local')
    await context.service.idle()

    expect(context.service.status()).toEqual({
      providers: [{ id: 'local', source: 'local', name: 'Local folder', photos: 2, kinds: { photo: 2, animation: 0, video: 0 }, cached: 2, last_success_at: '2026-10-28T12:00:00.000Z', last_error: null }],
      cache_bytes: 200,
      cache_by_kind: { photo: 200, animation: 0, video: 0 },
      transcoding: { available: false, waiting: 0, current: null },
      unplayable: [],
      unplayable_count: 0,
    })
  })
})

// Videos and animations (PR 4.6) with a fake transcoder: the clip is the text `clip of <id>`.
describe('items that move', () => {
  const VIDEO = { width: 1920, height: 1080, kind: 'video' as const, durationMs: 5000 }

  async function withClips(ids: string[], extra: Partial<PhotoServiceOptions> & { videos?: string[], animations?: string[] } = {}) {
    const fake = fakeTranscoder()
    const { videos = [], animations = [], ...options } = extra
    const context = await setup({ local: ids }, { transcoder: () => fake.transcoder, sizes: { v: [1920, 1080] }, ...options })
    for (const id of videos) context.providers.local!.items.set(id, VIDEO)
    for (const id of animations) context.providers.local!.items.set(id, { width: 800, height: 600, kind: 'animation' })
    await context.service.refresh()
    return { ...context, fake }
  }

  it('passes over a clip that is not ready, asks for it, and shows it once it is', async () => {
    const { service, fake, db, dir } = await withClips(['v'], { videos: ['v'] })

    // A display never waits for a transcode.
    expect(await service.next('hallway', 'local')).toBeNull()
    await service.idle()
    expect(fake.transcoded).toEqual(['v'])

    const info = (await service.next('hallway', 'local'))!
    expect(photoInfoSchema.parse(info)).toEqual(info)
    expect(info).toMatchObject({ id: 'local:v', kind: 'video', duration_ms: 5000, loop: false, width: 1920, height: 1080, provider: 'local' })
    expect(info.video_url).toMatch(/^\/photos\/[0-9a-f]{64}\.mp4$/)
    expect(info.url).toMatch(/^\/photos\/[0-9a-f]{64}\.webp$/)
    expect(existsSync(join(dir, info.video_url!.slice('/photos/'.length)))).toBe(true)
    // The source's size is kept for the poster, not the clip's.
    expect(getAsset(db, 'local:v')).toMatchObject({ width: 1920, height: 1080 })
    expect(getAsset(db, 'local:v')!.unplayable).toBeNull()
  })

  it('keeps a clip that is not ready in its place in the playlist', async () => {
    const { service, fake } = await withClips(['a', 'v'], { videos: ['v'] })

    // Only the photo can be shown at first; the clip is asked for.
    expect((await service.next('hallway', 'local'))!.id).toBe('local:a')
    await service.idle()
    expect(fake.transcoded).toEqual(['v'])
    // It was not used up by being passed over.
    expect((await service.next('hallway', 'local'))!).toMatchObject({ id: 'local:v', kind: 'video' })
  })

  it('cuts the poster from the cached clip, not from the original', async () => {
    const { service, fake, providers, files } = await withClips(['v'], { videos: ['v'] })
    await service.next('hallway', 'local')
    await service.idle()

    const info = (await service.next('hallway', 'local'))!

    expect(fake.posters).toHaveLength(1)
    expect(fake.posters[0]).toMatch(/[0-9a-f]{64}\.mp4$/)
    expect(providers.local!.fetched).toEqual([])
    expect(providers.local!.fetchedFiles).toEqual(['v'])
    expect(files()).toContain(info.url.slice('/photos/'.length))
  })

  it('answers an animation as a looping clip, and as its first frame when there is no ffmpeg', async () => {
    const withTools = await withClips(['g'], { animations: ['g'] })
    // The first frame is shown while the clip is made.
    const still = (await withTools.service.next('hallway', 'local'))
    expect(still).toBeNull()
    await withTools.service.idle()
    expect(await withTools.service.next('hallway', 'local')).toMatchObject({ kind: 'animation', loop: true, duration_ms: null, video_url: expect.stringMatching(/\.mp4$/) })

    const without = await setup({ local: ['g'] }, {})
    without.providers.local!.items.set('g', { width: 800, height: 600, kind: 'animation' })
    await without.service.refresh()
    const info = (await without.service.next('hallway', 'local'))!
    expect(info).toMatchObject({ id: 'local:g', kind: 'photo', video_url: null, duration_ms: null, loop: false })
    expect(info.url).toMatch(/\.webp$/)
  })

  it('leaves videos out of the pool when there is no transcoder', async () => {
    const { service, providers } = await setup({ local: ['a', 'v'] })
    providers.local!.items.set('v', VIDEO)
    await service.refresh()

    for (let i = 0; i < 4; i++) expect((await service.next('hallway', 'local'))!.id).toBe('local:a')
    expect(providers.local!.fetched).toEqual(['a'])
  })

  it('plays a long video trimmed, or leaves it out with long: skip', async () => {
    const long = { ...VIDEO, durationMs: 120_000 }
    const trim = await withClips(['v'], { video: { max_seconds: 60, long: 'trim', loop_short: false, max_height: 720 } })
    trim.providers.local!.items.set('v', long)
    await trim.service.refresh()
    await trim.service.next('hallway', 'local')
    await trim.service.idle()
    expect(trim.fake.options[0]).toMatchObject({ maxSeconds: 60, maxHeight: 720 })
    expect(await trim.service.next('hallway', 'local')).toMatchObject({ kind: 'video', duration_ms: 60_000 })

    const skip = await withClips(['v', 'w'], { video: { max_seconds: 60, long: 'skip', loop_short: false, max_height: 1080 } })
    skip.providers.local!.items.set('v', long)
    skip.providers.local!.items.set('w', { ...VIDEO, durationMs: 30_000 })
    await skip.service.refresh()
    await skip.service.next('hallway', 'local')
    await skip.service.idle()
    expect(skip.fake.transcoded).toEqual(['w'])
    expect(await skip.service.next('hallway', 'local')).toMatchObject({ id: 'local:w', duration_ms: 30_000 })
  })

  it('uses the length of the clip when the source did not say', async () => {
    const { service, providers, fake } = await withClips(['v'])
    providers.local!.items.set('v', { width: 1920, height: 1080, kind: 'video' })
    fake.lengths.set('v', 2500)
    await service.refresh()
    await service.next('hallway', 'local')
    await service.idle()

    expect(await service.next('hallway', 'local')).toMatchObject({ kind: 'video', duration_ms: 2500 })
  })

  it('loops a short video only with loop_short', async () => {
    const asked = async (loop_short: boolean, interval: number) => {
      const { service } = await withClips(['v'], { videos: ['v'], video: { max_seconds: 60, long: 'trim', loop_short, max_height: 1080 }, intervalSeconds: () => interval })
      await service.next('hallway', 'local')
      await service.idle()
      return (await service.next('hallway', 'local'))!.loop
    }

    expect(await asked(true, 15)).toBe(true)
    expect(await asked(true, 5)).toBe(false)
    expect(await asked(false, 15)).toBe(false)
  })

  it('marks a clip that can\'t be read as unplayable, once, and leaves it out', async () => {
    const { service, fake, db, log, dir } = await withClips(['v', 'a'], { videos: ['v'] })
    fake.failing.set('v', new MediaError('could not be read as a video'))

    await service.next('hallway', 'local')
    await service.idle()
    for (let i = 0; i < 4; i++) expect((await service.next('hallway', 'local'))!.id).toBe('local:a')
    await service.idle()

    expect(getAsset(db, 'local:v')!.unplayable).toBe('could not be read as a video')
    expect(fake.transcoded).toEqual(['v'])
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(String(log.warn.mock.calls[0]![0])).not.toContain(dir)
  })

  it('counts the pool and the cache by kind, a clip and its poster both under its kind', async () => {
    const { service } = await withClips(['v', 'a', 'p'], { videos: ['v'], animations: ['a'] })
    await service.next('hallway', 'local')
    await service.next('hallway', 'local')
    await service.next('hallway', 'local')
    await service.idle()

    const status = service.status()
    expect(status.providers[0]!.kinds).toEqual({ photo: 1, animation: 1, video: 1 })
    expect(status.transcoding).toEqual({ available: true, waiting: 0, current: null })
    // Each kind has at least one file (the clip and the poster of a moving one, the still of a photo), and together they are the whole cache.
    expect(status.cache_by_kind.photo).toBeGreaterThan(0)
    expect(status.cache_by_kind.video).toBeGreaterThan(0)
    expect(status.cache_by_kind.animation).toBeGreaterThan(0)
    expect(status.cache_by_kind.photo + status.cache_by_kind.animation + status.cache_by_kind.video).toBe(status.cache_bytes)
  })

  it('names the clip being made and how many wait behind it', async () => {
    const { service, fake } = await withClips(['v', 'w', 'x'], { videos: ['v', 'w', 'x'] })
    let release!: () => void
    fake.gate = new Promise<void>((resolve) => { release = resolve })
    await service.next('hallway', 'local')
    await service.next('hallway', 'local')
    await service.next('hallway', 'local')
    await new Promise(resolve => setTimeout(resolve, 20))

    const { transcoding } = service.status()
    expect(transcoding.current).toMatchObject({ kind: 'video', feed: 'local', feed_name: 'Local folder' })
    expect(transcoding.current!.id).toMatch(/^local:[vwx]$/)
    expect(transcoding.current!.name).toBe(transcoding.current!.id.slice('local:'.length))
    expect(transcoding.waiting).toBeLessThanOrEqual(2)
    release()
    await service.idle()
    expect(service.status().transcoding).toMatchObject({ waiting: 0, current: null })
  })

  it('lists the clips that can\'t be played, by feed then name, with a short reason and no path', async () => {
    const { service, fake, db, dir } = await withClips(['b.mp4', 'a.mp4'], { videos: ['b.mp4', 'a.mp4'] })
    fake.failing.set('a.mp4', new MediaError('could not be read as a video'))
    fake.failing.set('b.mp4', new MediaError('took too long', 'timeout'))
    for (let i = 0; i < 3; i++) {
      await service.next('hallway', 'local')
      await service.idle()
    }

    const status = service.status()
    expect(status.unplayable_count).toBe(2)
    expect(status.unplayable.map(({ id, name, kind, feed, feed_name, reason }) => ({ id, name, kind, feed, feed_name, reason }))).toEqual([
      { id: 'local:a.mp4', name: 'a.mp4', kind: 'video', feed: 'local', feed_name: 'Local folder', reason: 'could not be read as a video' },
      { id: 'local:b.mp4', name: 'b.mp4', kind: 'video', feed: 'local', feed_name: 'Local folder', reason: 'took too long' },
    ])
    expect(JSON.stringify(status)).not.toContain(dir)
    expect(db).toBeDefined()
  })

  it('says a video\'s kind and length in the history', async () => {
    const { service } = await withClips(['v', 'p'], { videos: ['v'] })
    for (let i = 0; i < 2; i++) {
      await service.next('hallway', 'local')
      await service.idle()
    }

    const entries = service.history('hallway', 10)
    expect(entries.map(entry => [entry.photo_id, entry.kind])).toEqual(expect.arrayContaining([['local:v', 'video'], ['local:p', 'photo']]))
    expect(entries.find(entry => entry.photo_id === 'local:p')!.duration_ms).toBeNull()
  })

  it('tries a clip again later when the provider failed, and does not mark it', async () => {
    let clock = new Date('2026-10-28T12:00:00Z')
    const { service, fake, db, providers, log } = await withClips(['v'], { videos: ['v'], now: () => clock })
    providers.local!.fetchFails = true

    await service.next('hallway', 'local')
    await service.idle()
    await service.next('hallway', 'local')
    await service.idle()
    // Not asked for again at once.
    expect(providers.local!.fetchedFiles).toEqual([])
    providers.local!.fetchFails = false
    clock = new Date('2026-10-28T12:02:00Z')
    await service.next('hallway', 'local')
    await service.idle()

    expect(getAsset(db, 'local:v')!.unplayable).toBeNull()
    expect(fake.transcoded).toEqual(['v'])
    expect(await service.next('hallway', 'local')).toMatchObject({ kind: 'video' })
    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  it('does not sweep what a running transcode is working on', async () => {
    const { service, fake, dir } = await withClips(['v'], { videos: ['v'] })
    let release!: () => void
    fake.gate = new Promise<void>((resolve) => { release = resolve })
    await service.next('hallway', 'local')
    await vi.waitFor(() => expect(fake.transcoded).toEqual(['v']))
    const temp = join(dir, '.0123456789ab.tmp')
    writeFileSync(temp, 'half a clip')

    await service.refresh({ force: true })
    expect(existsSync(temp)).toBe(true)
    expect(existsSync(join(dir, '.work'))).toBe(true)

    release()
    await service.idle()
    await service.refresh({ force: true })
    expect(existsSync(temp)).toBe(false)
    expect(existsSync(join(dir, '.work'))).toBe(false)
    // The clip itself is kept.
    expect(await service.next('hallway', 'local')).toMatchObject({ kind: 'video' })
  })

  it('never evicts the clip of the item on show', async () => {
    let clock = new Date('2026-10-28T12:00:00Z')
    // The clip is portrait, so only the portrait display is shown it; the others fill the cache with photos.
    const { service, db, dir, providers, fake } = await withClips(['v', 'a', 'b', 'c'], { maxBytes: 250, matchOrientation: true, sizes: { v: [1080, 1920] }, now: () => clock })
    providers.local!.items.set('v', { width: 1080, height: 1920, kind: 'video', durationMs: 5000 })
    fake.sizes.set('v', [1080, 1920])
    await service.refresh()
    expect(await service.next('hallway', 'local', 'portrait')).toBeNull()
    await service.idle()
    const info = (await service.next('hallway', 'local', 'portrait'))!
    expect(info.kind).toBe('video')
    const clip = getRendition(db, 'local:v', 'video')!.cacheFile

    // Later, so the clip is the one shown longest ago.
    clock = new Date('2026-10-28T13:00:00Z')
    for (const display of ['kitchen', 'attic', 'cellar']) {
      for (let i = 0; i < 3; i++) await service.next(display, 'local')
    }
    await service.idle()

    expect(existsSync(join(dir, clip))).toBe(true)
    expect(existsSync(join(dir, info.url.slice('/photos/'.length)))).toBe(true)
    expect(getRendition(db, 'local:v', 'video')).toBeDefined()
  })

  it('notes the kind and the length in the history', async () => {
    const { service, db } = await withClips(['v'], { videos: ['v'] })
    await service.next('hallway', 'local')
    await service.idle()
    await service.next('hallway', 'local')

    const rows = db.select().from(photoHistory).all()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ assetId: 'local:v', kind: 'video', durationMs: 5000 })
  })
})
