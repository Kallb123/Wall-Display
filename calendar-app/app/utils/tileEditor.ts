import { TILE_ICON_COMPONENTS, shownTile } from './tiles'
import type { ShownTile } from './tiles'
import type { OverlaySize } from '../../shared/sizes'
import { WEEKDAYS } from '../../shared/schedule-windows'
import { TILE_TEXT_PARTS, conditionHolds, tileBodySchema, tileVisible } from '../../shared/tiles'
import type { EntityReading, SavedTile, Tile, TileBodyInput, TileCheck, TileCondition, TileIcon, TileTextPart, TileTextStyle, TileTextStyles, TileTextWeight, WallTiles } from '../../shared/tiles'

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

/** How one part of the text is drawn, as the form holds it. An empty weight is the tile's design. */
export interface TextStyleDraft {
  size: OverlaySize
  weight: TileTextWeight | ''
  dimmed: boolean
}

export interface TileDraft {
  label: string
  entityId: string
  attribute: string
  /** What the second line shows: an entity (empty for the tile's own) and an attribute of it. Both empty for no second line. */
  detailEntityId: string
  detailAttribute: string
  /** A name from `TILE_ICONS`, an emoji, or empty for none. */
  icon: string
  /** Whether the icon and the value are tinted with `colour`. */
  tinted: boolean
  colour: string
  /** How each part of the text is drawn. */
  textStyles: Record<TileTextPart, TextStyleDraft>
  /** Whether it has a bar along its bottom, filled by a number between the two bounds. */
  underline: boolean
  /** The entity the bar follows, or empty for the tile's own. */
  underlineEntityId: string
  underlineAttribute: string
  underlineMin: string
  underlineMax: string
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
    detailEntityId: '',
    detailAttribute: '',
    icon: '',
    tinted: false,
    colour: DEFAULT_TILE_COLOUR,
    textStyles: textStyleDraftsOf(undefined),
    ...underlineDraftOf(undefined),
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

/** The form's fields for a tile's second line. */
const detailDraftOf = (detail: Tile['detail']) => ({ detailEntityId: detail?.entity_id ?? '', detailAttribute: detail?.attribute ?? '' })

/** The words the editor uses for each part of a tile's text. */
export const TEXT_PART_LABELS: Record<TileTextPart, string> = {
  label: 'Label',
  value: 'Value',
  unit: 'Unit',
  detail: 'Second line',
}

/** The words the editor uses for each weight, the design's own first. */
export const TEXT_WEIGHT_LABELS: Record<TileTextWeight | '', string> = {
  '': 'Standard',
  'regular': 'Regular',
  'bold': 'Bold',
}

const textStyleDraftOf = (style: TileTextStyle = {}): TextStyleDraft => ({ size: style.size ?? 'm', weight: style.weight ?? '', dimmed: style.dimmed ?? false })

/** The form's fields for how a tile's text is drawn. */
const textStyleDraftsOf = (styles: TileTextStyles = {}): Record<TileTextPart, TextStyleDraft> =>
  Object.fromEntries(TILE_TEXT_PARTS.map(part => [part, textStyleDraftOf(styles[part])])) as Record<TileTextPart, TextStyleDraft>

/** The form's fields for a tile's underline. A new one starts at a minimum of 0, as most things measured do. */
function underlineDraftOf(underline: Tile['underline']) {
  return {
    underline: underline !== undefined,
    underlineEntityId: underline?.entity_id ?? '',
    underlineAttribute: underline?.attribute ?? '',
    underlineMin: text(underline?.min ?? 0),
    underlineMax: text(underline?.max),
  }
}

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
    ...detailDraftOf(tile.detail),
    icon: tile.icon ?? '',
    tinted: tile.colour !== undefined,
    colour: tile.colour ?? DEFAULT_TILE_COLOUR,
    textStyles: textStyleDraftsOf(tile.text_styles),
    ...underlineDraftOf(tile.underline),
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

/** The text styles to send: only what differs from the design, or undefined when nothing does. */
function textStylesInputOf(draft: TileDraft): TileTextStyles | undefined {
  const styles = TILE_TEXT_PARTS.flatMap((part) => {
    const { size, weight, dimmed } = draft.textStyles[part]
    const style = compact({ size: size === 'm' ? undefined : size, weight: weight || undefined, dimmed: dimmed || undefined })
    return Object.keys(style).length > 0 ? [[part, style] as const] : []
  })
  return styles.length > 0 ? Object.fromEntries(styles) : undefined
}

/** The second line to send, or undefined when neither of its boxes is filled in. */
function detailInputOf(draft: TileDraft): Record<string, unknown> | undefined {
  const detail = compact({ entity_id: optional(draft.detailEntityId), attribute: optional(draft.detailAttribute) })
  return Object.keys(detail).length > 0 ? detail : undefined
}

function underlineInputOf(draft: TileDraft): Record<string, unknown> {
  return compact({
    entity_id: optional(draft.underlineEntityId),
    attribute: optional(draft.underlineAttribute),
    min: numberOf(draft.underlineMin),
    max: numberOf(draft.underlineMax),
  })
}

/** What the form sends to the server. Empty fields are left out, so they take their defaults. */
export function tileInputOf(draft: TileDraft): TileBodyInput {
  const states = draft.states.filter(row => row.from.trim() !== '' || row.to.trim() !== '')
  return compact({
    label: draft.label.trim(),
    entity_id: draft.entityId.trim(),
    attribute: optional(draft.attribute),
    detail: detailInputOf(draft),
    icon: optional(draft.icon),
    colour: draft.tinted ? draft.colour : undefined,
    text_styles: textStylesInputOf(draft),
    underline: draft.underline ? underlineInputOf(draft) : undefined,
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
    detail: tileBodySchema.shape.detail.safeParse(input.detail).data,
    text_styles: input.text_styles,
    underline: tileBodySchema.shape.underline.safeParse(input.underline).data,
    conditions: [],
  }
}

/** The preview card: the tile as the wall would draw it, at the middle size, with what has been read of its entities, at `now`. */
export function previewTile(draft: TileDraft, readings: WallTiles['readings'], now: Date): ShownTile {
  return shownTile(previewTileOf(draft), readings, now)
}

/** What a form's second line reads, or null when it has none. */
export function detailReadOf(draft: TileDraft): { entityId: string, attribute: string } | null {
  if (!detailInputOf(draft)) return null
  return { entityId: draft.detailEntityId.trim() || draft.entityId.trim(), attribute: draft.detailAttribute }
}

/** The entity a form's underline follows: the one it names, or the tile's own. */
export const underlineEntityOf = (draft: TileDraft): string => draft.underlineEntityId.trim() || draft.entityId.trim()

/** The readings the last checks gave, by entity id. Two of one entity are put together, as each check reads only the attribute it asked for. */
export function readingsOfChecks(checks: readonly (TileCheck | null)[]): Record<string, EntityReading> {
  const readings: Record<string, EntityReading> = {}
  for (const check of checks) {
    if (!check) continue
    readings[check.entity_id] = { ...check.reading, attributes: { ...readings[check.entity_id]?.attributes, ...check.reading.attributes } }
  }
  return readings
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
  if (tile.detail) parts.push(`Second line: ${[tile.detail.entity_id ?? tile.entity_id, tile.detail.attribute].filter(Boolean).join(' · ')}`)
  if (tile.underline) parts.push(`Underline: ${[tile.underline.entity_id ?? tile.entity_id, tile.underline.attribute].filter(Boolean).join(' · ')}`)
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
