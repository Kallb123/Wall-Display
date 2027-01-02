import { DEFAULT_DAY_GRID, DEFAULT_PANE_OPTIONS, DEFAULT_STAR_GRID, LAYER_COLUMNS, LAYER_ROWS, LAYOUT_COMPONENTS, MAX_LAYOUT_LAYERS, MAX_DAY_GRID_COLUMNS, MAX_DAY_GRID_ROWS, MAX_LAYOUT_PANES_PER_ROW, MAX_LAYOUT_ROWS, MAX_LAYOUT_SIZE, MAX_PANEL_DAYS, MAX_STAR_GRID_COLUMNS, MAX_STAR_GRID_ROWS, MAX_WEEK_DAYS, MIN_DAY_GRID_COLUMNS, MIN_DAY_GRID_ROWS, MIN_LAYOUT_SIZE, MIN_PANEL_DAYS, MIN_STAR_GRID_COLUMNS, MIN_STAR_GRID_ROWS, MIN_WEEK_DAYS, PANE_CARD_STYLE_KEYS, PANE_CORNERS, PANE_OPTIONS, PANE_SIZES, TILES_COMPONENTS, customLayoutInputSchema, isTilesComponent, tilesOverlap, transposeArrangement } from '../../shared/layouts'
import { PHOTO_SOURCE_NAMES } from '../../shared/photos'
import { isStyledComponent } from '../../shared/styles'
import type { PaneStyle } from '../../shared/styles'
import type { PhotoFeedChoice } from '../../shared/settings'
import type { CardStyle, CustomLayout, CustomLayoutInput, DayGrid, DayGridStart, LayoutArrangement, LayoutComponent, LayoutLayer, LayoutPane, LayoutRow, LayoutTile, OverlayCorner, OverlaySize, PaneCardStyleKey, PaneCornerKey, PaneOptionKey, PaneSizeKey, PaneTileStyle, StarGrid, TilesComponent, PaneOptions, ResolvedPaneOptions, TimeAnimation } from '../../shared/layouts'
import { sameJson } from '../../shared/same-json'
import { OVERLAY_SIZE_SCALES } from './photoOverlay'

// What the layout editor does to the layout it is editing (architecture §7.6,
// PR 5.17): turning a component on or off, moving a pane, making a pane or a
// row bigger or smaller. Each is a pure function from one `CustomLayoutInput` to
// the next, never changing the one it is given, and the result is always a
// valid input (the editor offers nothing else). An operation that cannot be
// done, such as moving a pane left from the left edge, hands back the very same
// object it was given, so the editor can tell with `===` and disable the button.
// Pure: no Nuxt or Vue imports.

/** The two arrangements a layout holds. */
export type Orientation = 'landscape' | 'portrait'

/** Where a pane is: its row, and its place in that row. */
export interface PaneAt {
  row: number
  pane: number
}

export type MoveDirection = 'left' | 'right' | 'up' | 'down'

/** Where a layer tile is: its layer (counted from 0, the lowest layer) and its place in that layer. */
export interface TileAt {
  layer: number
  tile: number
}

/** A pane of the rows or a tile of a layer. */
export type Place = PaneAt | TileAt

const isTileAt = (at: Place): at is TileAt => 'layer' in at

/** The pane or tile at `at` in the arrangement, or undefined. */
function holderAt(arrangement: LayoutArrangement, at: Place): LayoutPane | LayoutTile | undefined {
  return isTileAt(at) ? arrangement.layers?.[at.layer]?.tiles[at.tile] : arrangement.rows[at.row]?.panes[at.pane]
}

/** The input with the pane or tile at `at` in one arrangement changed by `change`, which works on a copy. */
function withHolder(input: CustomLayoutInput, which: Orientation, at: Place, change: (holder: LayoutPane | LayoutTile) => void): CustomLayoutInput {
  const arrangement = copy(input[which])
  change(holderAt(arrangement, at)!)
  return withArrangement(input, which, arrangement)
}

/**
 * The words the editor and the previews use for each component. They say how the
 * days are drawn, which keeps them apart from the pre-made layouts' names (Week is
 * a layout, made of Day columns). The ids are what is stored, and never change.
 */
export const COMPONENT_LABELS: Record<LayoutComponent, string> = {
  month: 'Month',
  week: 'Day columns',
  week_parts: 'Day parts rows',
  agenda: 'Agenda',
  days: 'Day tiles',
  today: 'Today',
  stars: 'Stars',
  tiles: 'Tiles',
  tiles_2: 'Tiles 2',
  tiles_3: 'Tiles 3',
  tiles_4: 'Tiles 4',
  photo: 'Photo',
  night: 'Night clock',
}

/** The words the editor uses for each pane option. The title is the month's name or the week's dates, so its label depends on the component. */
export function paneOptionLabel(component: LayoutComponent, key: PaneOptionKey): string {
  switch (key) {
    case 'show_title': return component === 'month' ? 'Month title' : component === 'stars' ? 'Title' : 'Date title'
    case 'show_sidebar': return 'Sidebar'
    case 'show_hours': return 'Hour labels'
    case 'fill_events': return 'Colour whole events'
    case 'show_initials': return 'Initials'
    case 'wrap_titles': return 'Wrap long titles'
    case 'show_time': return 'Time'
    case 'show_date': return 'Date'
    case 'show_weather': return 'Weather'
    case 'show_forecast': return "Today's forecast"
    case 'show_photo_date': return 'Photo date'
    case 'show_next_event': return 'Next event'
    case 'show_next_location': return 'Next event location'
    case 'blink_colon': return 'Blinking colon'
    case 'rounded_corners': return 'Rounded corners'
    case 'weather_on_dates': return 'Weather on dates'
    case 'show_locations': return 'Locations'
    case 'start_today': return 'Start from today'
    case 'show_dates_title': return 'Title'
    case 'weekdays_on_top': return 'Day names on top'
  }
}

/** Whether the editor shows an option switched off and out of reach: the initials only matter on events that are coloured, the colon only where the time is shown, the next event's location only with the next event, and the day names only go on top of seven columns (`dayGrids` are the layout's). */
export const paneOptionDisabled = (key: PaneOptionKey, options: ResolvedPaneOptions, dayGrids: readonly DayGrid[] = []): boolean =>
  (key === 'weekdays_on_top' && !dayGrids.some(grid => grid.start === 'month' || grid.columns === 7)) || (key === 'show_initials' && !options.fill_events) || (key === 'blink_colon' && !options.show_time) || (key === 'show_next_location' && !options.show_next_event)

/** The words the editor uses for each corner option. The weather sits beside the time, so it goes where the time goes. */
export const PANE_CORNER_LABELS: Record<PaneCornerKey, string> = {
  time_corner: 'Time and weather',
  date_corner: 'Date',
  forecast_corner: 'Forecast',
  photo_date_corner: 'Photo date',
  next_event_corner: 'Next event',
}

/** The words the editor uses for each corner. `auto` walks round the corners against burn-in. */
export const OVERLAY_CORNER_LABELS: Record<OverlayCorner, string> = {
  'auto': 'Moving',
  'top-left': 'Top left',
  'top-right': 'Top right',
  'bottom-left': 'Bottom left',
  'bottom-right': 'Bottom right',
}

/** Whether the editor shows a corner choice out of reach: there is nothing to place when what it places is off. The time's corner is still the weather's when the time is off. */
export function paneCornerDisabled(key: PaneCornerKey, options: ResolvedPaneOptions): boolean {
  if (key === 'forecast_corner') return !options.show_forecast
  if (key === 'photo_date_corner') return !options.show_photo_date
  if (key === 'next_event_corner') return !options.show_next_event
  return key === 'time_corner' ? !options.show_time && !options.show_weather : !options.show_date
}

/** The words the editor uses for each size option. */
export const PANE_SIZE_LABELS: Record<PaneSizeKey, string> = {
  time_size: 'Time size',
  weather_size: 'Weather size',
  date_size: 'Date size',
  forecast_size: 'Forecast size',
  photo_date_size: 'Photo date size',
  next_event_size: 'Next event size',
}

/** The words the editor uses for each card style. */
export const CARD_STYLE_LABELS: Record<CardStyle, string> = {
  theme: 'Theme',
  glass: 'Glass',
}

/** The words the editor uses for each way the time's digits can change. */
export const TIME_ANIMATION_LABELS: Record<TimeAnimation, string> = {
  none: 'None',
  fade: 'Fade',
  slide: 'Slide',
  roll: 'Roll',
  flip: 'Flip cards',
}

/** The words the editor uses for each size, as on a clothes label. */
export const OVERLAY_SIZE_LABELS: Record<OverlaySize, string> = {
  xxs: 'XXS',
  xs: 'XS',
  s: 'S',
  m: 'M',
  l: 'L',
  xl: 'XL',
  xxl: 'XXL',
}

/** Whether the editor shows a size choice out of reach: there is nothing to size when what it sizes is off. */
export function paneSizeDisabled(key: PaneSizeKey, options: ResolvedPaneOptions): boolean {
  switch (key) {
    case 'time_size': return !options.show_time
    case 'weather_size': return !options.show_weather
    case 'date_size': return !options.show_date
    case 'forecast_size': return !options.show_forecast
    case 'photo_date_size': return !options.show_photo_date
    case 'next_event_size': return !options.show_next_event
  }
}

/**
 * The components the editor offers to switch on or off. The Tiles panes after
 * the first are offered one at a time, each once the one before it is on, so
 * the list stays short.
 */
export function offeredComponents(input: CustomLayoutInput): LayoutComponent[] {
  const present = componentsOf(input)
  return LAYOUT_COMPONENTS.filter((component) => {
    if (!isTilesComponent(component) || component === 'tiles' || present.includes(component)) return true
    return present.includes(TILES_COMPONENTS[TILES_COMPONENTS.indexOf(component) - 1]!)
  })
}

/** A copy that shares nothing with the original, so an edit can't reach back into it. */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** The record without `key`. */
const withoutKey = <K extends string, T extends Partial<Record<K, unknown>>>(record: T, key: K): T =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key)) as T

const clamp = (size: number): number => Math.min(MAX_LAYOUT_SIZE, Math.max(MIN_LAYOUT_SIZE, size))

/** The same input with one arrangement replaced. */
function withArrangement(input: CustomLayoutInput, which: Orientation, arrangement: LayoutArrangement): CustomLayoutInput {
  return { ...input, [which]: arrangement }
}

/** What a new layout starts as: a week beside an agenda, with the portrait arrangement made from it. */
export function newLayoutInput(name = ''): CustomLayoutInput {
  const landscape: LayoutArrangement = { rows: [{ size: 1, panes: [{ component: 'week', size: 3 }, { component: 'agenda', size: 2 }] }] }
  return { name, landscape, portrait: transposeArrangement(landscape), options: {}, photo_feed: null }
}

/** What the editor edits of a saved layout: everything the server accepts back. */
export function inputOf(layout: CustomLayout): CustomLayoutInput {
  return copy({ name: layout.name, landscape: layout.landscape, portrait: layout.portrait, options: layout.options, photo_feed: layout.photo_feed, ...(layout.fonts && { fonts: layout.fonts }) })
}

/** Whether two inputs would save the same layout, for knowing if there is anything to save: the name compared as it will be saved (trimmed), and the keys in any order. */
export function sameInput(a: CustomLayoutInput, b: CustomLayoutInput): boolean {
  return sameJson({ ...a, name: a.name.trim() }, { ...b, name: b.name.trim() })
}

/** Where `component` is in the arrangement, or null if it is not there. */
export function findPane(arrangement: LayoutArrangement, component: LayoutComponent): PaneAt | null {
  for (const [row, { panes }] of arrangement.rows.entries()) {
    const pane = panes.findIndex(candidate => candidate.component === component)
    if (pane !== -1) return { row, pane }
  }
  return null
}

/** Where `component` is in the arrangement's layers, or null if it is not on one. */
export function findTile(arrangement: LayoutArrangement, component: LayoutComponent): TileAt | null {
  for (const [layer, { tiles }] of (arrangement.layers ?? []).entries()) {
    const tile = tiles.findIndex(candidate => candidate.component === component)
    if (tile !== -1) return { layer, tile }
  }
  return null
}

/** The components the input shows, in its rows or on its layers. Both arrangements hold the same ones. */
export function componentsOf(input: CustomLayoutInput): LayoutComponent[] {
  const used = new Set([
    ...input.landscape.rows.flatMap(row => row.panes.map(pane => pane.component)),
    ...(input.landscape.layers ?? []).flatMap(layer => layer.tiles.map(tile => tile.component)),
  ])
  return LAYOUT_COMPONENTS.filter(component => used.has(component))
}

/** The arrangement with `layers` tidied: empty layers dropped, and the key left out when none are left, so a layout without layers is stored as it always was. */
function withLayers(arrangement: LayoutArrangement, layers: LayoutLayer[]): LayoutArrangement {
  const kept = layers.filter(layer => layer.tiles.length > 0)
  const { layers: _dropped, ...rest } = arrangement
  return kept.length > 0 ? { ...rest, layers: kept } : rest
}

/** A new pane for `component`: the day grid and the star chart start with their defaults, turned on its side in portrait like a transposed arrangement. */
function newPane(which: Orientation, component: LayoutComponent): LayoutPane {
  const pane: LayoutPane = { component, size: MIN_LAYOUT_SIZE }
  if (component === 'days') {
    const { rows, columns, start } = DEFAULT_DAY_GRID
    pane.grid = which === 'landscape' ? { rows, columns, start } : { rows: columns, columns: rows, start }
  }
  if (component === 'stars') {
    const { rows, columns } = DEFAULT_STAR_GRID
    pane.star_grid = which === 'landscape' ? { rows, columns } : { rows: columns, columns: rows }
  }
  return pane
}

/** The arrangement without a component, and without the rows and layers that leaves empty. Null when no row is left: the layers float over the rows, so they must keep a pane. */
function withoutPanesOf(arrangement: LayoutArrangement, component: LayoutComponent): LayoutArrangement | null {
  const rows = arrangement.rows
    .map(row => ({ ...row, panes: row.panes.filter(pane => pane.component !== component) }))
    .filter(row => row.panes.length > 0)
  if (rows.length === 0) return null
  const layers = (arrangement.layers ?? []).map(layer => ({ tiles: layer.tiles.filter(tile => tile.component !== component) }))
  return withLayers({ ...arrangement, rows }, layers)
}

/**
 * Puts a component in, or takes it out of, both arrangements. A new one goes at
 * the end of the last row, or in a row of its own below if that row is full.
 * Taking one out drops a row or a layer it leaves empty. The last component
 * cannot be taken out (a layout must show something), nor the last pane of the
 * rows of either arrangement, which the layers float over.
 */
export function toggleComponent(input: CustomLayoutInput, component: LayoutComponent, on: boolean): CustomLayoutInput {
  const present = componentsOf(input)
  if (on === present.includes(component)) return input
  if (!on && present.length === 1) return input
  const next = copy(input)
  if (on) {
    const hasRoom = (['landscape', 'portrait'] as const).every(which => addToRows(next[which].rows, newPane(which, component)))
    return hasRoom ? next : input
  }
  for (const which of ['landscape', 'portrait'] as const) {
    const arrangement = withoutPanesOf(next[which], component)
    if (!arrangement) return input
    next[which] = arrangement
  }
  next.options = withoutKey(next.options, component)
  // A feed means nothing without a photo pane, and the server keeps none for a layout without one.
  if (component === 'photo') next.photo_feed = null
  return next
}

/** Swaps a pane with its neighbour in the row, in place. False when it has none on that side. */
function swapPane({ panes }: LayoutRow, from: number, step: 1 | -1): boolean {
  const other = panes[from + step]
  if (!other) return false
  panes[from + step] = panes[from]!
  panes[from] = other
  return true
}

/** The rows with a pane moved to the end of the row above or below, or to a new row past the first or the last. Null when there is no room for it, or it would only move its own row. */
function withPaneInRow(rows: LayoutRow[], from: PaneAt, step: 1 | -1): LayoutRow[] | null {
  const { panes } = rows[from.row]!
  const target = rows[from.row + step]
  const hasRoom = target ? target.panes.length < MAX_LAYOUT_PANES_PER_ROW : panes.length > 1 && rows.length < MAX_LAYOUT_ROWS
  if (!hasRoom) return null
  const moved = panes.splice(from.pane, 1)
  if (target) target.panes.push(...moved)
  else rows.splice(step < 0 ? 0 : rows.length, 0, { size: MIN_LAYOUT_SIZE, panes: moved })
  return rows.filter(row => row.panes.length > 0)
}

/**
 * Moves a pane one step. Left and right swap it with its neighbour in the row.
 * Up and down move it to the end of the row above or below; at the top or the
 * bottom they give it a new row there, if the pane has company in its row (a
 * pane alone already is a row) and there is room for another row. A row the move
 * empties is dropped, and a full row takes nothing more.
 */
export function movePane(input: CustomLayoutInput, which: Orientation, from: PaneAt, direction: MoveDirection): CustomLayoutInput {
  const rows = copy(input[which].rows)
  const row = rows[from.row]
  if (!row?.panes[from.pane]) return input

  const step = direction === 'left' || direction === 'up' ? -1 : 1
  if (direction === 'left' || direction === 'right') {
    return swapPane(row, from.pane, step) ? withArrangement(input, which, { ...input[which], rows }) : input
  }
  const moved = withPaneInRow(rows, from, step)
  return moved ? withArrangement(input, which, { ...input[which], rows: moved }) : input
}

/** Makes a pane wider (`delta` 1) or narrower (−1) against its row, within the allowed sizes. */
export function resizePane(input: CustomLayoutInput, which: Orientation, at: PaneAt, delta: 1 | -1): CustomLayoutInput {
  const pane = input[which].rows[at.row]?.panes[at.pane]
  if (!pane || clamp(pane.size + delta) === pane.size) return input
  const rows = copy(input[which].rows)
  rows[at.row]!.panes[at.pane]!.size = clamp(pane.size + delta)
  return withArrangement(input, which, { ...input[which], rows })
}

/** Makes a row taller (`delta` 1) or shorter (−1) against the other rows, within the allowed sizes. */
export function resizeRow(input: CustomLayoutInput, which: Orientation, row: number, delta: 1 | -1): CustomLayoutInput {
  const current = input[which].rows[row]
  if (!current || clamp(current.size + delta) === current.size) return input
  const rows = copy(input[which].rows)
  rows[row]!.size = clamp(current.size + delta)
  return withArrangement(input, which, { ...input[which], rows })
}

/** Swaps a row with the one above or below it. */
export function moveRow(input: CustomLayoutInput, which: Orientation, row: number, direction: 'up' | 'down'): CustomLayoutInput {
  const to = row + (direction === 'up' ? -1 : 1)
  const rows = copy(input[which].rows)
  if (!rows[row] || !rows[to]) return input
  ;[rows[row], rows[to]] = [rows[to]!, rows[row]!]
  return withArrangement(input, which, { ...input[which], rows })
}

/** The day grid of the pane or tile at `at`, or null if it is not a day grid. */
export function paneGrid(input: CustomLayoutInput, which: Orientation, at: Place): DayGrid | null {
  return holderAt(input[which], at)?.grid ?? null
}

/** Changes the day grid of the pane or tile at `at` in one arrangement, handing back the same input when nothing would change. */
function withGrid(input: CustomLayoutInput, which: Orientation, at: Place, change: (grid: DayGrid) => DayGrid): CustomLayoutInput {
  const current = paneGrid(input, which, at)
  if (!current) return input
  const next = change({ ...current })
  if (next.rows === current.rows && next.columns === current.columns && next.start === current.start) return input
  return withHolder(input, which, at, (holder) => { holder.grid = next })
}

/** Gives a day grid one more (`delta` 1) or one fewer (−1) row, within the limits. */
export function resizeGridRows(input: CustomLayoutInput, which: Orientation, at: Place, delta: 1 | -1): CustomLayoutInput {
  return withGrid(input, which, at, grid => ({ ...grid, rows: Math.min(MAX_DAY_GRID_ROWS, Math.max(MIN_DAY_GRID_ROWS, grid.rows + delta)) }))
}

/** Gives a day grid one more (`delta` 1) or one fewer (−1) column, within the limits. */
export function resizeGridColumns(input: CustomLayoutInput, which: Orientation, at: Place, delta: 1 | -1): CustomLayoutInput {
  return withGrid(input, which, at, grid => ({ ...grid, columns: Math.min(MAX_DAY_GRID_COLUMNS, Math.max(MIN_DAY_GRID_COLUMNS, grid.columns + delta)) }))
}

/** Sets where a day grid starts: today, the first day of the week, or the whole month, which keeps the grid's rows and columns for when it is changed back. */
export function setGridStart(input: CustomLayoutInput, which: Orientation, at: Place, start: DayGridStart): CustomLayoutInput {
  return withGrid(input, which, at, grid => ({ ...grid, start }))
}

/** The star chart grid of the pane or tile at `at`, or null if it is not a star chart. */
export function paneStarGrid(input: CustomLayoutInput, which: Orientation, at: Place): StarGrid | null {
  return holderAt(input[which], at)?.star_grid ?? null
}

/** Changes the star grid of the pane or tile at `at` in one arrangement, handing back the same input when nothing would change. */
function withStarGrid(input: CustomLayoutInput, which: Orientation, at: Place, change: (grid: StarGrid) => StarGrid): CustomLayoutInput {
  const current = paneStarGrid(input, which, at)
  if (!current) return input
  const next = change({ ...current })
  if (next.rows === current.rows && next.columns === current.columns) return input
  return withHolder(input, which, at, (holder) => { holder.star_grid = next })
}

/** Gives a star chart one more (`delta` 1) or one fewer (−1) row of people, within the limits. */
export function resizeStarGridRows(input: CustomLayoutInput, which: Orientation, at: Place, delta: 1 | -1): CustomLayoutInput {
  return withStarGrid(input, which, at, grid => ({ ...grid, rows: Math.min(MAX_STAR_GRID_ROWS, Math.max(MIN_STAR_GRID_ROWS, grid.rows + delta)) }))
}

/** Gives a star chart one more (`delta` 1) or one fewer (−1) column of people, within the limits. */
export function resizeStarGridColumns(input: CustomLayoutInput, which: Orientation, at: Place, delta: 1 | -1): CustomLayoutInput {
  return withStarGrid(input, which, at, grid => ({ ...grid, columns: Math.min(MAX_STAR_GRID_COLUMNS, Math.max(MIN_STAR_GRID_COLUMNS, grid.columns + delta)) }))
}

/**
 * Sets one option of a component's pane. Only what differs from the default is
 * kept, so setting a key back to its default drops it, and a component left
 * with nothing set drops its entry. An option that does not apply to the
 * component, or a component the input does not show, changes nothing.
 */
export function setPaneOption(input: CustomLayoutInput, component: LayoutComponent, key: PaneOptionKey, value: boolean): CustomLayoutInput {
  if (!PANE_OPTIONS[component].includes(key) || !componentsOf(input).includes(component)) return input
  const current = input.options[component] ?? {}
  if ((current[key] ?? DEFAULT_PANE_OPTIONS[key]) === value) return input
  const set: PaneOptions = value === DEFAULT_PANE_OPTIONS[key] ? withoutKey(current, key) : { ...current, [key]: value }
  const options = Object.keys(set).length > 0 ? { ...input.options, [component]: set } : withoutKey(input.options, component)
  return { ...input, options }
}

/**
 * Sets where one of a component's overlays sits, as `setPaneOption` does for an
 * on-or-off option: only a corner that differs from the default is kept, and an
 * option that does not apply, or a component the input does not show, changes
 * nothing.
 */
export function setPaneCorner(input: CustomLayoutInput, component: LayoutComponent, key: PaneCornerKey, value: OverlayCorner): CustomLayoutInput {
  if (!PANE_CORNERS[component].includes(key) || !componentsOf(input).includes(component)) return input
  const current = input.options[component] ?? {}
  if ((current[key] ?? DEFAULT_PANE_OPTIONS[key]) === value) return input
  const set: PaneOptions = value === DEFAULT_PANE_OPTIONS[key] ? withoutKey(current, key) : { ...current, [key]: value }
  const options = Object.keys(set).length > 0 ? { ...input.options, [component]: set } : withoutKey(input.options, component)
  return { ...input, options }
}

/**
 * Sets how big one of a component's overlays is drawn, as `setPaneCorner` does
 * for where it sits: only a size that differs from the default is kept, and an
 * option that does not apply, or a component the input does not show, changes
 * nothing.
 */
export function setPaneSize(input: CustomLayoutInput, component: LayoutComponent, key: PaneSizeKey, value: OverlaySize): CustomLayoutInput {
  if (!PANE_SIZES[component].includes(key) || !componentsOf(input).includes(component)) return input
  const current = input.options[component] ?? {}
  if ((current[key] ?? DEFAULT_PANE_OPTIONS[key]) === value) return input
  const set: PaneOptions = value === DEFAULT_PANE_OPTIONS[key] ? withoutKey(current, key) : { ...current, [key]: value }
  const options = Object.keys(set).length > 0 ? { ...input.options, [component]: set } : withoutKey(input.options, component)
  return { ...input, options }
}

/**
 * Sets a pane's style (`display`, `soft` or `classic`), as `setPaneOption`
 * does for the others: `display` is the default and is not kept. A component
 * with no style (the photo), or one the input does not show, changes nothing.
 */
export function setPaneStyle(input: CustomLayoutInput, component: LayoutComponent, value: PaneStyle): CustomLayoutInput {
  if (!isStyledComponent(component) || !componentsOf(input).includes(component)) return input
  const current = input.options[component] ?? {}
  if ((current.style ?? DEFAULT_PANE_OPTIONS.style) === value) return input
  const set: PaneOptions = value === DEFAULT_PANE_OPTIONS.style ? withoutKey(current, 'style') : { ...current, style: value }
  const options = Object.keys(set).length > 0 ? { ...input.options, [component]: set } : withoutKey(input.options, component)
  return { ...input, options }
}

/**
 * Chooses which tiles the Tiles pane draws, in no particular order (the wall
 * draws them in the tile list's), or null for every tile, which is the default
 * and is not kept. An empty list is kept, so the editor can say a choice needs
 * at least one tile. A layout with no Tiles pane changes nothing.
 */
export function setPaneTiles(input: CustomLayoutInput, tileIds: readonly string[] | null, pane: TilesComponent = 'tiles'): CustomLayoutInput {
  if (!componentsOf(input).includes(pane)) return input
  const current = input.options[pane] ?? {}
  if (JSON.stringify(current.tile_ids ?? null) === JSON.stringify(tileIds)) return input
  const set: PaneOptions = tileIds === null ? withoutKey(current, 'tile_ids') : { ...current, tile_ids: [...tileIds] }
  const options = Object.keys(set).length > 0 ? { ...input.options, [pane]: set } : withoutKey(input.options, pane)
  return { ...input, options }
}

/**
 * Sets what a component's cards are drawn on (`theme` or `glass`): the Tiles
 * pane's cards (`card_style`) or the photo frame's overlay pills
 * (`overlay_style`). Only a style that differs from the default is kept; a key
 * for another component, or a component the input does not show, changes
 * nothing.
 */
export function setPaneCardStyle(input: CustomLayoutInput, key: PaneCardStyleKey, value: CardStyle, tilesPane: TilesComponent = 'tiles'): CustomLayoutInput {
  const component = key === 'card_style' ? tilesPane : PANE_CARD_STYLE_KEYS[key]
  if (!componentsOf(input).includes(component)) return input
  const current = input.options[component] ?? {}
  if ((current[key] ?? DEFAULT_PANE_OPTIONS[key]) === value) return input
  const set: PaneOptions = value === DEFAULT_PANE_OPTIONS[key] ? withoutKey(current, key) : { ...current, [key]: value }
  const options = Object.keys(set).length > 0 ? { ...input.options, [component]: set } : withoutKey(input.options, component)
  return { ...input, options }
}

/**
 * Sets how the digits of the photo frame's time change, as `setPaneCardStyle`
 * does for what it is drawn on: `none` is the default and is not kept, and a
 * layout with no photo pane changes nothing.
 */
export function setPaneTimeAnimation(input: CustomLayoutInput, value: TimeAnimation): CustomLayoutInput {
  if (!componentsOf(input).includes('photo')) return input
  const current = input.options.photo ?? {}
  if ((current.time_animation ?? DEFAULT_PANE_OPTIONS.time_animation) === value) return input
  const set: PaneOptions = value === DEFAULT_PANE_OPTIONS.time_animation ? withoutKey(current, 'time_animation') : { ...current, time_animation: value }
  const options = Object.keys(set).length > 0 ? { ...input.options, photo: set } : withoutKey(input.options, 'photo')
  return { ...input, options }
}

/**
 * Gives the week pane one more (`delta` 1) or one fewer (−1) day, within the
 * limits. Seven is the default and is not kept; a layout with no week pane
 * changes nothing.
 */
export function resizeWeekDays(input: CustomLayoutInput, delta: 1 | -1): CustomLayoutInput {
  if (!componentsOf(input).includes('week')) return input
  const current = input.options.week ?? {}
  const days = current.day_count ?? DEFAULT_PANE_OPTIONS.day_count
  const value = Math.min(MAX_WEEK_DAYS, Math.max(MIN_WEEK_DAYS, days + delta))
  if (value === days) return input
  const set: PaneOptions = value === DEFAULT_PANE_OPTIONS.day_count ? withoutKey(current, 'day_count') : { ...current, day_count: value }
  const options = Object.keys(set).length > 0 ? { ...input.options, week: set } : withoutKey(input.options, 'week')
  return { ...input, options }
}

/**
 * Gives the Today pane one more (`delta` 1) or one fewer (−1) day, as
 * `resizeWeekDays` does for the week: the default is not kept, and a layout with
 * no Today pane changes nothing.
 */
export function resizePanelDays(input: CustomLayoutInput, delta: 1 | -1): CustomLayoutInput {
  if (!componentsOf(input).includes('today')) return input
  const current = input.options.today ?? {}
  const days = current.panel_days ?? DEFAULT_PANE_OPTIONS.panel_days
  const value = Math.min(MAX_PANEL_DAYS, Math.max(MIN_PANEL_DAYS, days + delta))
  if (value === days) return input
  const set: PaneOptions = value === DEFAULT_PANE_OPTIONS.panel_days ? withoutKey(current, 'panel_days') : { ...current, panel_days: value }
  const options = Object.keys(set).length > 0 ? { ...input.options, today: set } : withoutKey(input.options, 'today')
  return { ...input, options }
}

/** The Tiles pane options that are one value for every tile. */
export type PaneTilesLookKey = 'tile_size' | 'background_opacity' | 'foreground_opacity'

/**
 * Sets how the Tiles pane draws all its tiles: their size, or how opaque its
 * background or everything on it is (percent). Only a value that differs from
 * the default is kept; a layout with no Tiles pane changes nothing.
 */
export function setPaneTilesLook<K extends PaneTilesLookKey>(input: CustomLayoutInput, key: K, value: ResolvedPaneOptions[K], pane: TilesComponent = 'tiles'): CustomLayoutInput {
  if (!componentsOf(input).includes(pane)) return input
  const current = input.options[pane] ?? {}
  if ((current[key] ?? DEFAULT_PANE_OPTIONS[key]) === value) return input
  const set: PaneOptions = value === DEFAULT_PANE_OPTIONS[key] ? withoutKey(current, key) : { ...current, [key]: value }
  const options = Object.keys(set).length > 0 ? { ...input.options, [pane]: set } : withoutKey(input.options, pane)
  return { ...input, options }
}

/**
 * Sets how the Tiles pane draws one tile apart from the rest: its size (null
 * for the pane's), or how opaque its card's background or its icon and text
 * are (percent; 100, the default, is not kept). A tile left with nothing of
 * its own is dropped, and so are the styles when none is left. A layout with no
 * Tiles pane changes nothing.
 */
export function setPaneTileStyle<K extends keyof PaneTileStyle>(input: CustomLayoutInput, tileId: string, key: K, value: PaneTileStyle[K] | null, pane: TilesComponent = 'tiles'): CustomLayoutInput {
  if (!componentsOf(input).includes(pane)) return input
  const current = input.options[pane] ?? {}
  const styles = current.tile_styles ?? {}
  const own = styles[tileId] ?? {}
  const kept = value === null || (key !== 'size' && value === 100) ? undefined : value
  if (own[key] === kept) return input
  const nextOwn: PaneTileStyle = kept === undefined ? withoutKey(own, key) : { ...own, [key]: kept }
  const nextStyles = Object.keys(nextOwn).length > 0 ? { ...styles, [tileId]: nextOwn } : withoutKey(styles, tileId)
  const set: PaneOptions = Object.keys(nextStyles).length > 0 ? { ...current, tile_styles: nextStyles } : withoutKey(current, 'tile_styles')
  const options = Object.keys(set).length > 0 ? { ...input.options, [pane]: set } : withoutKey(input.options, pane)
  return { ...input, options }
}

/** How much bigger or smaller than the middle size a size is drawn, in words, for the hint under a Tiles pane's size. */
export function tileSizeNote(size: OverlaySize): string {
  const scale = OVERLAY_SIZE_SCALES[size]
  if (scale === 1) return 'The middle size.'
  return `${Math.round(scale * 100)}% of the middle size.`
}

/** Ticks a tile in the Tiles pane's choice, or unticks it, keeping the choice in the order of `order` (the tile list's). */
export function togglePaneTile(input: CustomLayoutInput, tileId: string, order: readonly string[], pane: TilesComponent = 'tiles'): CustomLayoutInput {
  const current = input.options[pane]?.tile_ids ?? []
  const next = current.includes(tileId) ? current.filter(id => id !== tileId) : [...current, tileId]
  const ranked = [...next].sort((a, b) => rank(order, a) - rank(order, b))
  return setPaneTiles(input, ranked, pane)
}

/** Where an id comes in `order`, with one that isn't there last. */
const rank = (order: readonly string[], id: string) => {
  const at = order.indexOf(id)
  return at === -1 ? order.length : at
}

/** Chooses the photo feed the photo pane draws from, or null for the display's own choice. Handing back the same input when nothing would change, or when there is no photo pane to choose for. */
export function setPhotoFeed(input: CustomLayoutInput, feed: string | null): CustomLayoutInput {
  if (!componentsOf(input).includes('photo') || (input.photo_feed ?? null) === feed) return input
  return { ...input, photo_feed: feed }
}

/** One entry of the photo pane's "Photos from" select: the feed's id (null for the display's choice), and the words for it. */
export interface PhotoFeedOption {
  value: string | null
  label: string
}

/**
 * What the "Photos from" select offers: the display's own choice first, then
 * every feed that is set up, named by the feed's own name with its source in
 * brackets when the name says something different (a source's own feed is
 * named after it, so it needs no brackets). A feed the layout names that is not
 * in the list (the config changed since) stays on offer as "<id> (not set up)",
 * so the select shows what is saved instead of quietly showing something else;
 * the server turns it down if it is saved again.
 */
export function photoFeedOptions(feeds: readonly PhotoFeedChoice[], current: string | null | undefined): PhotoFeedOption[] {
  // "Default" rather than "The display's choice", which a phone cuts short; the hint under the options says what it means.
  const options: PhotoFeedOption[] = [{ value: null, label: 'Default' }]
  for (const feed of feeds) {
    // A pool (no single source) says so; a feed named for its source says just that.
    const source = feed.source ? PHOTO_SOURCE_NAMES[feed.source] : 'pool'
    options.push({ value: feed.id, label: !feed.source || feed.name !== source ? `${feed.name} (${source})` : feed.name })
  }
  if (current && !feeds.some(feed => feed.id === current)) options.push({ value: current, label: `${current} (not set up)` })
  return options
}

/** The tile size a pane lifted from the rows onto a layer starts at, in cells. */
export const NEW_TILE = { width: 2, height: 2 } as const

/** The first place, row by row from the top left, where a tile of this size fits in the layer without overlapping its other tiles, or null. */
function freeSpot(tiles: readonly LayoutTile[], width: number, height: number): { x: number, y: number } | null {
  for (let y = 0; y + height <= LAYER_ROWS; y++) {
    for (let x = 0; x + width <= LAYER_COLUMNS; x++) {
      if (!tiles.some(tile => tilesOverlap(tile, { x, y, width, height }))) return { x, y }
    }
  }
  return null
}

/** The pane or tile of `component` in the arrangement, with its grids, or null. */
function placed(arrangement: LayoutArrangement, component: LayoutComponent): LayoutPane | LayoutTile | null {
  return arrangement.rows.flatMap(row => row.panes).find(pane => pane.component === component)
    ?? (arrangement.layers ?? []).flatMap(layer => layer.tiles).find(tile => tile.component === component)
    ?? null
}

/** Which layer `component` is on in the arrangement: 0 for the rows, 1 and up for a layer over them, or null when it is not there. */
export function layerOf(arrangement: LayoutArrangement, component: LayoutComponent): number | null {
  if (findPane(arrangement, component)) return 0
  const at = findTile(arrangement, component)
  return at ? at.layer + 1 : null
}

/** The rows and layers without `component`, which is on layer `from`, or null when that would leave no rows. */
function withoutComponent(arrangement: LayoutArrangement, component: LayoutComponent, from: number): Required<LayoutArrangement> | null {
  const { rows, layers = [] } = copy(arrangement)
  if (from > 0) {
    const layer = layers[from - 1]!
    layer.tiles = layer.tiles.filter(tile => tile.component !== component)
    return { rows, layers }
  }
  for (const row of rows) row.panes = row.panes.filter(pane => pane.component !== component)
  const kept = rows.filter(row => row.panes.length > 0)
  return kept.length > 0 ? { rows: kept, layers } : null
}

/** Adds a pane at the end of the last row, or in a new row below if that row is full. False when there is no room for one. */
function addToRows(rows: LayoutRow[], pane: LayoutPane): boolean {
  const last = rows.at(-1)!
  if (last.panes.length < MAX_LAYOUT_PANES_PER_ROW) last.panes.push(pane)
  else if (rows.length < MAX_LAYOUT_ROWS) rows.push({ size: MIN_LAYOUT_SIZE, panes: [pane] })
  else return false
  return true
}

/** The cells `source` takes among `tiles`: its own if it has some and they are free, or the first free place of the same size (`NEW_TILE` for a pane), or of one cell. Null when the layer is full. */
function cellsFor(source: LayoutPane | LayoutTile, tiles: readonly LayoutTile[]): Pick<LayoutTile, 'x' | 'y' | 'width' | 'height'> | null {
  if ('x' in source && !tiles.some(tile => tilesOverlap(tile, source))) return { x: source.x, y: source.y, width: source.width, height: source.height }
  const { width, height } = 'x' in source ? source : NEW_TILE
  for (const size of [{ width, height }, { width: 1, height: 1 }]) {
    const spot = freeSpot(tiles, size.width, size.height)
    if (spot) return { ...spot, ...size }
  }
  return null
}

/**
 * Moves a component to another layer of one arrangement: `to` is 0 for the
 * rows, 1 and up for a layer over them, and one more than there are layers
 * (up to `MAX_LAYOUT_LAYERS`) for a new layer on top. Onto the rows it goes at
 * the end of the last row, or in a new row below if that row is full. Onto a
 * layer it keeps its cells if they are free there, or takes the first free
 * place of the same size (`NEW_TILE` when it comes from the rows), or of one
 * cell. The rows must keep at least one pane. A move that cannot be done hands
 * back the same input.
 */
export function moveToLayer(input: CustomLayoutInput, which: Orientation, component: LayoutComponent, to: number): CustomLayoutInput {
  const arrangement = input[which]
  const from = layerOf(arrangement, component)
  const highest = Math.min((arrangement.layers?.length ?? 0) + 1, MAX_LAYOUT_LAYERS)
  if (from === null || from === to || to < 0 || to > highest) return input
  const rest = withoutComponent(arrangement, component, from)
  if (!rest) return input
  const { rows, layers } = rest

  const source = placed(arrangement, component)!
  const grids = copy({ ...(source.grid && { grid: source.grid }), ...(source.star_grid && { star_grid: source.star_grid }) })
  if (to === 0) {
    if (!addToRows(rows, { component, size: MIN_LAYOUT_SIZE, ...grids })) return input
  } else {
    if (to > layers.length) layers.push({ tiles: [] })
    const { tiles } = layers[to - 1]!
    const cells = cellsFor(source, tiles)
    if (!cells) return input
    tiles.push({ component, ...cells, ...grids })
  }
  const next = withLayers({ ...arrangement, rows }, layers)
  // Raising the only tile of the top layer onto a new layer changes nothing once the empty layer is dropped.
  if (JSON.stringify(next) === JSON.stringify(arrangement)) return input
  return withArrangement(input, which, next)
}

/** The tile at `at` changed by `change`, if the result stays inside the layer's cells and off its other tiles; otherwise the same input. */
function withTile(input: CustomLayoutInput, which: Orientation, at: TileAt, change: (tile: LayoutTile) => LayoutTile): CustomLayoutInput {
  const layer = input[which].layers?.[at.layer]
  const tile = layer?.tiles[at.tile]
  if (!layer || !tile) return input
  const next = change({ ...tile })
  const inside = next.x >= 0 && next.y >= 0 && next.width >= 1 && next.height >= 1 && next.x + next.width <= LAYER_COLUMNS && next.y + next.height <= LAYER_ROWS
  if (!inside || layer.tiles.some((other, index) => index !== at.tile && tilesOverlap(other, next))) return input
  if (next.x === tile.x && next.y === tile.y && next.width === tile.width && next.height === tile.height) return input
  const layers = copy(input[which].layers!)
  layers[at.layer]!.tiles[at.tile] = next
  return withArrangement(input, which, { ...input[which], layers })
}

const STEPS: Record<MoveDirection, { x: number, y: number }> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, up: { x: 0, y: -1 }, down: { x: 0, y: 1 } }

/** Moves a layer tile one cell, if it stays inside the layer and off its other tiles. */
export function moveTile(input: CustomLayoutInput, which: Orientation, at: TileAt, direction: MoveDirection): CustomLayoutInput {
  const step = STEPS[direction]
  return withTile(input, which, at, tile => ({ ...tile, x: tile.x + step.x, y: tile.y + step.y }))
}

/** Makes a layer tile one cell wider or narrower (`'width'`), or taller or shorter (`'height'`), growing right and down, if it stays inside the layer and off its other tiles. */
export function resizeTile(input: CustomLayoutInput, which: Orientation, at: TileAt, side: 'width' | 'height', delta: 1 | -1): CustomLayoutInput {
  return withTile(input, which, at, tile => ({ ...tile, [side]: tile[side] + delta }))
}

/** Throws away the portrait arrangement and makes it again from the landscape one. */
export function resetPortrait(input: CustomLayoutInput): CustomLayoutInput {
  return { ...input, portrait: transposeArrangement(copy(input.landscape)) }
}

/** One thing wrong with the input, for showing beside the field. `path` is dotted, like the server's, such as `landscape.rows.0.size`. */
export interface EditorError {
  path: string
  message: string
}

/** What is wrong with the input, as the server would find it. Empty when it can be saved. */
export function editorErrors(input: CustomLayoutInput): EditorError[] {
  const parsed = customLayoutInputSchema.safeParse(input)
  if (parsed.success) return []
  return parsed.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }))
}
