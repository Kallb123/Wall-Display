// The remote's service worker (PR W.2). It catches a photo shared to the
// installed remote from the phone's share sheet: the share is a multipart POST
// to `/remote/share`, which a page can't receive, so the worker reads it, keeps
// the pictures in a cache for the page to pick up, and answers with a redirect
// to the remote. Plain JavaScript with no build step, registered by
// app/pages/remote.vue with the scope `/remote`. The page side is
// app/utils/keptShares.ts, which reads the same cache and keys.
//
// What it does, and what it leaves alone:
//   - Only a POST to `/remote/share` on this origin. Everything else goes
//     straight to the network: the remote is not kept for offline use.
//   - Each file of the share is kept under `/remote/share/kept/<key>/<n>`, with
//     its name and date in headers, and the share itself under
//     `/remote/share/kept/<key>/meta` with when it arrived and how many files.
//   - The redirect is a 303 to `/remote?id=<id>&share=<key>`; `share=none` when
//     no picture came through, and `share=failed` when the form could not be read.
//   - A kept share is dropped after an hour (here on activate and on each share,
//     and by the page), so photos don't sit in the phone's storage for good.

const CACHE = 'wall-remote-share-v1'
const SHARE_PATH = '/remote/share'
const KEPT_PREFIX = '/remote/share/kept/'
const MAX_AGE_MS = 3_600_000

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    await prune()
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'POST') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname !== SHARE_PATH) return
  event.respondWith(keepShare(request, url))
})

async function keepShare(request, url) {
  const id = url.searchParams.get('id')
  const to = share => {
    const target = new URL('/remote', self.location.origin)
    if (id) target.searchParams.set('id', id)
    target.searchParams.set('share', share)
    return Response.redirect(target.href, 303)
  }
  try {
    const form = await request.formData()
    const files = form.getAll('file').filter(value => value instanceof File && value.size > 0)
    if (files.length === 0) return to('none')
    const key = crypto.randomUUID()
    const cache = await caches.open(CACHE)
    for (const [index, file] of files.entries()) {
      await cache.put(`${KEPT_PREFIX}${key}/${index}`, new Response(file, {
        headers: {
          'content-type': file.type || 'application/octet-stream',
          'x-file-name': encodeURIComponent(file.name),
          'x-file-modified': String(file.lastModified),
        },
      }))
    }
    // The meta goes last, so a share with a meta always has all its files.
    await cache.put(`${KEPT_PREFIX}${key}/meta`, new Response(JSON.stringify({ created: Date.now(), count: files.length }), {
      headers: { 'content-type': 'application/json' },
    }))
    await prune()
    return to(key)
  }
  catch {
    return to('failed')
  }
}

// Drops every kept share older than an hour, its files with it.
async function prune() {
  try {
    const cache = await caches.open(CACHE)
    const now = Date.now()
    for (const request of await cache.keys()) {
      const { pathname } = new URL(request.url)
      if (!pathname.startsWith(KEPT_PREFIX) || !pathname.endsWith('/meta')) continue
      const key = pathname.slice(KEPT_PREFIX.length, -'/meta'.length)
      const meta = await (await cache.match(request))?.json().catch(() => null)
      if (meta && now - meta.created < MAX_AGE_MS) continue
      const count = meta && Number.isInteger(meta.count) ? meta.count : 0
      for (let index = 0; index < count; index++) await cache.delete(`${KEPT_PREFIX}${key}/${index}`)
      await cache.delete(request)
    }
  }
  catch {
    // A cache that can't be read keeps nothing worth pruning.
  }
}
