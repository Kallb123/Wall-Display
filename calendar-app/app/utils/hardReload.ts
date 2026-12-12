// The wall's hard reload (the remote's Hard reload button): what Ctrl+Shift+R
// would do on a keyboard, which the kiosk has none of. A page can't ask the
// browser to skip its caches on `location.reload()`, so it clears them itself
// first. Each step is best effort and has a time limit: whatever happens, the
// page loads again.

/** The display service worker's caches (public/display-sw.js names them `wall-display-<version>`). */
export const DISPLAY_CACHE_PREFIX = 'wall-display-'

const STEP_TIMEOUT_MS = 3000

export interface HardReloadDeps {
  /** The service worker container, when the browser has one. */
  serviceWorker?: Pick<ServiceWorkerContainer, 'getRegistration'>
  /** The Cache Storage, when the browser has one (only on https or localhost). */
  caches?: Pick<CacheStorage, 'keys' | 'delete'>
  /** Fetches the page past the HTTP cache. */
  fetch: (url: string, init: RequestInit) => Promise<unknown>
  /** The page's own address. */
  url: string
  reload: () => void
  timeoutMs?: number
}

/** Settles when `work` does, or after `ms`, whichever is first. Never rejects. */
function settleWithin(work: () => Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    let running: Promise<unknown>
    try {
      running = work()
    } catch {
      running = Promise.resolve()
    }
    running.catch(() => {}).finally(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/**
 * Loads the page again with nothing old in the way: asks for a newer service
 * worker, empties the display worker's caches (the app shell and the built
 * files), fetches the page past the browser's HTTP cache, and then reloads.
 */
export async function hardReloadWith(deps: HardReloadDeps): Promise<void> {
  const ms = deps.timeoutMs ?? STEP_TIMEOUT_MS
  const { serviceWorker, caches } = deps
  // A new display-sw.js installs and takes over at once (it skips waiting), so the reload goes through it.
  if (serviceWorker) await settleWithin(async () => (await serviceWorker.getRegistration())?.update(), ms)
  if (caches) {
    await settleWithin(async () => {
      const names = await caches.keys()
      await Promise.all(names.filter(name => name.startsWith(DISPLAY_CACHE_PREFIX)).map(name => caches.delete(name)))
    }, ms)
  }
  // `cache: 'reload'` skips the HTTP cache and refreshes it, so the reload's own request finds the new page.
  await settleWithin(() => deps.fetch(deps.url, { cache: 'reload', credentials: 'same-origin' }), ms)
  deps.reload()
}

/** `hardReloadWith` for this window. */
export function hardReload(): Promise<void> {
  return hardReloadWith({
    serviceWorker: 'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
    caches: typeof caches === 'undefined' ? undefined : caches,
    fetch: (url, init) => fetch(url, init),
    url: location.href,
    reload: () => location.reload(),
  })
}
