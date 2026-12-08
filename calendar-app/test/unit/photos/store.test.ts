import { describe, expect, it } from 'vitest'
import { cachedRenditions, clearCached, getAsset, getRendition, listPool, listUnplayable, loadPlaylist, markShown, markUnplayable, recordCached, savePlaylist, syncListing } from '../../../server/photos/store'
import { migratedMemoryDb } from '../db/helpers'

const NOW = new Date('2026-10-28T12:00:00Z')
const LATER = new Date('2026-10-28T13:00:00Z')

const record = (cacheFile: string, bytes = 5) => ({ cacheFile, cacheBytes: bytes, width: 1600, height: 900, orientation: 'landscape' as const })

describe('syncListing', () => {
  it('adds the photos of a listing, with their shape when the provider knows it', () => {
    const { db } = migratedMemoryDb()

    const result = syncListing(db, 'local', [
      { providerAssetId: 'a.jpg', width: 1600, height: 900, takenAt: new Date('2024-01-02T03:04:05Z') },
      { providerAssetId: 'b.jpg', width: 900, height: 1600 },
      { providerAssetId: 'c.jpg' },
    ], NOW)

    expect(result).toEqual({ added: 3, removed: 0, files: [] })
    expect(getAsset(db, 'local:a.jpg')).toMatchObject({ provider: 'local', providerAssetId: 'a.jpg', width: 1600, height: 900, orientation: 'landscape', takenAt: new Date('2024-01-02T03:04:05Z'), lastShownAt: null })
    expect(getRendition(db, 'local:a.jpg', 'landscape')).toBeUndefined()
    expect(getAsset(db, 'local:b.jpg')).toMatchObject({ orientation: 'portrait' })
    // Not known until it is rendered.
    expect(getAsset(db, 'local:c.jpg')).toMatchObject({ width: 0, height: 0, orientation: 'landscape', takenAt: null })
  })

  it('updates a changed photo, and leaves what a listing does not say', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [{ providerAssetId: 'a.jpg', width: 1600, height: 900 }], NOW)

    syncListing(db, 'local', [{ providerAssetId: 'a.jpg', width: 900, height: 1600, takenAt: new Date('2020-01-01T00:00:00Z') }], NOW)
    expect(getAsset(db, 'local:a.jpg')).toMatchObject({ width: 900, height: 1600, orientation: 'portrait', takenAt: new Date('2020-01-01T00:00:00Z') })

    syncListing(db, 'local', [{ providerAssetId: 'a.jpg' }], NOW)
    expect(getAsset(db, 'local:a.jpg')).toMatchObject({ width: 900, height: 1600, takenAt: new Date('2020-01-01T00:00:00Z') })
  })

  it('stores a credit, changes it, and leaves it when a listing says nothing of it', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'mountains', [{ providerAssetId: 'a', credit: 'Photo by Jane on Unsplash' }, { providerAssetId: 'b' }], NOW)
    expect(getAsset(db, 'mountains:a')).toMatchObject({ provider: 'mountains', credit: 'Photo by Jane on Unsplash' })
    expect(getAsset(db, 'mountains:b')!.credit).toBeNull()

    syncListing(db, 'mountains', [{ providerAssetId: 'a' }, { providerAssetId: 'b', credit: 'Photo by Joe on Unsplash' }], NOW)
    expect(getAsset(db, 'mountains:a')!.credit).toBe('Photo by Jane on Unsplash')
    expect(getAsset(db, 'mountains:b')!.credit).toBe('Photo by Joe on Unsplash')

    syncListing(db, 'mountains', [{ providerAssetId: 'a', credit: null }, { providerAssetId: 'b' }], NOW)
    expect(getAsset(db, 'mountains:a')!.credit).toBeNull()
  })

  it('stores the details, changes them, and leaves them when a listing says nothing of them', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'immich', [{ providerAssetId: 'a', details: { location: 'Keswick', people: ['Ada'] } }, { providerAssetId: 'b' }], NOW)
    expect(getAsset(db, 'immich:a')!.details).toEqual({ location: 'Keswick', people: ['Ada'] })
    expect(getAsset(db, 'immich:b')!.details).toBeNull()

    syncListing(db, 'immich', [{ providerAssetId: 'a' }, { providerAssetId: 'b', details: { file_name: 'b.jpg' } }], NOW)
    expect(getAsset(db, 'immich:a')!.details).toEqual({ location: 'Keswick', people: ['Ada'] })
    expect(getAsset(db, 'immich:b')!.details).toEqual({ file_name: 'b.jpg' })

    syncListing(db, 'immich', [{ providerAssetId: 'a', details: { location: 'Keswick', people: ['Ada'] } }, { providerAssetId: 'b', details: null }], NOW)
    expect(getAsset(db, 'immich:a')!.details).toEqual({ location: 'Keswick', people: ['Ada'] })
    expect(getAsset(db, 'immich:b')!.details).toBeNull()
  })

  it('removes photos that are no longer listed, and returns the cache files of all their renditions', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [{ providerAssetId: 'a.jpg' }, { providerAssetId: 'b.jpg' }], NOW)
    recordCached(db, 'local:a.jpg', 'landscape', record('keep'), NOW)
    recordCached(db, 'local:b.jpg', 'landscape', record('f1'), NOW)
    recordCached(db, 'local:b.jpg', 'portrait', record('f2'), NOW)

    const result = syncListing(db, 'local', [{ providerAssetId: 'a.jpg' }], NOW)

    expect(result.added).toBe(0)
    expect(result.removed).toBe(1)
    expect(result.files.sort()).toEqual(['f1', 'f2'])
    expect(listPool(db, 'local').map(row => row.id)).toEqual(['local:a.jpg'])
    expect(cachedRenditions(db).map(row => row.cacheFile)).toEqual(['keep'])
  })

  it('only touches its own provider', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'immich', [{ providerAssetId: 'x' }], NOW)

    syncListing(db, 'local', [{ providerAssetId: 'a.jpg' }], NOW)
    syncListing(db, 'local', [], NOW)

    expect(listPool(db, 'immich').map(row => row.id)).toEqual(['immich:x'])
  })

  it('copes with a listing that names a photo twice and with a big one', () => {
    const { db } = migratedMemoryDb()
    const many = Array.from({ length: 1200 }, (_, i) => ({ providerAssetId: `p${i}.jpg` }))

    const result = syncListing(db, 'local', [...many, { providerAssetId: 'p0.jpg' }], NOW)

    expect(result.added).toBe(1200)
    expect(listPool(db, 'local')).toHaveLength(1200)
  })
})

describe('media kinds', () => {
  it('stores a photo as a photo, and a video with its length and version', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [
      { providerAssetId: 'a.jpg' },
      { providerAssetId: 'b.mp4', kind: 'video', durationMs: 12_000, version: '100:5', width: 1920, height: 1080 },
      { providerAssetId: 'c.gif', kind: 'animation', version: '9:1' },
    ], NOW)

    expect(getAsset(db, 'local:a.jpg')).toMatchObject({ kind: 'photo', durationMs: null, version: null, unplayable: null })
    expect(getAsset(db, 'local:b.mp4')).toMatchObject({ kind: 'video', durationMs: 12_000, version: '100:5', unplayable: null })
    expect(getAsset(db, 'local:c.gif')).toMatchObject({ kind: 'animation', durationMs: null, version: '9:1' })
  })

  it('updates the kind, length and version a listing gives, and keeps a length it does not', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [{ providerAssetId: 'b.mp4', kind: 'video', durationMs: 12_000, version: '1' }], NOW)
    // Nothing said: nothing changes, and a missing kind is not a change of the length.
    syncListing(db, 'local', [{ providerAssetId: 'b.mp4', kind: 'video' }], NOW)
    expect(getAsset(db, 'local:b.mp4')).toMatchObject({ kind: 'video', durationMs: 12_000, version: '1' })
    syncListing(db, 'local', [{ providerAssetId: 'b.mp4', kind: 'video', durationMs: 15_000, version: '1' }], NOW)
    expect(getAsset(db, 'local:b.mp4')).toMatchObject({ durationMs: 15_000 })
  })

  it('treats a new version as a new original: clears unplayable and drops the renditions, returning their files', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [{ providerAssetId: 'b.mp4', kind: 'video', version: '1' }, { providerAssetId: 'other.mp4', kind: 'video', version: '1' }], NOW)
    recordCached(db, 'local:b.mp4', 'landscape', record('a.webp'), NOW)
    recordCached(db, 'local:b.mp4', 'video', record('b.mp4'), NOW)
    recordCached(db, 'local:other.mp4', 'video', record('c.mp4'), NOW)
    markUnplayable(db, 'local:b.mp4', 'cannot decode')
    markUnplayable(db, 'local:other.mp4', 'cannot decode')
    expect(listUnplayable(db).map(row => row.id).sort()).toEqual(['local:b.mp4', 'local:other.mp4'])

    // The same version changes nothing.
    expect(syncListing(db, 'local', [{ providerAssetId: 'b.mp4', kind: 'video', version: '1' }, { providerAssetId: 'other.mp4', kind: 'video', version: '1' }], NOW).files).toEqual([])
    expect(getAsset(db, 'local:b.mp4')?.unplayable).toBe('cannot decode')

    const result = syncListing(db, 'local', [{ providerAssetId: 'b.mp4', kind: 'video', version: '2' }, { providerAssetId: 'other.mp4', kind: 'video', version: '1' }], LATER)
    expect(result).toEqual({ added: 0, removed: 0, files: ['a.webp', 'b.mp4'] })
    expect(getAsset(db, 'local:b.mp4')).toMatchObject({ version: '2', unplayable: null })
    expect(cachedRenditions(db).map(row => row.cacheFile)).toEqual(['c.mp4'])
    expect(listUnplayable(db).map(row => row.id)).toEqual(['local:other.mp4'])
  })

  it('does not treat the first version a listing gives as a change', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [{ providerAssetId: 'a.jpg' }], NOW)
    recordCached(db, 'local:a.jpg', 'landscape', record('a.webp'), NOW)
    expect(syncListing(db, 'local', [{ providerAssetId: 'a.jpg', version: '1' }], NOW).files).toEqual([])
    expect(getAsset(db, 'local:a.jpg')?.version).toBe('1')
    expect(getRendition(db, 'local:a.jpg', 'landscape')).toBeDefined()
  })

  it('treats a change of kind as a new original too', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [{ providerAssetId: 'a.gif', kind: 'animation' }], NOW)
    recordCached(db, 'local:a.gif', 'video', record('a.mp4'), NOW)
    markUnplayable(db, 'local:a.gif', 'no')
    // Listed as a photo now (animations turned off): the clip made of it goes.
    const result = syncListing(db, 'local', [{ providerAssetId: 'a.gif' }], NOW)
    expect(result.files).toEqual(['a.mp4'])
    expect(getAsset(db, 'local:a.gif')).toMatchObject({ kind: 'photo', unplayable: null })
  })
})

describe('renditions', () => {
  it('are kept per photo and shape, and noting one records what the original turned out to be', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [{ providerAssetId: 'a.jpg' }], NOW)

    recordCached(db, 'local:a.jpg', 'landscape', record('l1'), NOW)
    recordCached(db, 'local:a.jpg', 'portrait', { ...record('p1', 9), width: 900, height: 1600, orientation: 'portrait' }, NOW)

    expect(getRendition(db, 'local:a.jpg', 'landscape')).toMatchObject({ cacheFile: 'l1', cacheBytes: 5, fetchedAt: NOW, lastShownAt: null })
    expect(getRendition(db, 'local:a.jpg', 'portrait')).toMatchObject({ cacheFile: 'p1', cacheBytes: 9 })
    expect(getAsset(db, 'local:a.jpg')).toMatchObject({ width: 900, height: 1600, orientation: 'portrait' })
    expect(cachedRenditions(db)).toHaveLength(2)
  })

  it('are replaced when stored again, keeping when they were last shown', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [{ providerAssetId: 'a.jpg' }], NOW)
    recordCached(db, 'local:a.jpg', 'landscape', record('l1'), NOW)
    markShown(db, 'local:a.jpg', 'landscape', NOW)

    recordCached(db, 'local:a.jpg', 'landscape', record('l2', 7), LATER)

    expect(getRendition(db, 'local:a.jpg', 'landscape')).toMatchObject({ cacheFile: 'l2', cacheBytes: 7, fetchedAt: LATER, lastShownAt: NOW })
    expect(cachedRenditions(db)).toHaveLength(1)
  })

  it('are cleared one at a time', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [{ providerAssetId: 'a.jpg' }], NOW)
    recordCached(db, 'local:a.jpg', 'landscape', record('l1'), NOW)
    recordCached(db, 'local:a.jpg', 'portrait', record('p1'), NOW)

    clearCached(db, 'local:a.jpg', 'portrait')

    expect(getRendition(db, 'local:a.jpg', 'portrait')).toBeUndefined()
    expect(getRendition(db, 'local:a.jpg', 'landscape')).toMatchObject({ cacheFile: 'l1' })
    expect(getAsset(db, 'local:a.jpg')).toBeDefined()
  })

  it('mark the photo and the shape shown, and no other shape', () => {
    const { db } = migratedMemoryDb()
    syncListing(db, 'local', [{ providerAssetId: 'a.jpg' }], NOW)
    recordCached(db, 'local:a.jpg', 'landscape', record('l1'), NOW)
    recordCached(db, 'local:a.jpg', 'portrait', record('p1'), NOW)

    markShown(db, 'local:a.jpg', 'portrait', LATER)

    expect(getAsset(db, 'local:a.jpg')).toMatchObject({ lastShownAt: LATER })
    expect(getRendition(db, 'local:a.jpg', 'portrait')).toMatchObject({ lastShownAt: LATER })
    expect(getRendition(db, 'local:a.jpg', 'landscape')).toMatchObject({ lastShownAt: null })
  })
})

describe('playlists', () => {
  it('start empty', () => {
    const { db } = migratedMemoryDb()

    expect(loadPlaylist(db, 'hallway', 'local')).toEqual({ order: [], position: 0 })
  })

  it('are stored per display and per provider, and replaced on a second save', () => {
    const { db } = migratedMemoryDb()

    savePlaylist(db, 'hallway', 'local', { order: ['local:a', 'local:b'], position: 1 }, NOW)
    savePlaylist(db, 'kitchen', 'local', { order: ['local:c'], position: 0 }, NOW)
    savePlaylist(db, 'hallway', 'immich', { order: ['immich:x'], position: 1 }, NOW)
    savePlaylist(db, 'hallway', 'local', { order: ['local:b', 'local:a'], position: 2 }, NOW)

    expect(loadPlaylist(db, 'hallway', 'local')).toEqual({ order: ['local:b', 'local:a'], position: 2 })
    expect(loadPlaylist(db, 'kitchen', 'local')).toEqual({ order: ['local:c'], position: 0 })
    expect(loadPlaylist(db, 'hallway', 'immich')).toEqual({ order: ['immich:x'], position: 1 })
  })

  it('survive a damaged row', () => {
    const { db } = migratedMemoryDb()
    db.$client.prepare(`insert into photo_playlists (display_id, provider, "order", position, updated_at) values ('hallway', 'local', '{"not":"a list"}', 9, 0)`).run()
    expect(loadPlaylist(db, 'hallway', 'local')).toEqual({ order: [], position: 0 })

    db.$client.prepare(`update photo_playlists set "order" = '["a", 7, "b"]', position = 9`).run()
    expect(loadPlaylist(db, 'hallway', 'local')).toEqual({ order: ['a', 'b'], position: 2 })
  })
})
