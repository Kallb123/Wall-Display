import { z } from 'zod'
import { WEEK_VIEWS, layoutIdSchema, showsPhotos } from './display'
import type { View } from './display'
import { photoFeedIdSchema } from './photos'
import { isStyledComponent, PANE_STYLES } from './styles'
import type { PaneStyle } from './styles'

// Custom layouts (PR 5.17): the view components a user arranges into rows and
// panes, kept in a shared library and shown by the `custom` view. This is the
// model and the pure helpers around it. Every layout holds two arrangements,
// one for a landscape wall and one for a portrait wall, edited independently.
// Pure: no I/O, no Vue, so the server, the display and the editors share it.

export { LAYOUT_ID_PATTERN, layoutIdSchema } from './display'

/**
 * The components a layout can place. Each at most once per layout. Most are
 * also a `View` of their own, but `days` (the day grid) and `stars` (the star
 * chart, PR 5.20) are layout components only: they have no view to choose, and
 * exist only inside a custom layout.
 */
export const LAYOUT_COMPONENTS = ['month', 'week', 'week_parts', 'agenda', 'days', 'stars', 'photo'] as const
export type LayoutComponent = (typeof LAYOUT_COMPONENTS)[number]

/** The first tile of a day grid: today, or the first day of the week that today is in (the display's `week_start`). */
export const DAY_GRID_STARTS = ['today', 'week'] as const
export type DayGridStart = (typeof DAY_GRID_STARTS)[number]

/** The most and the fewest rows and columns of tiles in a day grid. */
export const MIN_DAY_GRID_ROWS = 1
export const MAX_DAY_GRID_ROWS = 6
export const MIN_DAY_GRID_COLUMNS = 1
export const MAX_DAY_GRID_COLUMNS = 7

/** The grid of day tiles that a `days` pane draws: one consecutive day per tile, left to right then top to bottom. */
export interface DayGrid {
  rows: number
  columns: number
  start: DayGridStart
}

/** What a day grid pane starts with when the editor adds one. */
export const DEFAULT_DAY_GRID: DayGrid = { rows: 2, columns: 4, start: 'today' }

/** The most and the fewest rows and columns of person cards in a star chart. */
export const MIN_STAR_GRID_ROWS = 1
export const MAX_STAR_GRID_ROWS = 6
export const MIN_STAR_GRID_COLUMNS = 1
export const MAX_STAR_GRID_COLUMNS = 6

/**
 * The grid of person cards that a `stars` pane draws: one card per person with
 * a star chart, in config order, left to right then top to bottom. People
 * beyond `rows * columns` are not shown; tiles beyond the people are left empty.
 */
export interface StarGrid {
  rows: number
  columns: number
}

/** What a star chart pane starts with when the editor adds one. */
export const DEFAULT_STAR_GRID: StarGrid = { rows: 1, columns: 4 }

/** The most rows an arrangement may have, and the most panes in one row. */
export const MAX_LAYOUT_ROWS = 4
export const MAX_LAYOUT_PANES_PER_ROW = 4
/** A row's or a pane's `size` is a relative weight, a whole number in this range. */
export const MIN_LAYOUT_SIZE = 1
export const MAX_LAYOUT_SIZE = 4
/** The longest a layout's name may be. */
export const MAX_LAYOUT_NAME = 60

/** One view component in a row. `size` is its share of the row's width, against its neighbours. */
export interface LayoutPane {
  component: LayoutComponent
  size: number
  /** The day grid's rows, columns and first tile. Required on a `days` pane and not allowed on any other. */
  grid?: DayGrid
  /** The star chart's rows and columns of person cards. Required on a `stars` pane and not allowed on any other. */
  star_grid?: StarGrid
}

/** A row of panes. `size` is its share of the stage's height, against the other rows. */
export interface LayoutRow {
  size: number
  panes: LayoutPane[]
}

/** The rows of one orientation, top to bottom. */
export interface LayoutArrangement {
  rows: LayoutRow[]
}

/**
 * The style choices a pane can have, beyond where it is: hide the title (the
 * date heading of the month, week and week by part of day), the month's sidebar
 * or the week's hour labels, colour a whole event with its person's colour, and
 * let long titles wrap onto more lines where there is room. `show_initials`
 * only means something with `fill_events`: it is whether the coloured events
 * still show their people's initials. The photo frame's are its overlays: the
 * time, the date and the weather, each of which can be left off (the weather
 * sits beside the time, in the time's corner), and today's forecast by part of
 * the day (`show_forecast`, off unless turned on), which has a corner of its own,
 * and the day the photo on show was taken (`show_photo_date`, off unless turned
 * on, for a photo whose source knows it), which has a corner of its own too.
 * `rounded_corners` is whether the photo pane's corners are
 * rounded where they are not the stage's own, on unless turned off. `weather_on_dates` is whether a
 * calendar pane draws the day's forecast next to its dates, which for a
 * full-screen view is the display's preference of the same name. `show_locations` is
 * whether a calendar pane draws an event's location under its title where there
 * is room, which for a full-screen view is the display's `show_locations`. Not every option
 * means something to every component (`PANE_OPTIONS`).
 */
export const PANE_OPTION_KEYS = ['show_title', 'show_sidebar', 'show_hours', 'fill_events', 'show_initials', 'wrap_titles', 'show_time', 'show_date', 'show_weather', 'show_forecast', 'show_photo_date', 'rounded_corners', 'weather_on_dates', 'show_locations'] as const
export type PaneOptionKey = (typeof PANE_OPTION_KEYS)[number]

/**
 * Where an overlay of the photo frame sits: a corner of its pane, or `auto`,
 * which is the corner the page walks round against burn-in (the top left when
 * the display has burn-in shifting off). Two overlays in the same corner share
 * one pill.
 */
export const OVERLAY_CORNERS = ['auto', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const
export type OverlayCorner = (typeof OVERLAY_CORNERS)[number]

/** The pane options that are a corner rather than on or off: where the photo frame's time (with the weather), its date, its forecast and the photo's date sit. */
export const PANE_CORNER_KEYS = ['time_corner', 'date_corner', 'forecast_corner', 'photo_date_corner'] as const
export type PaneCornerKey = (typeof PANE_CORNER_KEYS)[number]

/**
 * The pane option that is a style (PR 5.7a): `display` follows the wall's
 * style for the pane's component, `soft` or `classic` fixes it. It applies to
 * the six styled components and not to the photo (`isStyledComponent`).
 */
export type PaneStyleOption = { style: PaneStyle }

/** The options set on a pane. A key that is left out has its default (`DEFAULT_PANE_OPTIONS`). */
export type PaneOptions = Partial<Record<PaneOptionKey, boolean> & Record<PaneCornerKey, OverlayCorner> & PaneStyleOption>

/** The options a view draws by: every key present. */
export type ResolvedPaneOptions = Record<PaneOptionKey, boolean> & Record<PaneCornerKey, OverlayCorner> & PaneStyleOption

/** What a pane looks like when nothing is set, and what every full-screen view uses. The photo frame shows the time and the weather in the walking corner, and no date, no forecast and no photo date. */
export const DEFAULT_PANE_OPTIONS: ResolvedPaneOptions = {
  show_title: true,
  show_sidebar: true,
  show_hours: true,
  fill_events: false,
  show_initials: true,
  wrap_titles: false,
  show_time: true,
  show_date: false,
  show_weather: true,
  show_forecast: false,
  show_photo_date: false,
  rounded_corners: true,
  weather_on_dates: true,
  show_locations: true,
  time_corner: 'auto',
  date_corner: 'auto',
  forecast_corner: 'auto',
  photo_date_corner: 'auto',
  style: 'display',
}

/** Which on-or-off options apply to which component. The editor offers these and the schema refuses any other. */
export const PANE_OPTIONS: Record<LayoutComponent, readonly PaneOptionKey[]> = {
  month: ['show_title', 'show_sidebar', 'fill_events', 'show_initials', 'wrap_titles', 'weather_on_dates', 'show_locations'],
  week: ['show_title', 'show_hours', 'weather_on_dates', 'show_locations'],
  week_parts: ['show_title', 'fill_events', 'show_initials', 'wrap_titles', 'weather_on_dates', 'show_locations'],
  agenda: ['fill_events', 'show_initials', 'wrap_titles', 'weather_on_dates', 'show_locations'],
  days: ['fill_events', 'show_initials', 'wrap_titles', 'weather_on_dates', 'show_locations'],
  stars: ['show_title'],
  photo: ['show_time', 'show_date', 'show_weather', 'show_forecast', 'show_photo_date', 'rounded_corners'],
}

/** Which corner options apply to which component: only the photo frame has overlays to place. */
export const PANE_CORNERS: Record<LayoutComponent, readonly PaneCornerKey[]> = {
  month: [],
  week: [],
  week_parts: [],
  agenda: [],
  days: [],
  stars: [],
  photo: ['time_corner', 'date_corner', 'forecast_corner', 'photo_date_corner'],
}

/** The options of a layout, by component. They are shared by both arrangements: they are style, where a day grid's shape is geometry. */
export type LayoutOptions = Partial<Record<LayoutComponent, PaneOptions>>

/** What the editor sends as the body of a create or an edit. */
export interface CustomLayoutInput {
  name: string
  landscape: LayoutArrangement
  portrait: LayoutArrangement
  /** Only the options that differ from the defaults are kept. A body without it means none. */
  options: LayoutOptions
  /**
   * The photo feed a photo pane draws from (a source such as `unsplash`, or one of the config's `photos.feeds`), or null for the display's own choice. It is only
   * meaningful with a photo pane: a layout without one is stored with null, whatever was sent. A body without it means null.
   */
  photo_feed?: string | null
}

/** A layout as stored and served. */
export interface CustomLayout extends CustomLayoutInput {
  /** Always present once stored: null when the layout leaves the feed to the display. */
  photo_feed: string | null
  id: string
  /** ISO 8601 instants. */
  created_at: string
  updated_at: string
}

/** What the control service needs to know of a layout: which one it is, and what it shows. */
export interface LayoutSummary {
  id: string
  name: string
  components: LayoutComponent[]
  /** The photo feed the layout's photo pane draws from, or null for the display's own choice. */
  photo_feed: string | null
}

const size = z.number()
  .int('must be a whole number')
  .min(MIN_LAYOUT_SIZE, `must be from ${MIN_LAYOUT_SIZE} to ${MAX_LAYOUT_SIZE}`)
  .max(MAX_LAYOUT_SIZE, `must be from ${MIN_LAYOUT_SIZE} to ${MAX_LAYOUT_SIZE}`)

const gridCount = (min: number, max: number) => z.number()
  .int('must be a whole number')
  .min(min, `must be from ${min} to ${max}`)
  .max(max, `must be from ${min} to ${max}`)

const gridSchema = z.strictObject({
  rows: gridCount(MIN_DAY_GRID_ROWS, MAX_DAY_GRID_ROWS),
  columns: gridCount(MIN_DAY_GRID_COLUMNS, MAX_DAY_GRID_COLUMNS),
  start: z.enum(DAY_GRID_STARTS, { error: `must be ${DAY_GRID_STARTS.join(' or ')}` }),
})

const starGridSchema = z.strictObject({
  rows: gridCount(MIN_STAR_GRID_ROWS, MAX_STAR_GRID_ROWS),
  columns: gridCount(MIN_STAR_GRID_COLUMNS, MAX_STAR_GRID_COLUMNS),
})

const paneSchema = z.strictObject({
  component: z.enum(LAYOUT_COMPONENTS, { error: `must be ${LAYOUT_COMPONENTS.slice(0, -1).join(', ')} or ${LAYOUT_COMPONENTS.at(-1)}` }),
  size,
  grid: gridSchema.optional(),
  star_grid: starGridSchema.optional(),
})

const rowSchema = z.strictObject({
  size,
  panes: z.array(paneSchema)
    .min(1, 'must have at least one pane')
    .max(MAX_LAYOUT_PANES_PER_ROW, `must have at most ${MAX_LAYOUT_PANES_PER_ROW} panes`),
})

const arrangementSchema = z.strictObject({
  rows: z.array(rowSchema)
    .min(1, 'must have at least one row')
    .max(MAX_LAYOUT_ROWS, `must have at most ${MAX_LAYOUT_ROWS} rows`),
})

const nameSchema = z.string().trim().min(1, 'must not be empty').max(MAX_LAYOUT_NAME, `must be at most ${MAX_LAYOUT_NAME} characters`)

const optionFlag = z.boolean({ error: 'must be true or false' }).optional()

const cornerOption = z.enum(OVERLAY_CORNERS, { error: `must be ${OVERLAY_CORNERS.slice(0, -1).join(', ')} or ${OVERLAY_CORNERS.at(-1)}` }).optional()

const styleOption = z.enum(PANE_STYLES, { error: `must be ${PANE_STYLES.slice(0, -1).join(', ')} or ${PANE_STYLES.at(-1)}` }).optional()

const paneOptionsSchema = z.strictObject({
  show_title: optionFlag,
  show_sidebar: optionFlag,
  show_hours: optionFlag,
  fill_events: optionFlag,
  show_initials: optionFlag,
  wrap_titles: optionFlag,
  show_time: optionFlag,
  show_date: optionFlag,
  show_weather: optionFlag,
  show_forecast: optionFlag,
  show_photo_date: optionFlag,
  rounded_corners: optionFlag,
  weather_on_dates: optionFlag,
  show_locations: optionFlag,
  time_corner: cornerOption,
  date_corner: cornerOption,
  forecast_corner: cornerOption,
  photo_date_corner: cornerOption,
  style: styleOption,
})

const optionsSchema = z.strictObject({
  month: paneOptionsSchema.optional(),
  week: paneOptionsSchema.optional(),
  week_parts: paneOptionsSchema.optional(),
  agenda: paneOptionsSchema.optional(),
  days: paneOptionsSchema.optional(),
  stars: paneOptionsSchema.optional(),
  photo: paneOptionsSchema.optional(),
})

const inputShape = {
  name: nameSchema,
  landscape: arrangementSchema,
  portrait: arrangementSchema,
  // Optional in what is sent, so a client from before the options still works; always there once parsed.
  options: optionsSchema.default({}),
  // Optional and nullable in what is sent, so a client from before photo feeds still works; always there (null or a feed) once parsed.
  photo_feed: photoFeedIdSchema.nullable().optional().transform(feed => feed ?? null),
}

/** Every component of an arrangement, in the order they are drawn (rows top to bottom, panes left to right). */
function panesOf(arrangement: LayoutArrangement): LayoutPane[] {
  return arrangement.rows.flatMap(row => row.panes)
}

/** The rules that cut across fields: no component twice in an arrangement, the same components in both, a grid on the day grid pane only, a star grid on the star chart pane only, and options only where they apply. */
function checkArrangements(value: CustomLayoutInput, ctx: z.RefinementCtx): void {
  const sets = {} as Record<'landscape' | 'portrait', Set<LayoutComponent>>
  for (const which of ['landscape', 'portrait'] as const) {
    const seen = new Set<LayoutComponent>()
    value[which].rows.forEach((row, r) => row.panes.forEach((pane, p) => {
      if (seen.has(pane.component)) {
        ctx.addIssue({ code: 'custom', path: [which, 'rows', r, 'panes', p, 'component'], message: `must not be used twice (${pane.component} is already in the ${which} arrangement)` })
      }
      seen.add(pane.component)
      if (pane.component === 'days' && !pane.grid) {
        ctx.addIssue({ code: 'custom', path: [which, 'rows', r, 'panes', p, 'grid'], message: 'must have a grid (rows, columns and start) on a days pane' })
      }
      if (pane.component !== 'days' && pane.grid) {
        ctx.addIssue({ code: 'custom', path: [which, 'rows', r, 'panes', p, 'grid'], message: `must not be set on a ${pane.component} pane, only on a days pane` })
      }
      if (pane.component === 'stars' && !pane.star_grid) {
        ctx.addIssue({ code: 'custom', path: [which, 'rows', r, 'panes', p, 'star_grid'], message: 'must have a star grid (rows and columns) on a stars pane' })
      }
      if (pane.component !== 'stars' && pane.star_grid) {
        ctx.addIssue({ code: 'custom', path: [which, 'rows', r, 'panes', p, 'star_grid'], message: `must not be set on a ${pane.component} pane, only on a stars pane` })
      }
    }))
    sets[which] = seen
  }
  const missing = LAYOUT_COMPONENTS.filter(component => sets.landscape.has(component) !== sets.portrait.has(component))
  if (missing.length > 0) {
    ctx.addIssue({ code: 'custom', path: ['portrait'], message: `must show the same components as landscape (they differ on ${missing.join(', ')})` })
  }
  for (const component of LAYOUT_COMPONENTS) {
    const set = value.options[component]
    if (!set) continue
    if (!sets.landscape.has(component)) {
      ctx.addIssue({ code: 'custom', path: ['options', component], message: `must not be set when the layout does not show a ${component} pane` })
      continue
    }
    for (const key of PANE_OPTION_KEYS) {
      if (set[key] !== undefined && !PANE_OPTIONS[component].includes(key)) {
        ctx.addIssue({ code: 'custom', path: ['options', component, key], message: `must not be set on a ${component} pane` })
      }
    }
    for (const key of PANE_CORNER_KEYS) {
      if (set[key] !== undefined && !PANE_CORNERS[component].includes(key)) {
        ctx.addIssue({ code: 'custom', path: ['options', component, key], message: `must not be set on a ${component} pane` })
      }
    }
    if (set.style !== undefined && !isStyledComponent(component)) {
      ctx.addIssue({ code: 'custom', path: ['options', component, 'style'], message: `must not be set on a ${component} pane` })
    }
  }
}

/**
 * The body of a create or an edit. Strict, so a typo is rejected. Both
 * arrangements must hold exactly the same components, each once, because the
 * server decides things like "does this layout show a week?" without knowing
 * which way up the device is.
 */
export const customLayoutInputSchema = z.strictObject(inputShape).superRefine(checkArrangements)

/** A layout as the server stores and serves it: the input, its id and when it was made and last changed. */
export const customLayoutSchema = z.strictObject({
  id: layoutIdSchema,
  ...inputShape,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
}).superRefine(checkArrangements)

/** The options `component` is drawn with in `layout`: the defaults, with what the layout sets over them. */
export function paneOptions(layout: Pick<CustomLayoutInput, 'options'> | null | undefined, component: LayoutComponent): ResolvedPaneOptions {
  return { ...DEFAULT_PANE_OPTIONS, ...layout?.options?.[component] }
}

/** The components in a layout or an arrangement, in `LAYOUT_COMPONENTS` order and without repeats. */
export function layoutComponents(layout: CustomLayoutInput | LayoutArrangement): LayoutComponent[] {
  const panes = 'rows' in layout ? panesOf(layout) : [...panesOf(layout.landscape), ...panesOf(layout.portrait)]
  const used = new Set(panes.map(pane => pane.component))
  return LAYOUT_COMPONENTS.filter(component => used.has(component))
}

/** Every day grid in a layout or an arrangement, in the order the panes are drawn (landscape's first, for a whole layout). */
export function layoutDayGrids(layout: CustomLayoutInput | LayoutArrangement): DayGrid[] {
  const panes = 'rows' in layout ? panesOf(layout) : [...panesOf(layout.landscape), ...panesOf(layout.portrait)]
  return panes.flatMap(pane => pane.component === 'days' && pane.grid ? [pane.grid] : [])
}

/** What the control service and the clients' view helpers need of a layout. Cheap, so call it where it is needed. */
export function layoutSummary(layout: CustomLayoutInput & { id: string }): LayoutSummary {
  return { id: layout.id, name: layout.name, components: layoutComponents(layout), photo_feed: layout.photo_feed ?? null }
}

/**
 * The photo feed to keep for a layout: what it names, or null for the display's
 * own choice, and always null when the layout has no photo pane, because a feed
 * means nothing without one. A layout that loses its photo pane on an edit
 * therefore loses its feed quietly, rather than the save being refused.
 */
export function layoutPhotoFeed(layout: CustomLayoutInput): string | null {
  return layoutComponents(layout).includes('photo') ? layout.photo_feed ?? null : null
}

/** Anything that knows its components: a summary, or a whole layout through `layoutSummary`. */
type HasComponents = Pick<LayoutSummary, 'components'>

export const layoutHas = (layout: HasComponents, component: LayoutComponent): boolean => layout.components.includes(component)

/** Whether the layout shows a week: the week or the week by part of day. */
export const layoutShowsWeek = (layout: HasComponents): boolean => layoutHas(layout, 'week') || layoutHas(layout, 'week_parts')
export const layoutShowsMonth = (layout: HasComponents): boolean => layoutHas(layout, 'month')
export const layoutShowsPhotos = (layout: HasComponents): boolean => layoutHas(layout, 'photo')
/** Whether the layout shows any calendar component, which is what a special day's takeover changes. The photo frame and the star chart are not calendars. */
export const layoutShowsCalendar = (layout: HasComponents): boolean => LAYOUT_COMPONENTS.some(component => component !== 'photo' && component !== 'stars' && layoutHas(layout, component))
/** Whether the layout shows the star chart. */
export const layoutShowsStars = (layout: HasComponents): boolean => layoutHas(layout, 'stars')

/** Whether `view` shows photos: the built-in ones, or a custom layout with a photo pane. */
export const viewShowsPhotos = (view: View, layout: HasComponents | null | undefined): boolean =>
  showsPhotos(view) || (view === 'custom' && !!layout && layoutShowsPhotos(layout))

/** Whether `view` shows one week, so it follows the pinned week: a week view, or a custom layout with a week. */
export const viewShowsWeek = (view: View, layout: HasComponents | null | undefined): boolean =>
  (WEEK_VIEWS as readonly View[]).includes(view) || (view === 'custom' && !!layout && layoutShowsWeek(layout))

/** Whether `view` shows a month, so it follows the pinned month: the month view, or a custom layout with a month. */
export const viewShowsMonth = (view: View, layout: HasComponents | null | undefined): boolean =>
  view === 'month' || (view === 'custom' && !!layout && layoutShowsMonth(layout))

/** A pane carried to the other orientation with a new `size`. A day grid or a star chart turns with it, so its rows and columns swap (a day grid's start is kept). */
function turnedPane(pane: LayoutPane, size: number): LayoutPane {
  const turned: LayoutPane = { component: pane.component, size }
  if (pane.grid) turned.grid = { rows: pane.grid.columns, columns: pane.grid.rows, start: pane.grid.start }
  if (pane.star_grid) turned.star_grid = { rows: pane.star_grid.columns, columns: pane.star_grid.rows }
  return turned
}

/**
 * The portrait arrangement a new layout starts from: the landscape one turned
 * on its side, so rows become columns and `[photo | week]` becomes the photo
 * above the week, which is what the week and photo view does. A single row of
 * panes becomes a column of rows, and a column of rows becomes one row. A true
 * grid takes its j-th pane of every row as the j-th portrait row (that row is as
 * tall as the largest of them, and each pane is as wide as its old row was
 * tall). Always valid, with the same components.
 */
export function transposeArrangement(arrangement: LayoutArrangement): LayoutArrangement {
  const { rows } = arrangement
  if (rows.length === 1) {
    return { rows: rows[0]!.panes.map(pane => ({ size: pane.size, panes: [turnedPane(pane, MIN_LAYOUT_SIZE)] })) }
  }
  if (rows.every(row => row.panes.length === 1)) {
    return { rows: [{ size: MIN_LAYOUT_SIZE, panes: rows.map(row => turnedPane(row.panes[0]!, row.size)) }] }
  }
  const columns = Math.max(...rows.map(row => row.panes.length))
  const turned: LayoutRow[] = []
  for (let j = 0; j < columns; j++) {
    const panes: LayoutPane[] = []
    let tallest = MIN_LAYOUT_SIZE
    for (const row of rows) {
      const pane = row.panes[j]
      if (!pane) continue
      panes.push(turnedPane(pane, row.size))
      tallest = Math.max(tallest, pane.size)
    }
    turned.push({ size: tallest, panes })
  }
  return { rows: turned }
}
