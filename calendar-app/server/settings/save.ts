import { ConfigRefusedError } from '../config/store'
import type { ConfigStore } from '../config/store'
import type { RawConfig } from '../config/stored'
import { SettingsRefusedError } from './refusal'
import type { SettingsChange } from './refusal'

/**
 * Builds a change to the stored config from the config as written and saves
 * it. The store checks the whole config, and tells the services. Throws
 * `SettingsRefusedError` (the body, or the config's own checks sorted into the
 * body's fields) or `UnknownItemError`, with nothing saved.
 */
export function saveChange(store: Pick<ConfigStore, 'raw' | 'write'>, build: (raw: RawConfig) => SettingsChange): void {
  const change = build(store.raw())
  try {
    store.write(change.raw, { secrets: change.secrets })
  } catch (error) {
    if (error instanceof ConfigRefusedError) {
      throw new SettingsRefusedError(change.refusal ? change.refusal(error.problems) : { fields: {}, problems: error.problems })
    }
    throw error
  }
}
