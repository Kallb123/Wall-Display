import { getConfigStore } from '../config/state'
import type { AppConfig } from '../config/schema'
import type { ConfigStore } from '../config/store'

/**
 * The config in force: the one kept in the database (issue 207), opened at
 * boot by `server/plugins/01.config.ts`. It is deep-frozen, and a new object
 * after each change, so call this where the config is needed rather than
 * holding on to what it returns, and again after `config.updated`. Server
 * code only: config holds secrets and must never be sent to the browser.
 */
export function useConfig(): AppConfig {
  return useConfigStore().config()
}

/** The store that holds the config, to read it as written or to change it. Server code only. */
export function useConfigStore(): ConfigStore {
  const store = getConfigStore()
  if (!store) {
    throw new Error('useConfig() was called before the config was loaded. The 01.config plugin loads it at boot; call useConfig() inside a handler or a later plugin, not at import time.')
  }
  return store
}
