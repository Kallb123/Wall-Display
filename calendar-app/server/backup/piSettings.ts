import type { ImportMode, PiSettingsImport } from '../../shared/backup'
import type { PiSettingsState } from '../../shared/piSettings'
import type { MqttBridge } from '../mqtt/client'

// The Pi agents' settings in a backup (issue 219). The agents keep them, not
// the app, so an export asks the MQTT bridge what each agent last published,
// and an import sends them back to each agent once the rest is saved.

/** The settings changed from the app that an agent has in force: the ones whose source is `remote`. */
export function piOverridesOf(state: PiSettingsState): Record<string, unknown> {
  return Object.fromEntries(Object.entries(state.source).filter(([, source]) => source === 'remote').map(([path]) => [path, state.values[path]]))
}

/** Each display's overrides, for the displays whose agent has published its settings and has any. */
export function piSettingsForBackup(bridge: Pick<MqttBridge, 'piSettings'> | undefined, displayIds: readonly string[]): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  for (const id of displayIds) {
    const state = bridge?.piSettings(id).state
    if (!state) continue
    const overrides = piOverridesOf(state)
    if (Object.keys(overrides).length > 0) out[id] = overrides
  }
  return out
}

/**
 * Sends each display's settings from the backup to its agent, one display at a
 * time. Replace also puts back to the file's every setting the agent has changed
 * here that the backup doesn't have; merge leaves those as they are.
 */
export async function sendPiSettings(bridge: Pick<MqttBridge, 'piSettings' | 'changePiSettings'> | undefined, wanted: readonly { display_id: string, overrides: Record<string, unknown> }[], mode: ImportMode): Promise<PiSettingsImport[]> {
  const results: PiSettingsImport[] = []
  for (const { display_id, overrides } of wanted) {
    const count = Object.keys(overrides).length
    const state = bridge?.piSettings(display_id).state ?? null
    const reset = mode === 'replace' && state ? Object.keys(piOverridesOf(state)).filter(path => !(path in overrides)) : []
    if (!bridge) {
      results.push({ display_id, count, outcome: 'offline', message: null })
      continue
    }
    const outcome = await bridge.changePiSettings(display_id, { base_revision: null, changes: overrides, reset })
    if (outcome.kind !== 'answer') results.push({ display_id, count, outcome: outcome.kind, message: null })
    else if (outcome.result.ok) results.push({ display_id, count, outcome: 'sent', message: null })
    else results.push({ display_id, count, outcome: 'refused', message: outcome.result.errors.map(error => error.path ? `${error.path}: ${error.message}` : error.message).join('; ') })
  }
  return results
}
