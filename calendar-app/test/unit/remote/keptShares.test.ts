import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteKeptShare, KEPT_SHARE_CACHE, KEPT_SHARE_MAX_AGE_MS, pruneKeptShares, readKeptShare, SHARE_QUERY_MESSAGES } from '../../../app/utils/keptShares'

// A small in-memory `caches`: just enough of Cache for the helpers (open, match,
// delete and keys), keyed by path like the worker's entries.
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>()
  const open = (name: string): Cache => {
    const entries = stores.get(name) ?? new Map<string, Response>()
    stores.set(name, entries)
    const path = (request: RequestInfo | URL) => new URL(typeof request === 'string' || request instanceof URL ? request : request.url, 'https://wall.test').pathname
    return {
      put: async (request: RequestInfo | URL, response: Response) => void entries.set(path(request), response),
      match: async (request: RequestInfo | URL) => entries.get(path(request))?.clone(),
      delete: async (request: RequestInfo | URL) => entries.delete(path(request)),
      keys: async () => [...entries.keys()].map(key => new Request(`https://wall.test${key}`)),
    } as unknown as Cache
  }
  return { stores, storage: { open: async (name: string) => open(name) } as unknown as CacheStorage }
}

const KEY = '0b9d6f2e-7a41-4c0e-9d3a-5e1f2a8b7c64'
const OTHER = '1c8e7a3f-8b52-4d1f-8e4b-6f2a3b9c8d75'

/** Keeps a share the way the worker does. */
async function keep(storage: CacheStorage, key: string, files: { name: string, type: string, body: string, modified?: number }[], created = Date.now()) {
  const cache = await storage.open(KEPT_SHARE_CACHE)
  for (const [index, file] of files.entries()) {
    await cache.put(`/remote/share/kept/${key}/${index}`, new Response(file.body, {
      headers: { 'content-type': file.type, 'x-file-name': encodeURIComponent(file.name), 'x-file-modified': String(file.modified ?? 1_700_000_000_000) },
    }))
  }
  await cache.put(`/remote/share/kept/${key}/meta`, new Response(JSON.stringify({ created, count: files.length }), { headers: { 'content-type': 'application/json' } }))
}

describe('kept shares', () => {
  let fake: ReturnType<typeof fakeCaches>

  beforeEach(() => {
    fake = fakeCaches()
    vi.stubGlobal('caches', fake.storage)
  })
  afterEach(() => vi.unstubAllGlobals())

  const keptPaths = () => [...(fake.stores.get(KEPT_SHARE_CACHE)?.keys() ?? [])].sort()

  describe('readKeptShare', () => {
    it('builds the files back, with their names, types and dates', async () => {
      await keep(fake.storage, KEY, [
        { name: 'Beach day.jpg', type: 'image/jpeg', body: 'one', modified: 1_700_000_000_123 },
        { name: 'b.png', type: 'image/png', body: 'two' },
      ])
      const files = (await readKeptShare(KEY))!
      expect(files.map(file => [file.name, file.type, file.lastModified])).toEqual([['Beach day.jpg', 'image/jpeg', 1_700_000_000_123], ['b.png', 'image/png', 1_700_000_000_000]])
      expect(await files[0]!.text()).toBe('one')
    })

    it('keeps a video as it keeps a picture: nothing is filtered by type', async () => {
      await keep(fake.storage, KEY, [{ name: 'clip.mp4', type: 'video/mp4', body: 'film' }, { name: 'a.jpg', type: 'image/jpeg', body: 'x' }])
      const files = (await readKeptShare(KEY))!
      expect(files.map(file => [file.name, file.type])).toEqual([['clip.mp4', 'video/mp4'], ['a.jpg', 'image/jpeg']])
    })

    it('is null for a key that is not a key, one with nothing kept, and a share with a file missing', async () => {
      await keep(fake.storage, KEY, [{ name: 'a.jpg', type: 'image/jpeg', body: 'x' }])
      expect(await readKeptShare('none')).toBeNull()
      expect(await readKeptShare('../../x')).toBeNull()
      expect(await readKeptShare(OTHER)).toBeNull()
      await (await fake.storage.open(KEPT_SHARE_CACHE)).delete(`/remote/share/kept/${KEY}/0`)
      expect(await readKeptShare(KEY)).toBeNull()
    })

    it('is null with no cache storage, or one that fails', async () => {
      vi.stubGlobal('caches', undefined)
      expect(await readKeptShare(KEY)).toBeNull()
      vi.stubGlobal('caches', { open: () => Promise.reject(new Error('blocked')) })
      expect(await readKeptShare(KEY)).toBeNull()
    })
  })

  describe('deleteKeptShare', () => {
    it('deletes the files and the note of that share only', async () => {
      await keep(fake.storage, KEY, [{ name: 'a.jpg', type: 'image/jpeg', body: 'x' }, { name: 'b.jpg', type: 'image/jpeg', body: 'y' }])
      await keep(fake.storage, OTHER, [{ name: 'c.jpg', type: 'image/jpeg', body: 'z' }])
      await deleteKeptShare(KEY)
      expect(keptPaths()).toEqual([`/remote/share/kept/${OTHER}/0`, `/remote/share/kept/${OTHER}/meta`])
    })

    it('never throws', async () => {
      await expect(deleteKeptShare(KEY)).resolves.toBeUndefined()
      await expect(deleteKeptShare('nonsense')).resolves.toBeUndefined()
      vi.stubGlobal('caches', { open: () => Promise.reject(new Error('blocked')) })
      await expect(deleteKeptShare(KEY)).resolves.toBeUndefined()
      vi.stubGlobal('caches', undefined)
      await expect(deleteKeptShare(KEY)).resolves.toBeUndefined()
    })
  })

  describe('pruneKeptShares', () => {
    it('deletes shares older than an hour, their files too, and keeps newer ones', async () => {
      const now = 1_800_000_000_000
      await keep(fake.storage, KEY, [{ name: 'a.jpg', type: 'image/jpeg', body: 'x' }], now - KEPT_SHARE_MAX_AGE_MS - 1)
      await keep(fake.storage, OTHER, [{ name: 'b.jpg', type: 'image/jpeg', body: 'y' }], now - KEPT_SHARE_MAX_AGE_MS + 1000)
      await pruneKeptShares(now)
      expect(keptPaths()).toEqual([`/remote/share/kept/${OTHER}/0`, `/remote/share/kept/${OTHER}/meta`])
    })

    it('never throws', async () => {
      vi.stubGlobal('caches', { open: () => Promise.reject(new Error('blocked')) })
      await expect(pruneKeptShares()).resolves.toBeUndefined()
      vi.stubGlobal('caches', undefined)
      await expect(pruneKeptShares()).resolves.toBeUndefined()
    })
  })

  it('has a message for each thing the address can say', () => {
    expect(Object.keys(SHARE_QUERY_MESSAGES).sort()).toEqual(['expired', 'failed', 'none', 'unavailable'])
  })
})
