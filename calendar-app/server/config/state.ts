import type { ConfigStore } from './store'

// Holds the config store between the boot plugin and useConfig(). Not auto-imported.
let current: ConfigStore | undefined

export function setConfigStore(store: ConfigStore | undefined): void {
  current = store
}

export function getConfigStore(): ConfigStore | undefined {
  return current
}
