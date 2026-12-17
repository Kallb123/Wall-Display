import type { AppConfig } from '../config/schema'
import { capabilitiesOf, keepDisplayOverridesThatFit, keepPersonOverridesThatFit, keepSharedOverridesThatFit } from './preferences'
import type { DisplayOverrides, Overrides, PersonOverrides, SharedOverrides } from './preferences'

// The preferences saved on the settings page before the config moved into the
// database (issue 207), as rows of `preference_overrides`: one per scope,
// `display:<id>`, `shared` or `person:<id>`, each holding only the keys that
// were changed. The one-time copy of config.yaml folds them into the config it
// stores, and nothing reads them after that. Pure: the rows are passed in.

export interface SavedPreferenceRow {
  scope: string
  values: unknown
}

/**
 * The saved preferences that still fit the config as the YAML has it, key by
 * key, as the settings store used to read them. A row for a display or person
 * no longer in the config is left out, and each key that no longer fits is
 * left out with a warning.
 */
export function readSavedPreferences(rows: readonly SavedPreferenceRow[], yaml: AppConfig, log: Pick<Console, 'warn'> = console): Overrides {
  const capabilities = capabilitiesOf(yaml)
  const displays: Record<string, DisplayOverrides> = {}
  const people: Record<string, PersonOverrides> = {}
  let shared: SharedOverrides = {}

  for (const row of rows) {
    const values = row.values
    if (typeof values !== 'object' || values === null || Array.isArray(values)) {
      log.warn(`[config] ignoring the saved preferences for ${row.scope}: they are not an object`)
      continue
    }
    const stored = values as Record<string, unknown>
    const warn = (ignored: { key: string, reason: string }[]) => {
      for (const { key, reason } of ignored) log.warn(`[config] ignoring the saved ${key} of ${row.scope} (${reason})`)
    }

    if (row.scope === 'shared') {
      const { kept, ignored } = keepSharedOverridesThatFit(stored, yaml)
      warn(ignored)
      shared = kept
    } else if (row.scope.startsWith('display:')) {
      const display = yaml.displays.find(item => item.id === row.scope.slice('display:'.length))
      if (!display) continue
      const { kept, ignored } = keepDisplayOverridesThatFit(stored, display, capabilities)
      warn(ignored)
      if (Object.keys(kept).length > 0) displays[display.id] = kept
    } else if (row.scope.startsWith('person:')) {
      const personId = row.scope.slice('person:'.length)
      if (!yaml.people.some(person => person.id === personId)) continue
      const { kept, ignored } = keepPersonOverridesThatFit(stored)
      warn(ignored)
      if (Object.keys(kept).length > 0) people[personId] = kept
    }
  }
  return { displays, shared, people }
}
