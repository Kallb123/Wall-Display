import { describe, expect, it, vi } from 'vitest'
import { hardReloadWith } from '../../../app/utils/hardReload'
import type { HardReloadDeps } from '../../../app/utils/hardReload'

function deps(over: Partial<HardReloadDeps> = {}) {
  const steps: string[] = []
  const update = vi.fn(async () => { steps.push('update') })
  const base: HardReloadDeps = {
    serviceWorker: { getRegistration: vi.fn(async () => ({ update }) as unknown as ServiceWorkerRegistration) },
    caches: {
      keys: vi.fn(async () => ['wall-display-v1', 'wall-display-v0', 'someone-else']),
      delete: vi.fn(async (name: string) => {
        steps.push(`delete ${name}`)
        return true
      }),
    },
    fetch: vi.fn(async (url: string, init: RequestInit) => { steps.push(`fetch ${url} ${init.cache}`) }),
    url: 'http://wall.local/display?display=kitchen',
    reload: vi.fn(() => { steps.push('reload') }),
    timeoutMs: 50,
    ...over,
  }
  return { deps: base, steps }
}

describe('hardReloadWith', () => {
  it('updates the worker, empties only its caches, fetches the page past the HTTP cache, then reloads', async () => {
    const { deps: d, steps } = deps()

    await hardReloadWith(d)

    expect(steps).toEqual([
      'update',
      'delete wall-display-v1',
      'delete wall-display-v0',
      'fetch http://wall.local/display?display=kitchen reload',
      'reload',
    ])
  })

  it('reloads with no service worker and no Cache Storage (plain http)', async () => {
    const { deps: d, steps } = deps({ serviceWorker: undefined, caches: undefined })

    await hardReloadWith(d)

    expect(steps).toEqual(['fetch http://wall.local/display?display=kitchen reload', 'reload'])
  })

  it('still reloads when every step fails or never answers', async () => {
    const never = () => new Promise<never>(() => {})
    const { deps: d } = deps({
      serviceWorker: { getRegistration: () => Promise.reject(new Error('no')) },
      caches: { keys: never, delete: never },
      fetch: never,
    })

    await hardReloadWith(d)

    expect(d.reload).toHaveBeenCalledOnce()
  })
})
