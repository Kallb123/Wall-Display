import { z } from 'zod'
import { WEEK_VIEWS, layoutIdSchema, showsPhotos } from './display'
import type { View } from './display'
import { WALL_FONTS } from './fonts'
import type { WallFont } from './fonts'
import { photoFeedIdSchema } from './photos'
import { isStyledComponent, PANE_STYLES } from './styles'
import { MAX_TILES } from './tiles'
import type { PaneStyle } from './styles'

// Custom layouts (PR 5.17): the view components a user arranges into rows and
// panes, kept in a shared library and shown by the `custom` view. This is the
// model and the pure helpers around it. Every layout holds two arrangements,
// one for a landscape wall and one for a portrait wall, edited independently.
// Pure: no I/O, no Vue, so the server, the display and the editors share it.

export { LAYOUT_ID_PATTERN, layoutIdSchema } from './display'

/**
 * The Tiles panes a layout can place (Home Assistant entity tiles, issue 73):
 * up to four, so some tiles can sit in one corner and others elsewhere. Each is
 * a component of its own, with its own place, its own choice of tiles and its
 * own look. All four are drawn the same way.
 */
export const TILES_COMPONENTS = ['tiles', 'tiles_2', 'tiles_3', 'tiles_4'] as const
export type TilesComponent = (typeof TILES_COMPONENTS)[number]

/** Whether `component` is one of the Tiles panes. */
export const isTilesComponent = (component: string): component is TilesComponent => (TILES_COMPONENTS as readonly string[]).includes(component)

/**
 * The components a layout can place. Each at most once per layout. Most are
 * also a `View` of their own, but `days` (the day grid), `today` (the month's
 * today panel on its own), `stars` (the star
 * chart, PR 5.20) and the `TILES_COMPONENTS` are layout
 * components only: they have no view to choose, and exist only inside a custom
 * layout.
 */
export const LAYOUT_COMPONENTS = ['month', 'week', 'week_parts', 'agenda', 'days', 'today', 'stars', ...TILES_COMPONENTS, 'photo', 'night'] as const
export type LayoutComponent = (typeof LAYOUT_COMPONENTS)[number]

/**
 * The first tile of a day grid: today, or the first day of the week that today
 * is in (the display's `week_start`). `month` is the whole month that today is
 * in, in weeks: seven columns, and as many rows as the month needs, whatever
 * the grid's own `rows` and `columns` are (`dayGridShape`).
 */
export const DAY_GRID_STARTS = ['today', 'week', 'month'] as const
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

/**
 * Layers (issue 184): panes that float over the rows, so a small tile can sit
 * over part of a bigger view without the rows below moving. A layer is a grid of
 * `LAYER_COLUMNS` by `LAYER_ROWS` cells laid over the whole stage, and each of
 * its tiles covers a block of whole cells. Tiles in one layer never overlap;
 * each layer is drawn over the rows and over the layers before it. Where a layer
 * has no tile, what is under it shows through.
 */
export const LAYER_COLUMNS = 6
export const LAYER_ROWS = 6
/** The most layers an arrangement may have over its rows. */
export const MAX_LAYOUT_LAYERS = 3

/** One pane of a layer: a component over the cells from (`x`, `y`), `width` cells across and `height` down, counted from the top left. */
export interface LayoutTile {
  component: LayoutComponent
  x: number
  y: number
  width: number
  height: number
  /** As on a pane: required on a `days` tile and not allowed on any other. */
  grid?: DayGrid
  /** As on a pane: required on a `stars` tile and not allowed on any other. */
  star_grid?: StarGrid
}

/** A layer of tiles over the rows. */
export interface LayoutLayer {
  tiles: LayoutTile[]
}

/** The rows of one orientation, top to bottom, and the layers over them, bottom to top. A layout without layers leaves `layers` out. */
export interface LayoutArrangement {
  rows: LayoutRow[]
  layers?: LayoutLayer[]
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
 * The next event (`show_next_event`, off unless turned on) has a corner of its own
 * as well, and `show_next_location` adds where it is under its title.
 * `blink_colon` is whether the colon of the photo frame's time blinks, on for one
 * second and off for the next (off unless turned on).
 * `rounded_corners` is whether the photo pane's corners are
 * rounded where they are not the stage's own, on unless turned off. `weather_on_dates` is whether a
 * calendar pane draws the day's forecast next to its dates, which for a
 * full-screen view is the display's preference of the same name. `show_locations` is
 * whether a calendar pane draws an event's location under its title where there
 * is room, which for a full-screen view is the display's `show_locations`. `start_today`
 * is whether the week, by the hour or by part of day, starts at today and runs on from there, in
 * place of showing the whole week that today is in (off unless turned on). `show_dates_title`
 * is whether the day grid has a title, the month or the dates it shows, and
 * `weekdays_on_top` whether its weekdays are named once above the columns, in
 * place of on every tile, which needs seven columns (both off unless turned on). Not every option
 * means something to every component (`PANE_OPTIONS`).
 */
export const PANE_OPTION_KEYS = ['show_title', 'show_sidebar', 'show_hours', 'fill_events', 'show_initials', 'wrap_titles', 'show_time', 'show_date', 'show_weather', 'show_forecast', 'show_photo_date', 'show_next_event', 'show_next_location', 'blink_colon', 'rounded_corners', 'weather_on_dates', 'show_locations', 'start_today', 'show_dates_title', 'weekdays_on_top'] as const
export type PaneOptionKey = (typeof PANE_OPTION_KEYS)[number]

/**
 * Where an overlay of the photo frame sits: a corner of its pane, or `auto`,
 * which is the corner the page walks round against burn-in (the top left when
 * the display has burn-in shifting off). Two overlays in the same corner share
 * one pill.
 */
export const OVERLAY_CORNERS = ['auto', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const
export type OverlayCorner = (typeof OVERLAY_CORNERS)[number]

/** The pane options that are a corner rather than on or off: where the photo frame's time (with the weather), its date, its forecast, the photo's date and the next event sit. */
export const PANE_CORNER_KEYS = ['time_corner', 'date_corner', 'forecast_corner', 'photo_date_corner', 'next_event_corner'] as const
export type PaneCornerKey = (typeof PANE_CORNER_KEYS)[number]

/**
 * How big an overlay of the photo frame is drawn (issue 185), smallest to
 * largest. `m` is the size it has always had; the others scale it up or down
 * (`OVERLAY_SIZE_SCALES`, in `app/utils/photoOverlay.ts`).
 */
export const OVERLAY_SIZES = ['xxs', 'xs', 's', 'm', 'l', 'xl', 'xxl'] as const
export type OverlaySize = (typeof OVERLAY_SIZES)[number]

/** The pane options that are a size: how big the photo frame's time, weather, date, forecast, photo date and next event are each drawn. */
export const PANE_SIZE_KEYS = ['time_size', 'weather_size', 'date_size', 'forecast_size', 'photo_date_size', 'next_event_size'] as const
export type PaneSizeKey = (typeof PANE_SIZE_KEYS)[number]

/**
 * The pane option that is a style (PR 5.7a): `display` follows the wall's
 * style for the pane's component, `soft` or `classic` fixes it. It applies to
 * the styled components and not to the photo (`isStyledComponent`).
 */
export type PaneStyleOption = { style: PaneStyle }

/**
 * The pane option that chooses tiles: which of the Home Assistant tiles made on
 * Settings > Layouts a Tiles pane draws, by id. Left out (null once
 * resolved), the pane draws every tile of its display that no other Tiles pane
 * of the layout chose (`tilesChosenElsewhere`). A chosen tile is still
 * drawn only on the displays it is set for, and only while its conditions
 * hold, in the tile list's order.
 */
export type PaneTilesOption = { tile_ids: string[] }

/** The most tiles a pane can choose or style: as many as there can be. */
export const MAX_PANE_TILE_IDS = MAX_TILES

/**
 * How one tile is drawn in a layout's `tiles` pane: its size (the pane's
 * `tile_size` when left out), and how opaque its card's background and its
 * icon, label and value are, in percent (100 when left out).
 */
export type PaneTileStyle = { size?: OverlaySize, background_opacity?: number, foreground_opacity?: number }

/**
 * The pane options that style the `tiles` pane (they apply to it alone). The
 * size every tile is drawn at; how opaque the pane's own background (seen when
 * it floats over other panes) and everything drawn on it are, in percent; and,
 * by tile id, what one tile changes of that (`PaneTileStyle`).
 */
export type PaneTileStyleOptions = {
  tile_size: OverlaySize
  background_opacity: number
  foreground_opacity: number
  tile_styles: Record<string, PaneTileStyle>
}

/** The keys of `PaneTileStyleOptions`, which only a `tiles` pane may set. */
export const PANE_TILE_STYLE_KEYS = ['tile_size', 'background_opacity', 'foreground_opacity', 'tile_styles'] as const

/**
 * What a card is drawn on: `theme`, the theme's tile colour with its text
 * colours, or `glass`, dark frosted glass that blurs what is behind it, with
 * white text, which reads over any photo. The Tiles pane's cards
 * (`card_style`) start as the theme's, and the photo frame's overlay pills
 * (`overlay_style`) as glass, which is how each has always been drawn.
 */
export const CARD_STYLES = ['theme', 'glass'] as const
export type CardStyle = (typeof CARD_STYLES)[number]

/** The pane options that are a card style, and the one component each applies to. */
export const PANE_CARD_STYLE_KEYS = { card_style: 'tiles', overlay_style: 'photo' } as const satisfies Record<string, LayoutComponent>
export type PaneCardStyleKey = keyof typeof PANE_CARD_STYLE_KEYS

/**
 * How the digits of the photo frame's time change, one at a time as each does:
 * `none`, at once, as they always have; `fade`, the old melting into the new;
 * `slide`, the new pushing the old up and out; `roll`, a wheel of digits that
 * spins a whole turn and settles; `flip`, the falling flaps of a split-flap
 * board, which also puts each digit on a card.
 */
export const TIME_ANIMATIONS = ['none', 'fade', 'slide', 'roll', 'flip'] as const
export type TimeAnimation = (typeof TIME_ANIMATIONS)[number]

/** The pane option that is a time animation. It applies to the photo frame alone. */
export type PaneTimeAnimationOption = { time_animation: TimeAnimation }

/** The fewest and the most days side by side in a `week` pane, and how many it has unless told otherwise. */
export const MIN_WEEK_DAYS = 1
export const MAX_WEEK_DAYS = 7

/** The pane option that is how many days a `week` pane shows, from the week's first day or, with `start_today`, from today. It applies to that component alone. */
export type PaneDayCountOption = { day_count: number }

/** The fewest and the most days a `today` pane lists, counting today, and how many it has unless told otherwise. */
export const MIN_PANEL_DAYS = 1
export const MAX_PANEL_DAYS = 7
export const DEFAULT_PANEL_DAYS = 4

/** The pane option that is how many days a `today` pane lists: today and the ones after it, fewer where they do not fit. It applies to that component alone. */
export type PanePanelDaysOption = { panel_days: number }

/** The options set on a pane. A key that is left out has its default (`DEFAULT_PANE_OPTIONS`). */
export type PaneOptions = Partial<Record<PaneOptionKey, boolean> & Record<PaneCornerKey, OverlayCorner> & Record<PaneSizeKey, OverlaySize> & PaneStyleOption & PaneTilesOption & PaneTileStyleOptions & Record<PaneCardStyleKey, CardStyle> & PaneTimeAnimationOption & PaneDayCountOption & PanePanelDaysOption>

/** The options a view draws by: every key present. `tile_ids` is null for every tile. */
export type ResolvedPaneOptions = Record<PaneOptionKey, boolean> & Record<PaneCornerKey, OverlayCorner> & Record<PaneSizeKey, OverlaySize> & PaneStyleOption & { tile_ids: string[] | null } & PaneTileStyleOptions & Record<PaneCardStyleKey, CardStyle> & PaneTimeAnimationOption & PaneDayCountOption & PanePanelDaysOption

/** What a pane looks like when nothing is set, and what every full-screen view uses, except that the full-screen photo frame adds the next event (`PHOTO_FRAME_OPTIONS`). The photo frame shows the time and the weather in the walking corner, at the middle size, on glass, with no animation, and no date, no forecast, no photo date and no next event. Tiles are drawn on the theme's cards. */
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
  show_next_event: false,
  show_next_location: false,
  blink_colon: false,
  rounded_corners: true,
  weather_on_dates: true,
  show_locations: true,
  start_today: false,
  show_dates_title: false,
  weekdays_on_top: false,
  time_corner: 'auto',
  date_corner: 'auto',
  forecast_corner: 'auto',
  photo_date_corner: 'auto',
  next_event_corner: 'auto',
  time_size: 'm',
  weather_size: 'm',
  date_size: 'm',
  forecast_size: 'm',
  photo_date_size: 'm',
  next_event_size: 'm',
  style: 'display',
  tile_ids: null,
  tile_size: 'm',
  background_opacity: 100,
  foreground_opacity: 100,
  tile_styles: {},
  card_style: 'theme',
  overlay_style: 'glass',
  time_animation: 'none',
  day_count: MAX_WEEK_DAYS,
  panel_days: DEFAULT_PANEL_DAYS,
}

/** What the photo frame view (not a layout's photo pane) draws by: the defaults, and the next event, in the time's pill. */
export const PHOTO_FRAME_OPTIONS: ResolvedPaneOptions = { ...DEFAULT_PANE_OPTIONS, show_next_event: true }

/** None, for each of the Tiles panes: their options are not on-or-off, corners or overlay sizes. */
const NO_TILES_PANE_OPTIONS = { tiles: [], tiles_2: [], tiles_3: [], tiles_4: [] } as const satisfies Record<TilesComponent, readonly never[]>

/** Which on-or-off options apply to which component. The editor offers these and the schema refuses any other. */
export const PANE_OPTIONS: Record<LayoutComponent, readonly PaneOptionKey[]> = {
  month: ['show_title', 'show_sidebar', 'fill_events', 'show_initials', 'wrap_titles', 'weather_on_dates', 'show_locations'],
  week: ['show_title', 'start_today', 'show_hours', 'weather_on_dates', 'show_locations'],
  week_parts: ['show_title', 'start_today', 'fill_events', 'show_initials', 'wrap_titles', 'weather_on_dates', 'show_locations'],
  agenda: ['fill_events', 'show_initials', 'wrap_titles', 'weather_on_dates', 'show_locations'],
  days: ['show_dates_title', 'weekdays_on_top', 'fill_events', 'show_initials', 'wrap_titles', 'weather_on_dates', 'show_locations'],
  today: ['fill_events', 'show_initials', 'wrap_titles', 'show_weather', 'show_locations'],
  stars: ['show_title'],
  ...NO_TILES_PANE_OPTIONS,
  photo: ['show_time', 'show_date', 'show_weather', 'show_forecast', 'show_photo_date', 'show_next_event', 'show_next_location', 'blink_colon', 'rounded_corners'],
  night: [],
}

/** Which corner options apply to which component: only the photo frame has overlays to place. */
export const PANE_CORNERS: Record<LayoutComponent, readonly PaneCornerKey[]> = {
  month: [],
  week: [],
  week_parts: [],
  agenda: [],
  days: [],
  today: [],
  stars: [],
  ...NO_TILES_PANE_OPTIONS,
  photo: ['time_corner', 'date_corner', 'forecast_corner', 'photo_date_corner', 'next_event_corner'],
  night: [],
}

/** Which size options apply to which component: only the photo frame has overlays to size. */
export const PANE_SIZES: Record<LayoutComponent, readonly PaneSizeKey[]> = {
  month: [],
  week: [],
  week_parts: [],
  agenda: [],
  days: [],
  today: [],
  stars: [],
  ...NO_TILES_PANE_OPTIONS,
  photo: ['time_size', 'weather_size', 'date_size', 'forecast_size', 'photo_date_size', 'next_event_size'],
  night: [],
}

/** The options of a layout, by component. They are shared by both arrangements: they are style, where a day grid's shape is geometry. */
export type LayoutOptions = Partial<Record<LayoutComponent, PaneOptions>>

/** What a layout can choose a font for: the time on the photo frame, the agenda and the night view, and the numbers of the days in the calendars. */
export const LAYOUT_FONT_KEYS = ['clock', 'day_numbers'] as const
export type LayoutFontKey = (typeof LAYOUT_FONT_KEYS)[number]

/** A layout's own fonts. One that is left out is the theme's. */
export type LayoutFonts = Partial<Record<LayoutFontKey, WallFont>>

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
  /** The fonts of the clock and the day numbers, across every pane. A layout that uses the theme's for both leaves it out. */
  fonts?: LayoutFonts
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
  start: z.enum(DAY_GRID_STARTS, { error: `must be ${DAY_GRID_STARTS.slice(0, -1).join(', ')} or ${DAY_GRID_STARTS.at(-1)}` }),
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

const cell = (max: number) => z.number()
  .int('must be a whole number')
  .min(0, `must be from 0 to ${max - 1}`)
  .max(max - 1, `must be from 0 to ${max - 1}`)

const span = (max: number) => z.number()
  .int('must be a whole number')
  .min(1, `must be from 1 to ${max}`)
  .max(max, `must be from 1 to ${max}`)

const tileSchema = z.strictObject({
  component: paneSchema.shape.component,
  x: cell(LAYER_COLUMNS),
  y: cell(LAYER_ROWS),
  width: span(LAYER_COLUMNS),
  height: span(LAYER_ROWS),
  grid: gridSchema.optional(),
  star_grid: starGridSchema.optional(),
})

const layerSchema = z.strictObject({
  tiles: z.array(tileSchema).min(1, 'must have at least one tile'),
})

const arrangementSchema = z.strictObject({
  rows: z.array(rowSchema)
    .min(1, 'must have at least one row')
    .max(MAX_LAYOUT_ROWS, `must have at most ${MAX_LAYOUT_ROWS} rows`),
  layers: z.array(layerSchema)
    .max(MAX_LAYOUT_LAYERS, `must have at most ${MAX_LAYOUT_LAYERS} layers`)
    .optional(),
})

const nameSchema = z.string().trim().min(1, 'must not be empty').max(MAX_LAYOUT_NAME, `must be at most ${MAX_LAYOUT_NAME} characters`)

const optionFlag = z.boolean({ error: 'must be true or false' }).optional()

const cornerOption = z.enum(OVERLAY_CORNERS, { error: `must be ${OVERLAY_CORNERS.slice(0, -1).join(', ')} or ${OVERLAY_CORNERS.at(-1)}` }).optional()

const sizeOption = z.enum(OVERLAY_SIZES, { error: `must be ${OVERLAY_SIZES.slice(0, -1).join(', ')} or ${OVERLAY_SIZES.at(-1)}` }).optional()

const opacityOption = z.number({ error: 'must be a percentage' })
  .int('must be a whole number')
  .min(0, 'must be from 0 to 100')
  .max(100, 'must be from 0 to 100')
  .optional()

const tileIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'must be tile ids')

const paneTileStyleSchema = z.strictObject({
  size: sizeOption,
  background_opacity: opacityOption,
  foreground_opacity: opacityOption,
})

const cardStyleOption = z.enum(CARD_STYLES, { error: `must be ${CARD_STYLES.join(' or ')}` }).optional()

const timeAnimationOption = z.enum(TIME_ANIMATIONS, { error: `must be ${TIME_ANIMATIONS.slice(0, -1).join(', ')} or ${TIME_ANIMATIONS.at(-1)}` }).optional()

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
  show_next_event: optionFlag,
  show_next_location: optionFlag,
  blink_colon: optionFlag,
  rounded_corners: optionFlag,
  weather_on_dates: optionFlag,
  show_locations: optionFlag,
  start_today: optionFlag,
  show_dates_title: optionFlag,
  weekdays_on_top: optionFlag,
  time_corner: cornerOption,
  date_corner: cornerOption,
  forecast_corner: cornerOption,
  photo_date_corner: cornerOption,
  next_event_corner: cornerOption,
  time_size: sizeOption,
  weather_size: sizeOption,
  date_size: sizeOption,
  forecast_size: sizeOption,
  photo_date_size: sizeOption,
  next_event_size: sizeOption,
  style: styleOption,
  tile_ids: z.array(tileIdSchema)
    .min(1, 'must choose at least one tile (or be left out for every tile)')
    .max(MAX_PANE_TILE_IDS, `must choose at most ${MAX_PANE_TILE_IDS} tiles`)
    .refine(ids => new Set(ids).size === ids.length, 'must not choose a tile twice')
    .optional(),
  tile_size: sizeOption,
  background_opacity: opacityOption,
  foreground_opacity: opacityOption,
  tile_styles: z.record(tileIdSchema, paneTileStyleSchema)
    .refine(styles => Object.keys(styles).length <= MAX_PANE_TILE_IDS, `must style at most ${MAX_PANE_TILE_IDS} tiles`)
    .optional(),
  card_style: cardStyleOption,
  overlay_style: cardStyleOption,
  time_animation: timeAnimationOption,
  day_count: gridCount(MIN_WEEK_DAYS, MAX_WEEK_DAYS).optional(),
  panel_days: gridCount(MIN_PANEL_DAYS, MAX_PANEL_DAYS).optional(),
})

const optionsSchema = z.strictObject({
  month: paneOptionsSchema.optional(),
  week: paneOptionsSchema.optional(),
  week_parts: paneOptionsSchema.optional(),
  agenda: paneOptionsSchema.optional(),
  days: paneOptionsSchema.optional(),
  today: paneOptionsSchema.optional(),
  stars: paneOptionsSchema.optional(),
  tiles: paneOptionsSchema.optional(),
  tiles_2: paneOptionsSchema.optional(),
  tiles_3: paneOptionsSchema.optional(),
  tiles_4: paneOptionsSchema.optional(),
  photo: paneOptionsSchema.optional(),
  night: paneOptionsSchema.optional(),
})

const fontOption = z.enum(WALL_FONTS, { error: `must be ${WALL_FONTS.slice(0, -1).join(', ')} or ${WALL_FONTS.at(-1)}` }).optional()

const inputShape = {
  name: nameSchema,
  landscape: arrangementSchema,
  portrait: arrangementSchema,
  // Optional in what is sent, so a client from before the options still works; always there once parsed.
  options: optionsSchema.default({}),
  // Optional and nullable in what is sent, so a client from before photo feeds still works; always there (null or a feed) once parsed.
  photo_feed: photoFeedIdSchema.nullable().optional().transform(feed => feed ?? null),
  fonts: z.strictObject({ clock: fontOption, day_numbers: fontOption }).optional(),
}

/** Every pane and tile of an arrangement, in the order they are drawn (rows top to bottom, panes left to right, then each layer's tiles). */
function panesOf(arrangement: LayoutArrangement): Array<LayoutPane | LayoutTile> {
  return [...arrangement.rows.flatMap(row => row.panes), ...(arrangement.layers ?? []).flatMap(layer => layer.tiles)]
}

/** Whether two tiles cover any cell in common. */
export function tilesOverlap(a: Pick<LayoutTile, 'x' | 'y' | 'width' | 'height'>, b: Pick<LayoutTile, 'x' | 'y' | 'width' | 'height'>): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/** Every pane or tile of an arrangement with the path to it, for the checks. */
function placesOf(arrangement: LayoutArrangement): Array<{ pane: LayoutPane | LayoutTile, path: (string | number)[] }> {
  return [
    ...arrangement.rows.flatMap((row, r) => row.panes.map((pane, p) => ({ pane, path: ['rows', r, 'panes', p] }))),
    ...(arrangement.layers ?? []).flatMap((layer, l) => layer.tiles.map((pane, t) => ({ pane, path: ['layers', l, 'tiles', t] }))),
  ]
}

/** Reports one broken rule, at `path`. */
type Refuse = (path: (string | number)[], message: string) => void

/** Refuses a pane whose component is already in `seen`, and a grid or star grid that is missing or on the wrong component. */
function checkPane(pane: LayoutPane | LayoutTile, which: 'landscape' | 'portrait', seen: ReadonlySet<LayoutComponent>, refuse: Refuse): void {
  const { component } = pane
  if (seen.has(component)) refuse(['component'], `must not be used twice (${component} is already in the ${which} arrangement)`)
  if (component === 'days' && !pane.grid) refuse(['grid'], 'must have a grid (rows, columns and start) on a days pane')
  if (component !== 'days' && pane.grid) refuse(['grid'], `must not be set on a ${component} pane, only on a days pane`)
  if (component === 'stars' && !pane.star_grid) refuse(['star_grid'], 'must have a star grid (rows and columns) on a stars pane')
  if (component !== 'stars' && pane.star_grid) refuse(['star_grid'], `must not be set on a ${component} pane, only on a stars pane`)
}

/** Refuses a tile that reaches outside the stage, or covers a cell of one before it in the layer. */
function checkTile(tile: LayoutTile, earlier: readonly LayoutTile[], refuse: Refuse): void {
  if (tile.x + tile.width > LAYER_COLUMNS) refuse(['width'], `must keep the tile inside the ${LAYER_COLUMNS} columns`)
  if (tile.y + tile.height > LAYER_ROWS) refuse(['height'], `must keep the tile inside the ${LAYER_ROWS} rows`)
  const clash = earlier.find(other => tilesOverlap(tile, other))
  if (clash) refuse([], `must not overlap ${clash.component} in the same layer`)
}

/** Checks one arrangement on its own, and returns the components in it. */
function checkArrangement(arrangement: LayoutArrangement, which: 'landscape' | 'portrait', refuse: Refuse): Set<LayoutComponent> {
  const seen = new Set<LayoutComponent>()
  for (const { pane, path } of placesOf(arrangement)) {
    checkPane(pane, which, seen, (at, message) => refuse([...path, ...at], message))
    seen.add(pane.component)
  }
  for (const [l, { tiles }] of (arrangement.layers ?? []).entries()) {
    for (const [t, tile] of tiles.entries()) {
      checkTile(tile, tiles.slice(0, t), (at, message) => refuse(['layers', l, 'tiles', t, ...at], message))
    }
  }
  return seen
}

/** The options that apply to one component alone, and which (`tiles` for every Tiles pane). */
const OPTION_OWNERS = {
  tile_ids: 'tiles',
  tile_size: 'tiles',
  background_opacity: 'tiles',
  foreground_opacity: 'tiles',
  tile_styles: 'tiles',
  time_animation: 'photo',
  day_count: 'week',
  panel_days: 'today',
  ...PANE_CARD_STYLE_KEYS,
} as const satisfies { [Key in 'tile_ids' | (typeof PANE_TILE_STYLE_KEYS)[number]]: 'tiles' } & Partial<Record<keyof PaneOptions, LayoutComponent>>

/** The options that mean nothing on a `component` pane, so may not be set on one. */
function foreignOptions(component: LayoutComponent): (keyof PaneOptions)[] {
  const owner = isTilesComponent(component) ? 'tiles' : component
  return [
    ...PANE_OPTION_KEYS.filter(key => !PANE_OPTIONS[component].includes(key)),
    ...PANE_CORNER_KEYS.filter(key => !PANE_CORNERS[component].includes(key)),
    ...PANE_SIZE_KEYS.filter(key => !PANE_SIZES[component].includes(key)),
    ...(isStyledComponent(component) ? [] : ['style' as const]),
    ...(Object.keys(OPTION_OWNERS) as (keyof typeof OPTION_OWNERS)[]).filter(key => OPTION_OWNERS[key] !== owner),
  ]
}

/** The rules that cut across fields: no component twice in an arrangement (rows and layers together), the same components in both, a grid on the day grid pane only, a star grid on the star chart pane only, layer tiles inside the stage and not overlapping, and options only where they apply. */
function checkArrangements(value: CustomLayoutInput, ctx: z.RefinementCtx): void {
  const refuse: Refuse = (path, message) => ctx.addIssue({ code: 'custom', path, message })
  const landscape = checkArrangement(value.landscape, 'landscape', (path, message) => refuse(['landscape', ...path], message))
  const portrait = checkArrangement(value.portrait, 'portrait', (path, message) => refuse(['portrait', ...path], message))

  const missing = LAYOUT_COMPONENTS.filter(component => landscape.has(component) !== portrait.has(component))
  if (missing.length > 0) refuse(['portrait'], `must show the same components as landscape (they differ on ${missing.join(', ')})`)

  for (const component of LAYOUT_COMPONENTS) {
    const options = value.options[component]
    if (!options) continue
    if (!landscape.has(component)) {
      refuse(['options', component], `must not be set when the layout does not show a ${component} pane`)
      continue
    }
    for (const key of foreignOptions(component)) {
      if (options[key] !== undefined) refuse(['options', component, key], `must not be set on a ${component} pane`)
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

/** The ids of the tiles that the layout's Tiles panes other than `component` chose, which a pane that chose none leaves to them. */
export function tilesChosenElsewhere(layout: Pick<CustomLayoutInput, 'options'> | null | undefined, component: TilesComponent): string[] {
  return TILES_COMPONENTS.filter(other => other !== component).flatMap(other => layout?.options?.[other]?.tile_ids ?? [])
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
/** The components that are not calendars: the photo frame, the star chart, the tiles and the night clock. */
const NOT_CALENDARS: readonly LayoutComponent[] = ['photo', 'stars', ...TILES_COMPONENTS, 'night']
/** Whether the layout shows any calendar component, which is what a special day's takeover changes. The photo frame, the star chart, the tiles and the night clock are not calendars. */
export const layoutShowsCalendar = (layout: HasComponents): boolean => LAYOUT_COMPONENTS.some(component => !NOT_CALENDARS.includes(component) && layoutHas(layout, component))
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

/** Whether `view` counts its days from the pinned day (`state.days`): the agenda, or a custom layout with an agenda or a day grid. */
export const viewShowsDays = (view: View, layout: HasComponents | null | undefined): boolean =>
  view === 'agenda' || (view === 'custom' && !!layout && (layoutHas(layout, 'days') || layoutHas(layout, 'agenda')))

/** A pane carried to the other orientation with a new `size`. A day grid or a star chart turns with it, so its rows and columns swap (a day grid's start is kept). */
function turnedPane(pane: LayoutPane | LayoutTile, size: number): LayoutPane {
  const turned: LayoutPane = { component: pane.component, size }
  if (pane.grid) turned.grid = { rows: pane.grid.columns, columns: pane.grid.rows, start: pane.grid.start }
  if (pane.star_grid) turned.star_grid = { rows: pane.star_grid.columns, columns: pane.star_grid.rows }
  return turned
}

/** A layer tile turned on its side for the other orientation: its cells mirrored across the diagonal, so a tile at the top right of a landscape wall goes to the bottom left of a portrait one, as rows become columns. */
function turnedTile(tile: LayoutTile): LayoutTile {
  const { component, grid, star_grid } = turnedPane(tile, MIN_LAYOUT_SIZE)
  return { component, x: tile.y, y: tile.x, width: tile.height, height: tile.width, ...(grid && { grid }), ...(star_grid && { star_grid }) }
}

/** The layers of an arrangement turned on their side, as `transposeArrangement` turns its rows. */
function turnedLayers(arrangement: LayoutArrangement): Pick<LayoutArrangement, 'layers'> {
  return arrangement.layers?.length ? { layers: arrangement.layers.map(layer => ({ tiles: layer.tiles.map(turnedTile) })) } : {}
}

/**
 * The portrait arrangement a new layout starts from: the landscape one turned
 * on its side, so rows become columns and `[photo | week]` becomes the photo
 * above the week, which is what the week and photo view does. A single row of
 * panes becomes a column of rows, and a column of rows becomes one row. A true
 * grid takes its j-th pane of every row as the j-th portrait row (that row is as
 * tall as the largest of them, and each pane is as wide as its old row was
 * tall). Layer tiles are mirrored across the diagonal (`turnedTile`). Always
 * valid, with the same components.
 */
export function transposeArrangement(arrangement: LayoutArrangement): LayoutArrangement {
  const { rows } = arrangement
  const layers = turnedLayers(arrangement)
  if (rows.length === 1) {
    return { rows: rows[0]!.panes.map(pane => ({ size: pane.size, panes: [turnedPane(pane, MIN_LAYOUT_SIZE)] })), ...layers }
  }
  if (rows.every(row => row.panes.length === 1)) {
    return { rows: [{ size: MIN_LAYOUT_SIZE, panes: rows.map(row => turnedPane(row.panes[0]!, row.size)) }], ...layers }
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
  return { rows: turned, ...layers }
}
