import { TILE_ICON_COMPONENTS } from './tiles'
import type { ShownTile } from './tiles'
import { WEEKDAYS } from '../../shared/schedule-windows'
import { conditionHolds, isTileIcon, tileBodySchema, tileValueAt, tileVisible } from '../../shared/tiles'
import type { EntityReading, SavedTile, Tile, TileBodyInput, TileCheck, TileCondition, TileIcon } from '../../shared/tiles'

// The tile editor on Settings › Tiles (issue 73): a form's worth of a tile,
// what it sends, what is wrong with it, and the preview card. Every field of
// the form is text (or a list of texts) so a half-typed number is kept as it
// is; `tileInputOf` turns it into the body the server takes, leaving out what
// is empty, and `tileDraftErrors` checks that with the server's own schema.
// Pure, so the tests can drive it without a page.

export type TileConditionType = TileCondition['type']

/** One condition as the form holds it. Only the fields of its `type` are sent. */
export interface ConditionDraft {
  /** Keeps a row's inputs in place when one above it is removed. */
  key: number
  type: TileConditionType
  /** Another entity than the tile's own, or empty for the tile's own. */
  entityId: string
  attribute: string
  /** States, separated by commas. */
  is: string
  not: string
  above: string
  below: string
  after: string
  before: string
  /** None ticked means every day. */
  weekdays: string[]
}

/** One friendly word for a raw state, as a row of the form. */
export interface StateWordDraft {
  key: number
  from: string
  to: string
}

export interface TileDraft {
  label: string
  entityId: string
  attribute: string
  /** A name from `TILE_ICONS`, an emoji, or empty for none. */
  icon: string
  /** Whether the icon and the value are tinted with `colour`. */
  tinted: boolean
  colour: string
  /** Whether it shows the time left rather than the value. */
  countdown: boolean
  /** How long a run takes, in minutes, when the entity's time is its start. Empty when it is its end. */
  countdownMinutes: string
  decimals: string
  /** Whether the unit is the form's own (`unit`, empty for none) rather than the entity's. */
  ownUnit: boolean
  unit: string
  states: StateWordDraft[]
  conditions: ConditionDraft[]
  /** Whether the tile shows on every display, now and on any added later. */
  allDisplays: boolean
  displays: string[]
}

export const CONDITION_TYPE_LABELS: Record<TileConditionType, string> = {
  state: 'State',
  numeric: 'Number range',
  time: 'Time',
}

export const WEEKDAY_LABELS: Record<(typeof WEEKDAYS)[number], string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
}

/** The words the editor uses for each named icon. */
export const TILE_ICON_LABELS: Record<TileIcon, string> = Object.fromEntries(
  Object.keys(TILE_ICON_COMPONENTS).map(name => [name, name[0]!.toUpperCase() + name.slice(1).replaceAll('-', ' ')]),
) as Record<TileIcon, string>

/** The tint a new tile starts with, when tinting is switched on: the wall's accent orange. */
export const DEFAULT_TILE_COLOUR = '#C67139'

let nextKey = 1
const key = () => nextKey++

export function newConditionDraft(type: TileConditionType): ConditionDraft {
  return { key: key(), type, entityId: '', attribute: '', is: '', not: '', above: '', below: '', after: '', before: '', weekdays: [] }
}

export function emptyTileDraft(): TileDraft {
  return {
    label: '',
    entityId: '',
    attribute: '',
    icon: '',
    tinted: false,
    colour: DEFAULT_TILE_COLOUR,
    countdown: false,
    countdownMinutes: '',
    decimals: '',
    ownUnit: false,
    unit: '',
    states: [],
    conditions: [],
    allDisplays: true,
    displays: [],
  }
}

const text = (value: number | undefined) => value === undefined ? '' : String(value)

function conditionDraftOf(condition: TileCondition): ConditionDraft {
  const draft = newConditionDraft(condition.type)
  if (condition.type === 'time') {
    return { ...draft, after: condition.after ?? '', before: condition.before ?? '', weekdays: [...(condition.weekdays ?? [])] }
  }
  draft.entityId = condition.entity_id ?? ''
  draft.attribute = condition.attribute ?? ''
  if (condition.type === 'state') return { ...draft, is: (condition.is ?? []).join(', '), not: (condition.not ?? []).join(', ') }
  return { ...draft, above: text(condition.above), below: text(condition.below) }
}

/** The form for a saved tile. */
export function tileDraftOf(tile: SavedTile): TileDraft {
  return {
    label: tile.label,
    entityId: tile.entity_id,
    attribute: tile.attribute ?? '',
    icon: tile.icon ?? '',
    tinted: tile.colour !== undefined,
    colour: tile.colour ?? DEFAULT_TILE_COLOUR,
    countdown: tile.countdown !== undefined,
    countdownMinutes: text(tile.countdown?.minutes),
    decimals: text(tile.decimals),
    ownUnit: tile.unit !== undefined,
    unit: tile.unit ?? '',
    states: Object.entries(tile.states ?? {}).map(([from, to]) => ({ key: key(), from, to })),
    conditions: tile.conditions.map(conditionDraftOf),
    allDisplays: tile.displays === null,
    displays: [...(tile.displays ?? [])],
  }
}

/** A number typed into the form: the number, or the text as it is when it is not one, so the schema says what is wrong with it. A number input's v-model may hand over a number. */
function numberOf(value: string | number): number | string | undefined {
  const trimmed = String(value).trim()
  if (trimmed === '') return undefined
  const number = Number(trimmed)
  return Number.isFinite(number) ? number : trimmed
}

const listOf = (value: string) => {
  const items = value.split(',').map(item => item.trim()).filter(item => item !== '')
  return items.length > 0 ? items : undefined
}

const optional = (value: string) => value.trim() === '' ? undefined : value.trim()

function conditionInputOf(draft: ConditionDraft): Record<string, unknown> {
  if (draft.type === 'time') {
    return { type: 'time', after: optional(draft.after), before: optional(draft.before), weekdays: draft.weekdays.length > 0 ? WEEKDAYS.filter(day => draft.weekdays.includes(day)) : undefined }
  }
  const common = { type: draft.type, entity_id: optional(draft.entityId), attribute: optional(draft.attribute) }
  if (draft.type === 'state') return { ...common, is: listOf(draft.is), not: listOf(draft.not) }
  return { ...common, above: numberOf(draft.above), below: numberOf(draft.below) }
}

/** Leaves out the keys whose value is undefined, as JSON would. */
function compact<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T
}

/** What the form sends to the server. Empty fields are left out, so they take their defaults. */
export function tileInputOf(draft: TileDraft): TileBodyInput {
  const states = draft.states.filter(row => row.from.trim() !== '' || row.to.trim() !== '')
  return compact({
    label: draft.label.trim(),
    entity_id: draft.entityId.trim(),
    attribute: optional(draft.attribute),
    icon: optional(draft.icon),
    colour: draft.tinted ? draft.colour : undefined,
    countdown: draft.countdown ? compact({ minutes: numberOf(draft.countdownMinutes) }) : undefined,
    // A countdown uses none of the three, and the form hides them.
    decimals: draft.countdown ? undefined : numberOf(draft.decimals),
    unit: draft.ownUnit && !draft.countdown ? draft.unit.trim() : undefined,
    states: states.length > 0 && !draft.countdown ? Object.fromEntries(states.map(row => [row.from.trim(), row.to.trim()])) : undefined,
    conditions: draft.conditions.map(condition => compact(conditionInputOf(condition))),
    displays: draft.allDisplays ? null : draft.displays,
  }) as TileBodyInput
}

/** What is wrong with the form, by field path (`label`, `conditions.1.above`, `states`…), with the server's own words. Empty when it can be saved. */
export function tileDraftErrors(draft: TileDraft): Record<string, string> {
  const errors: Record<string, string> = {}
  const parsed = tileBodySchema.safeParse(tileInputOf(draft))
  if (!parsed.success) {
    for (const issue of parsed.error.issues) errors[issue.path.join('.')] ??= issue.message
  }
  if (draft.countdown) return errors
  const froms = draft.states.map(row => row.from.trim()).filter(from => from !== '')
  if (new Set(froms).size !== froms.length) errors.states ??= 'lists a state twice'
  if (draft.states.some(row => (row.from.trim() === '') !== (row.to.trim() === ''))) errors.states ??= 'needs both a state and the words for it on each row'
  return errors
}

/** Whether two forms hold the same tile, so the editor can tell whether there is anything to save. */
export function sameTileDraft(a: TileDraft, b: TileDraft): boolean {
  return JSON.stringify(tileInputOf(a)) === JSON.stringify(tileInputOf(b))
}

/** The tile the form describes, as far as it can be drawn: what is not valid yet is drawn as if it were left out. */
function previewTileOf(draft: TileDraft): Tile {
  const input = tileInputOf(draft)
  const decimals = typeof input.decimals === 'number' && Number.isInteger(input.decimals) && input.decimals >= 0 && input.decimals <= 4 ? input.decimals : undefined
  return {
    id: 'preview',
    label: input.label || 'Label',
    entity_id: input.entity_id,
    attribute: input.attribute,
    icon: input.icon,
    colour: input.colour !== undefined && /^#[0-9a-fA-F]{6}$/.test(input.colour) ? input.colour : undefined,
    countdown: input.countdown && (tileBodySchema.shape.countdown.safeParse(input.countdown).data ?? {}),
    decimals,
    unit: input.unit,
    states: input.states,
    conditions: [],
  }
}

/** The preview card: the tile as the wall would draw it, at the middle size, with the reading from the last check (none before one), at `now`. */
export function previewTile(draft: TileDraft, reading: EntityReading | null, now: Date): ShownTile {
  const tile = previewTileOf(draft)
  const readings = reading ? { [tile.entity_id]: reading } : {}
  const icon = tile.icon === undefined ? null : isTileIcon(tile.icon) ? TILE_ICON_COMPONENTS[tile.icon] : tile.icon
  return { id: 'preview', label: tile.label, icon, colour: tile.colour ?? null, value: tileValueAt(tile, readings, now) }
}

/**
 * Whether the tile would show now, as far as the editor can tell: its time
 * conditions against the browser's clock in `timeZone`, and those on its own
 * entity against the last check. A condition on another entity can't be told,
 * and is taken to hold. `failing` is the condition that doesn't, or null when
 * it is the countdown, with nothing running. Null when the form's conditions are not valid yet.
 */
export function previewShowsNow(draft: TileDraft, check: TileCheck | null, now: Date, timeZone: string): { shows: boolean, failing: number | null } | null {
  const parsed = tileBodySchema.safeParse(tileInputOf(draft))
  if (!parsed.success) return null
  const tile = parsed.data
  const readings = check && check.entity_id === tile.entity_id ? { [tile.entity_id]: check.reading } : {}
  for (const [index, condition] of tile.conditions.entries()) {
    if (condition.type !== 'time' && (condition.entity_id ?? tile.entity_id) !== tile.entity_id) continue
    if (condition.type !== 'time' && !readings[tile.entity_id]) continue
    if (!conditionHolds(condition, tile, readings, now, timeZone)) return { shows: false, failing: index }
  }
  if (tile.countdown && readings[tile.entity_id] && !tileVisible({ ...tile, conditions: [] }, readings, now, timeZone)) return { shows: false, failing: null }
  return { shows: true, failing: null }
}

/** One line about a saved tile for its card in the list: the entity (and attribute), and how many conditions and displays. */
export function tileSummary(tile: SavedTile, displayNames: ReadonlyMap<string, string>): string[] {
  const parts = [tile.attribute ? `${tile.entity_id} · ${tile.attribute}` : tile.entity_id]
  if (tile.countdown) parts.push('Time left')
  parts.push(tile.conditions.length === 0 ? (tile.countdown ? 'Shows while it runs' : 'Always shows') : `${tile.conditions.length} ${tile.conditions.length === 1 ? 'condition' : 'conditions'}`)
  parts.push(tile.displays === null ? 'Every display' : tile.displays.map(id => displayNames.get(id) ?? id).join(', '))
  return parts
}

/** A few words for each condition, for the list: "Is not idle", "Below 5", "binary_sensor.door is on", "22:00–06:00 on Sat, Sun". */
export function conditionSummary(condition: TileCondition, tile: Pick<Tile, 'entity_id'>): string {
  if (condition.type === 'time') {
    const range = condition.after || condition.before ? `${condition.after ?? '00:00'}–${condition.before ?? '24:00'}` : 'All day'
    return condition.weekdays ? `${range} on ${condition.weekdays.map(day => WEEKDAY_LABELS[day]).join(', ')}` : range
  }
  const other = condition.entity_id !== undefined && condition.entity_id !== tile.entity_id ? condition.entity_id : null
  const what = [other, condition.attribute].filter(Boolean).join(' · ')
  const parts = condition.type === 'state'
    ? [condition.is && `is ${condition.is.join(' or ')}`, condition.not && `is not ${condition.not.join(' or ')}`]
    : [condition.above !== undefined && `above ${condition.above}`, condition.below !== undefined && `below ${condition.below}`]
  const words = parts.filter(Boolean).join(' and ')
  return what ? `${what} ${words}` : words[0]!.toUpperCase() + words.slice(1)
}
