import { z } from 'zod'
import { isSingleEmoji } from './emoji'
import { WEEKDAYS, weekdayOf } from './schedule-windows'
import type { Weekday } from './schedule-windows'
import { OVERLAY_SIZES } from './sizes'
import { wallTimeOf } from './zoned-time'

// Home Assistant entity tiles (issue 73): small cards on the wall, each showing
// one entity's state, so the wall is the house's glance screen as well as its
// calendar. The tiles are set up on the settings page (the Layouts tab) and kept
// in the database; the server reads their entities and sends each display its
// tiles with the latest readings (`tiles.updated`), and the `tiles` layout
// component draws them.
//
// A tile shows only while every one of its `conditions` holds: a state that is
// (or is not) one of a list, a number above or below a threshold, or the wall's
// clock inside a time range on certain weekdays. The state and number checks can
// read another entity than the tile's own. The checks run on the display, from
// the readings and the wall's clock, so a time range starts and ends on time
// without the server sending anything.
//
// Pure: no I/O, no Vue, so the server, the display and the tests share it.

/**
 * The icons a tile can name, as well as any single emoji. Each is drawn from the
 * app's icon set (lucide) by the display (`app/utils/tiles.ts`). A short list
 * of what a house shows, so the page does not carry every icon there is.
 */
export const TILE_ICONS = [
  'battery', 'bell', 'bike', 'car', 'cloud-rain', 'coffee', 'door-open', 'droplets', 'fan', 'flame',
  'gauge', 'home', 'leaf', 'lightbulb', 'lock', 'lock-open', 'mail', 'moon', 'music', 'package',
  'plug', 'power', 'recycle', 'shirt', 'shopping-cart', 'snowflake', 'sun', 'thermometer', 'trash',
  'tv', 'umbrella', 'washing-machine', 'wifi', 'wind', 'zap',
] as const
export type TileIcon = (typeof TILE_ICONS)[number]

/** Whether `icon` is one of `TILE_ICONS` rather than an emoji. */
export const isTileIcon = (icon: string): icon is TileIcon => (TILE_ICONS as readonly string[]).includes(icon)

/** The most conditions one tile may have. */
export const MAX_TILE_CONDITIONS = 8
/** The most tiles there may be. */
export const MAX_TILES = 48
/** The longest a tile's label may be. */
export const MAX_TILE_LABEL = 40
/** The most decimal places a number may be shown with. */
export const MAX_TILE_DECIMALS = 4

/** The longest a countdown's run may be, in minutes: two days. */
export const MAX_COUNTDOWN_MINUTES = 2880

/** A Home Assistant entity id, such as `sensor.outside_temperature`. */
export const entityIdSchema = z.string().regex(/^[a-z][a-z0-9_]*\.[a-z0-9_]+$/, 'must be an entity id like "sensor.outside_temperature"')

/** The name of an entity attribute, such as `media_title`. */
const attributeSchema = z.string().regex(/^[A-Za-z0-9_]+$/, 'must be an attribute name like "media_title"')

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a 24-hour time like "22:30"')

/** States to compare with. A number or true/false written bare in YAML is taken as the text Home Assistant would write for it. */
const stateList = z.array(z.union([z.string().min(1, 'must not be empty'), z.number().finite(), z.boolean()]).transform(String)).min(1, 'must list at least one state')

/**
 * The tile shows only while the entity's state (or `attribute`) is one of `is`,
 * and none of `not`. At least one of the two. States are compared as Home
 * Assistant writes them, so `off` is not `Off`. `entity_id` reads another entity
 * than the tile's own.
 */
const stateCondition = z.strictObject({
  type: z.literal('state'),
  entity_id: entityIdSchema.optional(),
  attribute: attributeSchema.optional(),
  is: stateList.optional(),
  not: stateList.optional(),
}).refine(value => value.is !== undefined || value.not !== undefined, { message: 'must have "is" or "not" (or both): the states to show on, or to hide on' })

/**
 * The tile shows only while the entity's state (or `attribute`) is a number
 * above `above` and below `below`, both strictly. At least one of the two. A
 * state that is not a number (`unavailable`, `unknown`) fails it.
 */
const numericCondition = z.strictObject({
  type: z.literal('numeric'),
  entity_id: entityIdSchema.optional(),
  attribute: attributeSchema.optional(),
  above: z.number().finite().optional(),
  below: z.number().finite().optional(),
}).refine(value => value.above !== undefined || value.below !== undefined, { message: 'must have "above" or "below" (or both)' })
  .refine(value => value.above === undefined || value.below === undefined || value.above < value.below, { message: '"above" must be less than "below"', path: ['above'] })

/**
 * The tile shows only while the wall's clock is from `after` up to (not
 * including) `before`, on one of `weekdays`. Any of the three may be left out:
 * no `after` is from midnight, no `before` is to midnight, no `weekdays` is
 * every day. An `after` later than `before` runs over midnight (`22:00` to
 * `06:00`), and the weekday is the one it is now, so a range over midnight on
 * `fri` covers Friday's evening and Friday's early morning, not Saturday's.
 */
const timeCondition = z.strictObject({
  type: z.literal('time'),
  after: time.optional(),
  before: time.optional(),
  weekdays: z.array(z.enum(WEEKDAYS, { error: `must be one of ${WEEKDAYS.join(', ')}` })).min(1, 'must list at least one weekday (or leave weekdays out for every day)').optional(),
}).refine(value => value.after !== undefined || value.before !== undefined || value.weekdays !== undefined, { message: 'must have "after", "before" or "weekdays"' })
  .refine(value => value.after === undefined || value.after !== value.before, { message: '"after" and "before" must differ', path: ['before'] })

export const tileConditionSchema = z.discriminatedUnion('type', [stateCondition, numericCondition, timeCondition], { error: 'type must be "state", "numeric" or "time"' })
export type TileCondition = z.output<typeof tileConditionSchema>
export type StateCondition = z.output<typeof stateCondition>
export type NumericCondition = z.output<typeof numericCondition>
export type TimeCondition = z.output<typeof timeCondition>

/**
 * A bar along the bottom of the tile, filled by how far a number is from `min`
 * to `max`: an extra, quiet reading, such as the solar power now under the
 * energy made today. The number is the state (or `attribute`) of `entity_id`,
 * or of the tile's own entity when that is left out. It is empty at `min` and
 * below, and full at `max` and above.
 */
const tileUnderlineSchema = z.strictObject({
  entity_id: entityIdSchema.optional(),
  attribute: attributeSchema.optional(),
  min: z.number({ error: 'must be a number' }).finite(),
  max: z.number({ error: 'must be a number' }).finite(),
}).refine(value => value.min < value.max, { message: 'must be more than the minimum', path: ['max'] })

/**
 * A second, smaller line under the value, such as the artist under the song a
 * speaker is playing: the state (or `attribute`) of `entity_id`, or an
 * `attribute` of the tile's own entity when that is left out.
 */
const tileDetailSchema = z.strictObject({
  entity_id: entityIdSchema.optional(),
  attribute: attributeSchema.optional(),
}).refine(value => value.entity_id !== undefined || value.attribute !== undefined, { message: 'must have "attribute" or "entity_id" (or both)' })

/** The parts of a tile's text that can be styled one by one: its label, its value, the unit after the value, and its second line. */
export const TILE_TEXT_PARTS = ['label', 'value', 'unit', 'detail'] as const
export type TileTextPart = (typeof TILE_TEXT_PARTS)[number]

/** How heavy a part of a tile's text can be made. */
export const TILE_TEXT_WEIGHTS = ['regular', 'bold'] as const
export type TileTextWeight = (typeof TILE_TEXT_WEIGHTS)[number]

/**
 * How one part of a tile's text is drawn: its size against its usual one (`m`),
 * its weight (the tile's design when left out), and whether it is dimmed. The
 * unit's size goes with the value's, so its own is on top of that.
 */
const tileTextStyleSchema = z.strictObject({
  size: z.enum(OVERLAY_SIZES, { error: `must be one of ${OVERLAY_SIZES.join(', ')}` }).optional(),
  weight: z.enum(TILE_TEXT_WEIGHTS, { error: `must be ${TILE_TEXT_WEIGHTS.join(' or ')}` }).optional(),
  dimmed: z.boolean({ error: 'must be true or false' }).optional(),
})
export type TileTextStyle = z.output<typeof tileTextStyleSchema>

const tileTextStylesSchema = z.strictObject({
  label: tileTextStyleSchema.optional(),
  value: tileTextStyleSchema.optional(),
  unit: tileTextStyleSchema.optional(),
  detail: tileTextStyleSchema.optional(),
} satisfies Record<TileTextPart, unknown>)
export type TileTextStyles = z.output<typeof tileTextStylesSchema>

/** What one tile looks like and when it shows, as the display draws it. Everything but the entity and the label has a default. */
export const tileSchema = z.strictObject({
  /** Unique among the tiles. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'must be lowercase letters, digits and hyphens, starting with a letter or digit'),
  label: z.string().trim().min(1, 'must not be empty').max(MAX_TILE_LABEL, `must be at most ${MAX_TILE_LABEL} characters`),
  entity_id: entityIdSchema,
  /** Show this attribute of the entity in place of its state, such as a media player's `media_title`. */
  attribute: attributeSchema.optional(),
  /** One emoji, or the name of one of `TILE_ICONS`. None when left out. */
  icon: z.string().refine(value => isTileIcon(value) || isSingleEmoji(value), `must be a single emoji or one of ${TILE_ICONS.join(', ')}`).optional(),
  /** The tint of the icon and the value. The theme's text colour when left out. */
  colour: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour like "#C67139"').optional(),
  /** Round a number to this many decimal places. A state that is not a number is shown as it is. Left out, a number is shown as Home Assistant has it. */
  decimals: z.number().int().min(0).max(MAX_TILE_DECIMALS).optional(),
  /** The unit after the value. Left out, the entity's `unit_of_measurement` (for its state, not an attribute); an empty string shows none. */
  unit: z.string().max(12, 'must be at most 12 characters').optional(),
  /** Friendly words for raw states, such as `on: Running`. A state that is not listed is shown as it is. */
  states: z.record(z.string().min(1, 'must not be an empty state'), z.string().min(1, 'must not be empty').max(MAX_TILE_LABEL, `must be at most ${MAX_TILE_LABEL} characters`)).optional(),
  /**
   * Show the time left until what the entity says ends, such as the washing
   * machine, in place of its value. The entity is a `timer.*` helper, or its
   * state (or `attribute`) is a time: when it ends or, with `minutes`, when it
   * started, that many minutes before it ends. The tile then shows only while
   * there is time left (or the timer is paused), and `decimals`, `unit` and
   * `states` are not used.
   */
  countdown: z.strictObject({
    minutes: z.number().int().min(1).max(MAX_COUNTDOWN_MINUTES).optional(),
  }).optional(),
  detail: tileDetailSchema.optional(),
  underline: tileUnderlineSchema.optional(),
  /** How each part of the text is drawn, in every layout. A part that is left out is drawn as designed. */
  text_styles: tileTextStylesSchema.optional(),
  /** Every one must hold for the tile to show. None: it always shows. */
  conditions: z.array(tileConditionSchema).max(MAX_TILE_CONDITIONS, `must have at most ${MAX_TILE_CONDITIONS} conditions`).default([]),
})
export type Tile = z.output<typeof tileSchema>
export type TileInput = z.input<typeof tileSchema>

/** A display id, as the config's `displays` have them. */
const displayIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'must be a display id')

/**
 * What the settings page sends to make or change a tile: everything the display
 * draws but the id (which the server gives a new tile and keeps), and which
 * displays it shows on, `null` for every display. Strict, so a typo is refused.
 */
export const tileBodySchema = tileSchema.omit({ id: true }).extend({
  displays: z.array(displayIdSchema).min(1, 'must list at least one display (or be null for every display)').nullable().default(null),
})
export type TileBody = z.output<typeof tileBodySchema>
export type TileBodyInput = z.input<typeof tileBodySchema>

/** A tile as the server stores it and `/api/tiles` serves it, in the order the tiles are drawn. */
export const savedTileSchema = tileBodySchema.extend({
  id: tileSchema.shape.id,
  /** ISO 8601 instants. */
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
})
export type SavedTile = z.output<typeof savedTileSchema>

/** The tile a display is sent for a saved one: what it draws, without which displays it is for or when it was saved. */
export function wallTileOf(saved: SavedTile | (TileBody & { id: string })): Tile {
  const { displays: _displays, created_at: _created, updated_at: _updated, ...tile } = saved as SavedTile
  return tile
}

/** Whether a saved tile shows on `displayId`. */
export const tileShowsOn = (tile: Pick<TileBody, 'displays'>, displayId: string): boolean => tile.displays === null || tile.displays.includes(displayId)

/** What `GET /api/tiles` answers: the tiles in order, the server's last reading of each entity they read, whether Home Assistant is set up to read them, and the displays a tile can show on. */
export interface TilesResponse {
  tiles: SavedTile[]
  /** By entity id, cut down to what the tiles use, as the displays are sent them. None for an entity not read yet. */
  readings: Record<string, EntityReading>
  /** For each tile a layout's Tiles pane chose, the names of those layouts. A tile no layout chose has no entry (every pane that shows all tiles still draws it). */
  chosen_by: Record<string, string[]>
  /** False when the config has no `homeassistant` block: the tiles are kept, but nothing reads them. */
  homeassistant: boolean
  displays: { id: string, name: string }[]
}

/** The body of `PUT /api/tiles`: every tile's id, in the new order. */
export const tileOrderSchema = z.strictObject({
  ids: z.array(z.string()).max(MAX_TILES, `must list at most ${MAX_TILES} tiles`),
})

/** The body of `POST /api/tiles/check`: an entity to read now, and the attribute to show of it, if any. */
export const tileCheckSchema = z.strictObject({
  entity_id: entityIdSchema,
  attribute: attributeSchema.optional(),
})
export type TileCheckInput = z.input<typeof tileCheckSchema>

/**
 * What `POST /api/tiles/check` answers, for the editor's preview: the entity's
 * reading (with the one attribute asked for), its friendly name, and the names,
 * without values, of its other attributes that hold a plain value, to choose from.
 */
export interface TileCheck {
  entity_id: string
  name: string | null
  reading: EntityReading
  attributes: string[]
}

/** A value Home Assistant gave for an attribute that a tile reads: only plain values are kept. */
export type ReadingValue = string | number | boolean | null

/**
 * What the server last read of one entity, cut down to what the tiles use: its
 * state, its unit, and the attributes a tile or a condition names (an entity's
 * other attributes can be large, and some, like a media player's picture,
 * carry a token).
 */
export const entityReadingSchema = z.object({
  state: z.string(),
  /** The entity's `unit_of_measurement`, or null for none. */
  unit: z.string().nullable(),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  /** The server has not been able to read it again for a while (15 minutes), so this is its last known reading. */
  stale: z.boolean(),
})
export type EntityReading = z.output<typeof entityReadingSchema>

/** What `tiles.updated` carries: a display's tiles in order, and the readings of every entity they read, by entity id. An entity not read yet has no entry. */
export const wallTilesSchema = z.object({
  tiles: z.array(tileSchema),
  readings: z.record(z.string(), entityReadingSchema),
})
export type WallTiles = z.output<typeof wallTilesSchema>

/** No tiles: a display with none set up, and before the server has said. */
export const NO_TILES: WallTiles = Object.freeze({ tiles: [], readings: {} }) as WallTiles

/** The states Home Assistant uses for "no value". */
const NO_VALUE_STATES = new Set(['unavailable', 'unknown', ''])

/** Every entity a tile reads: its own, then the ones its second line, its underline and its conditions name, without repeats. */
export function tileEntities(tile: TileReads): string[] {
  return [...new Set(tileReads(tile).map(([entityId]) => entityId))]
}

/**
 * The attribute that holds the time a countdown goes by, or undefined for the
 * entity's state: the tile's own, else the end of a `timer.*` helper, or the
 * epoch seconds of an `input_datetime`, whose state has no time zone.
 */
export function countdownAttribute(tile: Pick<Tile, 'entity_id' | 'attribute'>): string | undefined {
  if (tile.attribute !== undefined) return tile.attribute
  if (tile.entity_id.startsWith('timer.')) return 'finishes_at'
  return tile.entity_id.startsWith('input_datetime.') ? 'timestamp' : undefined
}

/** The parts of a tile that say what it reads. */
type TileReads = Pick<Tile, 'entity_id' | 'attribute' | 'countdown' | 'detail' | 'underline' | 'conditions'>

/** Everything a tile reads, as an entity id and its attribute (undefined for the state): its value, its second line, its underline, then its conditions. */
function tileReads(tile: TileReads): [entityId: string, attribute: string | undefined][] {
  const reads: [string, string | undefined][] = [[tile.entity_id, tile.attribute]]
  if (tile.countdown) reads.push([tile.entity_id, countdownAttribute(tile)])
  if (tile.detail) reads.push([tile.detail.entity_id ?? tile.entity_id, tile.detail.attribute])
  if (tile.underline) reads.push([tile.underline.entity_id ?? tile.entity_id, tile.underline.attribute])
  for (const condition of tile.conditions) {
    if (condition.type !== 'time') reads.push([condition.entity_id ?? tile.entity_id, condition.attribute])
  }
  return reads
}

/** The attributes of each entity that the tiles read, by entity id. */
export function tileAttributes(tiles: readonly TileReads[]): Map<string, Set<string>> {
  const wanted = new Map<string, Set<string>>()
  for (const [entityId, attribute] of tiles.flatMap(tileReads)) {
    const set = wanted.get(entityId) ?? new Set<string>()
    if (attribute !== undefined) set.add(attribute)
    wanted.set(entityId, set)
  }
  return wanted
}

/**
 * The reading of an entity state object from Home Assistant (REST or
 * WebSocket), keeping only `attributes` of its attributes, or null for one that
 * is not a state object. A value that is not plain (a list, an object) is left
 * out.
 */
export function readingOf(raw: unknown, attributes: ReadonlySet<string>, stale = false): EntityReading | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { state, attributes: all } = raw as { state?: unknown, attributes?: unknown }
  if (typeof state !== 'string') return null
  const source = typeof all === 'object' && all !== null ? all as Record<string, unknown> : {}
  const kept: Record<string, ReadingValue> = {}
  for (const name of attributes) {
    const value = source[name]
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) kept[name] = value
  }
  const unit = source.unit_of_measurement
  return { state, unit: typeof unit === 'string' && unit !== '' ? unit : null, attributes: kept, stale }
}

/** The raw value a tile or a condition reads: the entity's state, or one attribute as text. Null when the entity is not read yet, or the attribute is missing. */
function rawValue(readings: WallTiles['readings'], entityId: string, attribute: string | undefined): string | null {
  const reading = readings[entityId]
  if (!reading) return null
  if (attribute === undefined) return reading.state
  const value = reading.attributes[attribute]
  return value === undefined || value === null ? null : String(value)
}

/** The value as a number, or null when it is not one. */
function numberOf(value: string | null): number | null {
  if (value === null || value.trim() === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

/** Minutes since midnight of an `HH:MM` time. */
function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
}

/** Whether the wall's clock is inside a time condition's range now. */
export function timeConditionHolds(condition: Pick<TimeCondition, 'after' | 'before' | 'weekdays'>, now: Date, timeZone: string): boolean {
  const wall = wallTimeOf(now, timeZone)
  if (condition.weekdays) {
    const weekday: Weekday = weekdayOf({ year: wall.year, month: wall.month, day: wall.day })
    if (!condition.weekdays.includes(weekday)) return false
  }
  const minute = wall.hour * 60 + wall.minute
  const from = condition.after === undefined ? 0 : minutesOf(condition.after)
  const to = condition.before === undefined ? 24 * 60 : minutesOf(condition.before)
  // A range that ends before it starts runs over midnight.
  return from < to ? minute >= from && minute < to : minute >= from || minute < to
}

/** Whether one condition holds for a tile now. */
export function conditionHolds(condition: TileCondition, tile: Pick<Tile, 'entity_id'>, readings: WallTiles['readings'], now: Date, timeZone: string): boolean {
  if (condition.type === 'time') return timeConditionHolds(condition, now, timeZone)
  const value = rawValue(readings, condition.entity_id ?? tile.entity_id, condition.attribute)
  if (condition.type === 'state') {
    // An entity not read yet has no state to compare: it is in no list, so `not` holds and `is` does not.
    if (condition.is && (value === null || !condition.is.includes(value))) return false
    if (condition.not && value !== null && condition.not.includes(value)) return false
    return true
  }
  const number = numberOf(value)
  if (number === null) return false
  if (condition.above !== undefined && !(number > condition.above)) return false
  if (condition.below !== undefined && !(number < condition.below)) return false
  return true
}

/** Whether a tile shows now: every condition holds (a tile with none always shows), and a countdown has something to count. */
export function tileVisible(tile: Pick<Tile, 'entity_id' | 'attribute' | 'countdown' | 'conditions'>, readings: WallTiles['readings'], now: Date, timeZone: string): boolean {
  if (tile.countdown && !countdownValue(tile, readings, now).known) return false
  return tile.conditions.every(condition => conditionHolds(condition, tile, readings, now, timeZone))
}

/** What a tile says: its value as text, the unit after it (or null), and whether the reading is stale. */
export interface TileValue {
  /** The value to show: a friendly word from `states`, a number rounded to `decimals`, the raw state, or a dash for none. */
  text: string
  unit: string | null
  /** The entity has not been read for a while, so the value is its last known one. */
  stale: boolean
  /** Whether there is a value at all (an entity not read yet, `unavailable` or `unknown` has none, unless `states` names it). */
  known: boolean
}

/** The dash a tile shows for no value. */
export const NO_VALUE = '–'

/** How a tile's value reads, from the latest readings. */
export function tileValue(tile: Pick<Tile, 'entity_id' | 'attribute' | 'decimals' | 'unit' | 'states'>, readings: WallTiles['readings']): TileValue {
  const reading = readings[tile.entity_id]
  const stale = reading?.stale ?? false
  const value = rawValue(readings, tile.entity_id, tile.attribute)
  const unitOf = () => tile.unit !== undefined ? (tile.unit === '' ? null : tile.unit) : tile.attribute === undefined ? reading?.unit ?? null : null
  if (value !== null && tile.states && Object.hasOwn(tile.states, value)) {
    return { text: tile.states[value]!, unit: null, stale, known: true }
  }
  if (value === null || NO_VALUE_STATES.has(value)) return { text: NO_VALUE, unit: null, stale, known: false }
  const number = numberOf(value)
  if (number !== null && tile.decimals !== undefined) {
    return { text: formatNumber(number, tile.decimals), unit: unitOf(), stale, known: true }
  }
  return { text: value, unit: number === null && tile.unit === undefined ? null : unitOf(), stale, known: true }
}

/** What a tile says at `now`: the time left for a countdown, otherwise its value. */
export function tileValueAt(tile: Pick<Tile, 'entity_id' | 'attribute' | 'countdown' | 'decimals' | 'unit' | 'states'>, readings: WallTiles['readings'], now: Date): TileValue {
  return tile.countdown ? countdownValue(tile, readings, now) : tileValue(tile, readings)
}

/** A tile's second line as it is drawn, and whether its reading is stale. */
export interface TileDetail {
  text: string
  stale: boolean
}

/** What a tile's second line says, or null for a tile without one, or with nothing to say (an entity not read yet, a missing attribute, or `unavailable`). */
export function tileDetail(tile: Pick<Tile, 'entity_id' | 'detail'>, readings: WallTiles['readings']): TileDetail | null {
  if (!tile.detail) return null
  const { entity_id: entityId = tile.entity_id, attribute } = tile.detail
  const value = rawValue(readings, entityId, attribute)?.trim() ?? ''
  if (NO_VALUE_STATES.has(value)) return null
  const reading = readings[entityId]
  const unit = attribute === undefined ? reading?.unit : null
  return { text: unit ? `${value} ${unit}` : value, stale: reading?.stale ?? false }
}

/** A tile's underline as it is drawn: how much of it is filled, from 0 to 1, and whether its reading is stale. */
export interface TileUnderline {
  fill: number
  stale: boolean
}

/** How full a tile's underline is, or null for a tile without one, or with no number to draw (an entity not read yet, or `unavailable`). */
export function tileUnderline(tile: Pick<Tile, 'entity_id' | 'underline'>, readings: WallTiles['readings']): TileUnderline | null {
  if (!tile.underline) return null
  const { entity_id: entityId = tile.entity_id, attribute, min, max } = tile.underline
  const number = numberOf(rawValue(readings, entityId, attribute))
  if (number === null) return null
  return { fill: Math.min(1, Math.max(0, (number - min) / (max - min))), stale: readings[entityId]?.stale ?? false }
}

/** An ISO 8601 date and time with an offset. Without one it would be read in the browser's zone, which means nothing here. */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i

/** The least number read as epoch seconds (September 2001), so an `input_datetime` with no date, whose timestamp is seconds since midnight, is not a time. */
const MIN_EPOCH_SECONDS = 1e9

/** The time a value stands for in epoch milliseconds, or null when it is not one. */
function timeOf(value: string | null): number | null {
  const number = numberOf(value)
  if (number !== null) return number >= MIN_EPOCH_SECONDS ? number * 1000 : null
  if (value === null || !ISO_WITH_OFFSET.test(value.trim())) return null
  const ms = Date.parse(value.trim())
  return Number.isNaN(ms) ? null : ms
}

/** How a countdown reads: the time left, "Paused" for a paused timer, or a dash (and not `known`) when nothing is running. */
function countdownValue(tile: Pick<Tile, 'entity_id' | 'attribute' | 'countdown'>, readings: WallTiles['readings'], now: Date): TileValue {
  const reading = readings[tile.entity_id]
  const stale = reading?.stale ?? false
  if (tile.attribute === undefined && tile.entity_id.startsWith('timer.') && reading?.state === 'paused') {
    return { text: 'Paused', unit: null, stale, known: true }
  }
  const time = timeOf(rawValue(readings, tile.entity_id, countdownAttribute(tile)))
  const minutes = tile.countdown?.minutes
  // A start still to come has not started: a wrong clock, or a delayed start, whose run is not under way.
  const left = time === null || (minutes !== undefined && time - now.getTime() > CLOCK_SLACK_MS) ? 0 : time + (minutes ?? 0) * 60_000 - now.getTime()
  if (left <= 0) return { text: NO_VALUE, unit: null, stale, known: false }
  return { text: formatTimeLeft(left), unit: null, stale, known: true }
}

/** How far Home Assistant's clock may be ahead of the wall's before a start counts as still to come. */
const CLOCK_SLACK_MS = 60_000

/** The time left in whole minutes, rounded up so it never says 0 while there is some: `42 min`, `1 h 5 min`, `2 h`. */
export function formatTimeLeft(ms: number): string {
  const total = Math.ceil(ms / 60_000)
  const hours = Math.floor(total / 60)
  const minutes = total % 60
  return [hours > 0 && `${hours} h`, (minutes > 0 || hours === 0) && `${minutes} min`].filter(Boolean).join(' ')
}

/** A number with exactly `decimals` places, with a true minus sign, and never `-0`. */
export function formatNumber(value: number, decimals: number): string {
  const text = value.toFixed(decimals)
  // `-0.0` and the like are no colder than zero.
  const negative = text.startsWith('-') && Number(text) !== 0
  return negative ? `−${text.slice(1)}` : text.replace(/^-/, '')
}
