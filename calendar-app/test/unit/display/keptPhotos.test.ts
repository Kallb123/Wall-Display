import { describe, expect, it } from 'vitest'
import { KEPT_PHOTO_DEFAULT_SECONDS, MAX_KEPT_PHOTOS, keepPhoto, keptPhotosAfter, loadKeptPhotos } from '../../../app/utils/keptPhotos'
import type { KeptPhoto } from '../../../app/utils/keptPhotos'
import type { PhotoInfo } from '../../../shared/photos'

class FakeStorage {
  items = new Map<string, string>()
  getItem(key: string) {
    return this.items.get(key) ?? null
  }

  setItem(key: string, value: string) {
    this.items.set(key, value)
  }
}

const asStorage = (storage: object) => storage as Storage
const broken = asStorage({
  getItem() {
    throw new Error('blocked')
  },
  setItem() {
    throw new Error('full')
  },
})

const photo = (name: string, changes: Partial<PhotoInfo> = {}): PhotoInfo => ({
  id: `local:${name}.jpg`, url: `/photos/${name}.webp`, width: 1280, height: 720, orientation: 'landscape', taken_at: null, provider: 'local', ...changes,
})
const kept = (name: string, orientation: 'landscape' | 'portrait' = 'landscape'): KeptPhoto => ({ orientation, photo: photo(name, { orientation }) })
const urls = (photos: PhotoInfo[]) => photos.map(p => p.url)
const KEY = 'wallcal:photos:hall'

describe('loadKeptPhotos', () => {
  it('is empty with nothing kept, no storage or a storage that throws', () => {
    const empty = { photos: [], interval_seconds: null }
    expect(loadKeptPhotos(asStorage(new FakeStorage()), 'hall')).toEqual(empty)
    expect(loadKeptPhotos(null, 'hall')).toEqual(empty)
    expect(loadKeptPhotos(undefined, 'hall')).toEqual(empty)
    expect(loadKeptPhotos(broken, 'hall')).toEqual(empty)
  })

  it('is empty when the stored text is not JSON or not an object', () => {
    for (const raw of ['{nope', 'null', '5', '"x"']) {
      const storage = new FakeStorage()
      storage.items.set(KEY, raw)
      expect(loadKeptPhotos(asStorage(storage), 'hall')).toEqual({ photos: [], interval_seconds: null })
    }
  })

  it('drops entries that do not parse and keeps the rest in order', () => {
    const storage = new FakeStorage()
    storage.items.set(KEY, JSON.stringify({
      photos: [kept('a'), { orientation: 'square', photo: photo('b') }, { orientation: 'landscape', photo: { url: '/x' } }, 'junk', null, kept('c')],
      interval_seconds: 30,
    }))
    const loaded = loadKeptPhotos(asStorage(storage), 'hall')
    expect(urls(loaded.photos.map(k => k.photo))).toEqual(['/photos/a.webp', '/photos/c.webp'])
    expect(loaded.interval_seconds).toBe(30)
  })

  it('treats a missing list or a bad interval as none', () => {
    const storage = new FakeStorage()
    storage.items.set(KEY, JSON.stringify({ photos: 'x', interval_seconds: -5 }))
    expect(loadKeptPhotos(asStorage(storage), 'hall')).toEqual({ photos: [], interval_seconds: null })
    storage.items.set(KEY, JSON.stringify({ photos: [], interval_seconds: '60' }))
    expect(loadKeptPhotos(asStorage(storage), 'hall').interval_seconds).toBeNull()
  })

  it('keeps one list per display', () => {
    const storage = asStorage(new FakeStorage())
    keepPhoto(storage, 'hall', kept('a'))
    expect(loadKeptPhotos(storage, 'kitchen').photos).toEqual([])
  })
})

describe('keepPhoto', () => {
  it('adds photos newest last', () => {
    const storage = asStorage(new FakeStorage())
    expect(keepPhoto(storage, 'hall', kept('a'))).toBe(true)
    keepPhoto(storage, 'hall', kept('b', 'portrait'))
    const loaded = loadKeptPhotos(storage, 'hall')
    expect(urls(loaded.photos.map(k => k.photo))).toEqual(['/photos/a.webp', '/photos/b.webp'])
    expect(loaded.photos.map(k => k.orientation)).toEqual(['landscape', 'portrait'])
  })

  it('moves a photo shown again to the newest place, without a copy', () => {
    const storage = asStorage(new FakeStorage())
    for (const name of ['a', 'b', 'c', 'a']) keepPhoto(storage, 'hall', kept(name))
    expect(urls(loadKeptPhotos(storage, 'hall').photos.map(k => k.photo))).toEqual(['/photos/b.webp', '/photos/c.webp', '/photos/a.webp'])
  })

  it('drops the oldest past the cap', () => {
    const storage = asStorage(new FakeStorage())
    for (let i = 0; i < MAX_KEPT_PHOTOS + 3; i++) keepPhoto(storage, 'hall', kept(`p${i}`))
    const list = loadKeptPhotos(storage, 'hall').photos
    expect(list).toHaveLength(MAX_KEPT_PHOTOS)
    expect(list[0]!.photo.url).toBe('/photos/p3.webp')
    expect(list.at(-1)!.photo.url).toBe(`/photos/p${MAX_KEPT_PHOTOS + 2}.webp`)
  })

  it('does not keep a video or an animation, but keeps a still marked as one', () => {
    const storage = asStorage(new FakeStorage())
    expect(keepPhoto(storage, 'hall', { orientation: 'landscape', photo: photo('v', { kind: 'video' }) })).toBe(false)
    expect(keepPhoto(storage, 'hall', { orientation: 'landscape', photo: photo('g', { kind: 'animation' }) })).toBe(false)
    expect(loadKeptPhotos(storage, 'hall').photos).toEqual([])
    expect(keepPhoto(storage, 'hall', { orientation: 'landscape', photo: photo('s', { kind: 'photo' }) })).toBe(true)
  })

  it('keeps the interval, and does not lose it when none is passed', () => {
    const storage = asStorage(new FakeStorage())
    keepPhoto(storage, 'hall', kept('a'), 45)
    expect(loadKeptPhotos(storage, 'hall').interval_seconds).toBe(45)
    keepPhoto(storage, 'hall', kept('b'))
    expect(loadKeptPhotos(storage, 'hall').interval_seconds).toBe(45)
    keepPhoto(storage, 'hall', kept('c'), 90)
    expect(loadKeptPhotos(storage, 'hall').interval_seconds).toBe(90)
  })

  it('answers false for a storage that throws or is missing', () => {
    expect(keepPhoto(broken, 'hall', kept('a'))).toBe(false)
    expect(keepPhoto(null, 'hall', kept('a'))).toBe(false)
  })

  it('has a default interval', () => {
    expect(KEPT_PHOTO_DEFAULT_SECONDS).toBe(60)
  })
})

describe('keptPhotosAfter', () => {
  const list = [kept('a'), kept('b'), kept('c'), kept('d')]

  it('is empty with nothing kept', () => {
    expect(keptPhotosAfter([], 'landscape', null)).toEqual([])
    expect(keptPhotosAfter([], 'landscape', '/photos/a.webp')).toEqual([])
  })

  it('goes on after the one on show and wraps round, leaving it out', () => {
    expect(urls(keptPhotosAfter(list, 'landscape', '/photos/b.webp'))).toEqual(['/photos/c.webp', '/photos/d.webp', '/photos/a.webp'])
    expect(urls(keptPhotosAfter(list, 'landscape', '/photos/d.webp'))).toEqual(['/photos/a.webp', '/photos/b.webp', '/photos/c.webp'])
  })

  it('starts at the oldest when nothing, or something not kept, is on show', () => {
    expect(urls(keptPhotosAfter(list, 'landscape', null))).toEqual(['/photos/a.webp', '/photos/b.webp', '/photos/c.webp', '/photos/d.webp'])
    expect(urls(keptPhotosAfter(list, 'landscape', '/photos/zzz.webp'))).toEqual(['/photos/a.webp', '/photos/b.webp', '/photos/c.webp', '/photos/d.webp'])
  })

  it('only offers photos of the box\'s shape', () => {
    const mixed = [kept('a'), kept('p1', 'portrait'), kept('b'), kept('p2', 'portrait')]
    expect(urls(keptPhotosAfter(mixed, 'portrait', '/photos/p1.webp'))).toEqual(['/photos/p2.webp'])
    expect(urls(keptPhotosAfter(mixed, 'landscape', '/photos/a.webp'))).toEqual(['/photos/b.webp'])
    expect(urls(keptPhotosAfter(mixed, 'landscape', '/photos/p1.webp'))).toEqual(['/photos/a.webp', '/photos/b.webp'])
  })

  it('is empty when the only one of the shape is on show', () => {
    expect(keptPhotosAfter([kept('a')], 'landscape', '/photos/a.webp')).toEqual([])
    expect(keptPhotosAfter([kept('a')], 'portrait', null)).toEqual([])
  })
})
