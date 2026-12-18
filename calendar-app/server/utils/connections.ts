import type { ConnectionSettings } from '../../shared/settings'
import { ConfigRefusedError } from '../config/store'
import type { RawConfig } from '../config/stored'
import { ConnectionsRefusedError, connectionSettings, refusalFromProblems } from '../settings/connections'
import type { ConfigChange } from '../settings/connections'

/** The connections as saved now, for each route's answer. */
export function readConnectionSettings(): ConnectionSettings {
  return connectionSettings(useConfigStore().raw(), process.env)
}

/**
 * Builds a change to the stored config, saves it (the store checks the whole
 * config, and tells the services), and answers the connections as saved. A
 * refusal, from the body or from the config's own checks, is a 400 with
 * `ConnectionsRefusal` as `data`, and nothing is saved.
 */
export function saveConnection(section: 'homeassistant' | 'mqtt' | 'remote', fieldNames: readonly string[], build: (raw: RawConfig) => ConfigChange): ConnectionSettings {
  const store = useConfigStore()
  try {
    const change = build(store.raw())
    store.write(change.raw, { secrets: change.secrets })
  } catch (error) {
    if (error instanceof ConnectionsRefusedError) {
      throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: error.message, data: error.refusal })
    }
    if (error instanceof ConfigRefusedError) {
      const refusal = refusalFromProblems(error.problems, section, fieldNames)
      throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: error.message, data: refusal })
    }
    throw error
  }
  return readConnectionSettings()
}
