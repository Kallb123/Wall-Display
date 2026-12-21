import type { PiSettingSource, PiSettingsChange, PiSettingsResult, PiSettingsState } from '../../shared/piSettings'
import { piCameraInput, piInputPath, readPiCameraLight, writePiCameraLight } from '../../shared/piSettings'

// The Pi section of a display's card on the Displays tab (issue 219): what the
// form edits, how it reads the agent's settings and what it sends back. Only
// the camera's light so far; the other settings join it PR by PR.

/** How a setting's source reads under it. */
export function piSourceLabel(source: PiSettingSource | undefined): string {
  if (source === 'remote') return 'Changed here'
  if (source === 'file') return 'From the Pi\'s config file'
  return 'The agent\'s default'
}

/** The camera light part of the form: on or off, and the scale as typed (empty for the default). */
export interface PiCameraLightDraft {
  on: boolean
  scale: string
}

/** The light the camera input has now, as the form starts it, or null without a camera input. */
export function piCameraLightDraft(state: PiSettingsState): PiCameraLightDraft | null {
  const camera = piCameraInput(state)
  if (!camera) return null
  const light = readPiCameraLight(state.values[piInputPath(camera.id, 'light')])
  return { on: light.on, scale: light.on && light.scale !== null ? String(light.scale) : '' }
}

/** What is wrong with the typed scale, or null. The agent checks the range itself. */
export function piScaleProblem(draft: PiCameraLightDraft): string | null {
  if (!draft.on || draft.scale.trim() === '') return null
  const scale = Number(draft.scale)
  return Number.isFinite(scale) && scale > 0 ? null : 'A number above 0, such as 1.3'
}

/** The change to send for the camera's light, or null when the form says what the agent already runs with. A camera's `gain_unity` is kept as it is. */
export function piCameraLightChange(state: PiSettingsState, draft: PiCameraLightDraft): PiSettingsChange | null {
  const camera = piCameraInput(state)
  if (!camera || piScaleProblem(draft) !== null) return null
  const path = piInputPath(camera.id, 'light')
  const now = readPiCameraLight(state.values[path])
  const scale = draft.scale.trim() === '' ? null : Number(draft.scale)
  const gainUnity = now.on ? now.gain_unity : null
  const next = draft.on ? { on: true as const, scale, gain_unity: gainUnity } : { on: false as const }
  const unchanged = now.on === next.on && (!next.on || (now.on && (now.scale ?? 1) === (next.scale ?? 1)))
  if (unchanged) return null
  return { base_revision: state.revision, changes: { [path]: writePiCameraLight(next) }, reset: [] }
}

/** The change that puts the camera's light back to the config file's. */
export function piCameraLightReset(state: PiSettingsState): PiSettingsChange | null {
  const camera = piCameraInput(state)
  if (!camera) return null
  return { base_revision: state.revision, changes: {}, reset: [piInputPath(camera.id, 'light')] }
}

/** How many settings were changed from the app and are in force. */
export function piRemoteCount(state: PiSettingsState): number {
  return Object.values(state.source).filter(source => source === 'remote').length
}

/** What the form says after the agent answered: the outcome line, and the problems it gave, by setting where it named one. */
export function piResultOutcome(result: PiSettingsResult): { tone: 'note' | 'error', text: string, problems: string[] } {
  if (result.ok) {
    return {
      tone: 'note',
      text: result.applied === 'reloading' ? 'Saved. The agent is restarting to use it, which takes a few seconds.' : 'Saved. The agent already runs with that.',
      problems: [],
    }
  }
  return {
    tone: 'error',
    text: 'The Pi agent didn\'t take that',
    problems: result.errors.map(error => error.path ? `${error.path}: ${error.message}` : error.message),
  }
}
