import { VIEWS } from '../../shared/display'
import type { PhotoSource, View } from '../../shared/display'
import type { DisplayBody, DisplayCreate, DisplayInitialState, DisplayMonitorSettings, DisplaySetup } from '../../shared/settings'
import { isSlug, slugFromName } from './people'
import { photoSourceLabel, viewLabel } from './settings'

// The logic behind the Displays tab's Setup panel and "Add display" form
// (issue 207): what the forms hold, the bodies they send, the checks that can
// be made before sending, and the words for the choices. Pure: no Nuxt or Vue
// imports.

/** The key of a choice that leaves a setting out, so it keeps the usual default. */
export const USUAL_DEFAULT = 'default'

type Choice<T extends string> = typeof USUAL_DEFAULT | T
/** A yes or no that can also be left unset. */
export type OnOffChoice = Choice<'on' | 'off'>

export interface DisplayDraft {
  name: string
  /** Only for a new display: it is never changed after. */
  id: string
  /** The id was typed: it no longer follows the name. */
  idEdited: boolean
  /** Only for a new display: the display whose preferences it starts with, or empty for the defaults. */
  copyFrom: string
  view: Choice<Exclude<View, 'custom'>>
  photoSource: Choice<PhotoSource>
  autoPresence: OnOffChoice
  autoBrightness: OnOffChoice
  monitor: boolean
  entityId: string
  wallSource: string
  power: boolean
  trackInput: boolean
}

/** The views a display can start on: `custom` is left out (a layout lives in the database and may not exist yet). */
export const INITIAL_VIEWS = VIEWS.filter((view): view is Exclude<View, 'custom'> => view !== 'custom')

const onOff = (value: boolean | undefined): OnOffChoice => value === undefined ? USUAL_DEFAULT : value ? 'on' : 'off'
const fromOnOff = (choice: OnOffChoice): boolean | undefined => choice === USUAL_DEFAULT ? undefined : choice === 'on'

/** What the Add form starts with: no name, the usual defaults, no monitor. */
export const blankDisplayDraft = (): DisplayDraft => ({
  name: '',
  id: '',
  idEdited: false,
  copyFrom: '',
  view: USUAL_DEFAULT,
  photoSource: USUAL_DEFAULT,
  autoPresence: USUAL_DEFAULT,
  autoBrightness: USUAL_DEFAULT,
  monitor: false,
  entityId: '',
  wallSource: '',
  power: false,
  trackInput: true,
})

/** The form for a display as the server has it. */
export function displayDraftFrom(setup: DisplaySetup & { id?: string }): DisplayDraft {
  const state = setup.initial_state
  const monitor = setup.monitor
  return {
    ...blankDisplayDraft(),
    name: setup.name,
    id: setup.id ?? '',
    idEdited: true,
    view: state?.view ?? USUAL_DEFAULT,
    photoSource: state?.photo_source ?? USUAL_DEFAULT,
    autoPresence: onOff(state?.auto_presence),
    autoBrightness: onOff(state?.auto_brightness),
    monitor: monitor !== null,
    entityId: monitor?.entity_id ?? '',
    wallSource: monitor?.wall_source ?? '',
    power: monitor?.power ?? false,
    trackInput: monitor?.track_input ?? true,
  }
}

/** The name typed: the id follows it until the id has been typed in. */
export function displayWithName(draft: DisplayDraft, name: string): DisplayDraft {
  return { ...draft, name, id: draft.idEdited ? draft.id : slugFromName(name) }
}

/** `initial_state` for the body: only the keys that were chosen, and null when none were. */
function initialStateOf(draft: DisplayDraft): DisplayInitialState | null {
  const state: DisplayInitialState = {}
  if (draft.view !== USUAL_DEFAULT) state.view = draft.view
  if (draft.photoSource !== USUAL_DEFAULT) state.photo_source = draft.photoSource
  const presence = fromOnOff(draft.autoPresence)
  if (presence !== undefined) state.auto_presence = presence
  const brightness = fromOnOff(draft.autoBrightness)
  if (brightness !== undefined) state.auto_brightness = brightness
  return Object.keys(state).length > 0 ? state : null
}

function monitorOf(draft: DisplayDraft): DisplayMonitorSettings | null {
  if (!draft.monitor) return null
  return { entity_id: draft.entityId.trim(), wall_source: draft.wallSource.trim(), power: draft.power, track_input: draft.trackInput }
}

/** The body of `PUT /api/settings/displays/:id`: null for no initial state and no monitor, so a save removes them. */
export function displayBodyFrom(draft: DisplayDraft): DisplayBody {
  return { name: draft.name.trim(), initial_state: initialStateOf(draft), monitor: monitorOf(draft) }
}

/** The body of `POST /api/settings/displays`. Without `copyFrom` the new display gets the default preferences. */
export function displayCreateFrom(draft: DisplayDraft): DisplayCreate {
  const body: DisplayCreate = { id: draft.id.trim(), ...displayBodyFrom(draft) }
  if (draft.copyFrom !== '') body.copy_preferences_from = draft.copyFrom
  return body
}

/** Whether the form differs from the display as saved (the monitor's fields only count while it is on). */
export function displayDraftDirty(setup: DisplaySetup, draft: DisplayDraft): boolean {
  return JSON.stringify(displayBodyFrom(displayDraftFrom(setup))) !== JSON.stringify(displayBodyFrom(draft))
}

/**
 * What is wrong with a form before it is sent, by body path (as the server
 * keys its refusals). `ids` are the ids taken; pass null for an edit, which
 * does not check the id.
 */
export function displayProblems(draft: DisplayDraft, ids: readonly string[] | null): Record<string, string> {
  const problems: Record<string, string> = {}
  if (draft.name.trim() === '') problems.name = 'is needed'
  if (ids !== null) {
    const id = draft.id.trim()
    if (id === '') problems.id = 'is needed'
    else if (!isSlug(id)) problems.id = 'can only have lowercase letters, digits and hyphens, and must start with a letter or digit'
    else if (ids.includes(id)) problems.id = 'is already used by another display'
  }
  if (draft.monitor) {
    if (!/^media_player\.[a-z0-9_]+$/.test(draft.entityId.trim())) problems['monitor.entity_id'] = 'must be a media_player entity id like media_player.kitchen_monitor'
    if (draft.wallSource.trim() === '') problems['monitor.wall_source'] = 'is needed'
  }
  return problems
}

export interface DisplayChoice<T extends string> {
  value: Choice<T>
  label: string
}

/**
 * The views to start on: the usual default, then each view the display can
 * show. Those that need photos are left out without a `photos` block, unless
 * it is the saved one, which stays so the choice is not silently changed.
 */
export function viewChoices(photos: boolean, current: string = USUAL_DEFAULT): DisplayChoice<Exclude<View, 'custom'>>[] {
  const needsPhotos = (view: View) => view === 'photo' || view === 'week_photo'
  const views = INITIAL_VIEWS.filter(view => photos || !needsPhotos(view) || view === current)
  return [{ value: USUAL_DEFAULT, label: 'Usual default' }, ...views.map(view => ({ value: view, label: viewLabel(view) }))]
}

/** The photo sources to start on: those on offer, and the saved one if it is not (marked, so it is plain why). */
export function photoSourceChoices(offered: readonly PhotoSource[], current: string = USUAL_DEFAULT): DisplayChoice<PhotoSource>[] {
  const choices: DisplayChoice<PhotoSource>[] = [{ value: USUAL_DEFAULT, label: 'Usual default' }, ...offered.map(source => ({ value: source, label: photoSourceLabel(source) }))]
  if (current !== USUAL_DEFAULT && !offered.includes(current as PhotoSource)) choices.push({ value: current as PhotoSource, label: `${photoSourceLabel(current as PhotoSource)} (not set up)` })
  return choices
}

/** One line for the card's Setup panel: where it starts, and its monitor. */
export function displaySetupSummary(setup: DisplaySetup): string {
  const state = setup.initial_state
  const parts: string[] = []
  if (state?.view) parts.push(`Starts on ${viewLabel(state.view)}`)
  if (state?.photo_source) parts.push(`${parts.length ? 'photos' : 'Photos'} from ${photoSourceLabel(state.photo_source)}`)
  if (state?.auto_presence !== undefined) parts.push(`${parts.length ? 'auto' : 'Auto'} presence ${state.auto_presence ? 'on' : 'off'}`)
  if (state?.auto_brightness !== undefined) parts.push(`${parts.length ? 'auto' : 'Auto'} brightness ${state.auto_brightness ? 'on' : 'off'}`)
  const start = parts.length > 0 ? parts.join(', ') : 'Starts with the usual defaults'
  return setup.monitor ? `${start}. Monitor ${setup.monitor.entity_id}.` : `${start}. No monitor.`
}
