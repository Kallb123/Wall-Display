import type { HomeAssistantConfig } from '../../config/schema'
import type { HaStatusCache } from './status'

// Holds the Home Assistant status cache between the requests that use it. It
// is made on first use (there is no plugin: nothing runs until the settings
// page asks), and it remembers which address and token it was made for, so a
// change of either (the Home Assistant tab saves them while the app runs) starts again.
// Keyed by value, not by the config object, which is a new one after every
// config write. Not auto-imported.
let current: { key: string, cache: HaStatusCache } | undefined

function keyOf(config: HomeAssistantConfig): string {
  return JSON.stringify([config.url, config.token])
}

export function getHaStatusCache(config: HomeAssistantConfig): HaStatusCache | undefined {
  return current?.key === keyOf(config) ? current.cache : undefined
}

export function setHaStatusCache(config: HomeAssistantConfig, cache: HaStatusCache): void {
  current = { key: keyOf(config), cache }
}
