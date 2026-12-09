// The page's side of a photo shared to the installed remote (PR W.2). The
// remote's service worker (public/remote-sw.js) keeps the pictures of a share
// in a cache, under a random key, and redirects to `/remote?share=<key>`; this
// reads them back, deletes them and drops the ones nobody picked up. The cache
// name, the paths and the headers are the worker's, so change them together.
// The cache can be missing (an old browser, a plain-HTTP address) or fail, so
// every call is guarded: nothing here throws, and a failure is the same as
// nothing kept. Pure apart from `caches`, which is looked up each time.

export const KEPT_SHARE_CACHE = 'wall-remote-share-v1'
/** How long a kept share stays, in milliseconds. */
export const KEPT_SHARE_MAX_AGE_MS = 3_600_000

const KEPT_PATH = '/remote/share/kept/'
// What `crypto.randomUUID()` makes. Anything else in `?share=` is a message or a guess, never a key.
const KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** What the page says for a `?share=` that is not a key, and for a key with nothing kept. */
export const SHARE_QUERY_MESSAGES = {
  none: 'Nothing to share came through',
  failed: 'The share couldn\'t be read. Try again.',
  unavailable: 'The share didn\'t reach the remote. Open the remote once, then share again.',
  expired: 'That share has expired. Share it again.',
} as const

interface KeptMeta { created: number, count: number }

const cachesOrNull = (): CacheStorage | null => (typeof caches === 'undefined' ? null : caches)

async function readMeta(cache: Cache, key: string): Promise<KeptMeta | null> {
  const response = await cache.match(`${KEPT_PATH}${key}/meta`)
  if (!response) return null
  const meta: unknown = await response.json().catch(() => null)
  if (typeof meta !== 'object' || meta === null) return null
  const { created, count } = meta as Record<string, unknown>
  return typeof created === 'number' && typeof count === 'number' && Number.isInteger(count) && count >= 0 ? { created, count } : null
}

async function deleteKey(cache: Cache, key: string, count: number): Promise<void> {
  for (let index = 0; index < count; index++) await cache.delete(`${KEPT_PATH}${key}/${index}`)
  await cache.delete(`${KEPT_PATH}${key}/meta`)
}

/** The files of a kept share, or null when the cache is missing, `key` is not a key, or nothing is kept under it. */
export async function readKeptShare(key: string): Promise<File[] | null> {
  try {
    const store = cachesOrNull()
    if (!store || !KEY_PATTERN.test(key)) return null
    const cache = await store.open(KEPT_SHARE_CACHE)
    const meta = await readMeta(cache, key)
    if (!meta || meta.count === 0) return null
    const files: File[] = []
    for (let index = 0; index < meta.count; index++) {
      const response = await cache.match(`${KEPT_PATH}${key}/${index}`)
      if (!response) return null
      const type = response.headers.get('content-type') ?? ''
      const name = decodeURIComponent(response.headers.get('x-file-name') ?? '') || `photo-${index + 1}`
      const modified = Number(response.headers.get('x-file-modified'))
      files.push(new File([await response.blob()], name, { type, lastModified: Number.isFinite(modified) && modified > 0 ? modified : Date.now() }))
    }
    return files
  }
  catch {
    return null
  }
}

/** Deletes a kept share, its files and its note. Never throws. */
export async function deleteKeptShare(key: string): Promise<void> {
  try {
    const store = cachesOrNull()
    if (!store || !KEY_PATTERN.test(key)) return
    const cache = await store.open(KEPT_SHARE_CACHE)
    const meta = await readMeta(cache, key)
    await deleteKey(cache, key, meta?.count ?? 0)
  }
  catch {
    // Nothing kept, or nothing that can be deleted: the same to the page.
  }
}

/** Deletes every kept share older than an hour, so one nobody opened doesn't stay in the phone's storage. Never throws. */
export async function pruneKeptShares(now = Date.now()): Promise<void> {
  try {
    const store = cachesOrNull()
    if (!store) return
    const cache = await store.open(KEPT_SHARE_CACHE)
    for (const request of await cache.keys()) {
      const { pathname } = new URL(request.url)
      if (!pathname.startsWith(KEPT_PATH) || !pathname.endsWith('/meta')) continue
      const key = pathname.slice(KEPT_PATH.length, -'/meta'.length)
      const meta = await readMeta(cache, key)
      if (meta && now - meta.created < KEPT_SHARE_MAX_AGE_MS) continue
      await deleteKey(cache, key, meta?.count ?? 0)
      await cache.delete(request)
    }
  }
  catch {
    // As above.
  }
}
