import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { photoResponseSchema } from '../../shared/photos'
import type { PhotoInfo } from '../../shared/photos'
import type { CustomLayout, LayoutArrangement, LayoutComponent, LayoutOptions } from '../../shared/layouts'
import type { StarChart } from '../../shared/stars'
import { tileSchema } from '../../shared/tiles'
import type { WallTiles } from '../../shared/tiles'
import { fixtureEvents } from '../helpers/fixtureEvents'
import { fontsReady, playServer, settle, settleWithArt } from './helpers'
import weather from './fixtures/weather.json' with { type: 'json' }
import { ROOMY } from './fixtures/locations'
import { specialDaysOn } from './fixtures/special-days'

// Custom layouts at the frozen clock (PR 5.17, architecture §4.8): the existing
// views arranged in panes, each drawn at its own size or, where its pane is
// smaller than it was designed for, scaled down to fit. Photo | week | agenda
// on both stages in both themes, and a two by two grid. The photo pane has no
// photos to show (the server is pretended, so it answers none) and says so.

const events = fixtureEvents({ configFile: 'test/visual/config.visual.yaml' })

const row = (size: number, ...panes: [LayoutComponent, number][]): LayoutArrangement['rows'][number] => ({
  size,
  panes: panes.map(([component, paneSize]) => ({ component, size: paneSize })),
})

const layout = (id: string, landscape: LayoutArrangement, portrait: LayoutArrangement, options: LayoutOptions = {}): CustomLayout => ({
  id,
  name: id,
  landscape,
  portrait,
  options,
  created_at: '2026-10-01T09:00:00.000Z',
  updated_at: '2026-10-01T09:00:00.000Z',
})

const photoWeekAgenda = layout(
  'photo-week-agenda',
  { rows: [row(1, ['photo', 1], ['week', 2], ['agenda', 1])] },
  { rows: [row(1, ['photo', 1]), row(2, ['week', 1]), row(1, ['agenda', 1])] },
)

const grid = layout(
  'grid',
  { rows: [row(1, ['month', 1], ['week', 1]), row(1, ['agenda', 1], ['week_parts', 1])] },
  { rows: [row(1, ['month', 1], ['week', 1]), row(1, ['agenda', 1], ['week_parts', 1])] },
)

// A week across the whole wall with the agenda floating over its right-hand end on a layer (issue 184),
// and in portrait the agenda over the bottom of the week.
const layered = layout(
  'layered',
  { rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'agenda', x: 4, y: 1, width: 2, height: 4 }] }] },
  { rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'agenda', x: 1, y: 4, width: 4, height: 2 }] }] },
)

const dayGrid = (id: string, rows: number, columns: number, start: 'today' | 'week'): CustomLayout => {
  const arrangement: LayoutArrangement = { rows: [{ size: 1, panes: [{ component: 'days', size: 1, grid: { rows, columns, start } }] }] }
  return layout(id, arrangement, arrangement)
}

const daysAlone = dayGrid('days-alone', 2, 4, 'today')

// A 3 by 7 grid from the start of the week beside the agenda; the agenda keeps its
// column and the grid is scaled down to fit the rest.
const daysAndAgenda = layout(
  'days-agenda',
  { rows: [row(1, ['days', 2], ['agenda', 1])] },
  { rows: [row(1, ['days', 1]), row(1, ['agenda', 1])] },
)
daysAndAgenda.landscape.rows[0]!.panes[0]!.grid = { rows: 3, columns: 7, start: 'week' }
daysAndAgenda.portrait.rows[0]!.panes[0]!.grid = { rows: 3, columns: 2, start: 'week' }

const photoAboveDays = layout(
  'photo-days',
  { rows: [row(1, ['photo', 1], ['days', 2])] },
  { rows: [row(1, ['photo', 1]), row(2, ['days', 1])] },
)
photoAboveDays.landscape.rows[0]!.panes[1]!.grid = { rows: 2, columns: 3, start: 'today' }
photoAboveDays.portrait.rows[1]!.panes[0]!.grid = { rows: 4, columns: 2, start: 'today' }

// The pane options (architecture §4.8): a month with no title or sidebar beside an
// agenda that has today's date, a week with no hour labels over the week by part
// of day, and a day grid, with whole events coloured and titles wrapped where
// there is room.
const withOptions = layout(
  'options',
  { rows: [row(1, ['month', 3], ['agenda', 2]), row(1, ['week', 1], ['days', 1])] },
  { rows: [row(2, ['month', 1]), row(1, ['agenda', 1]), row(1, ['week', 1], ['days', 1])] },
  {
    month: { show_title: false, show_sidebar: false, fill_events: true, wrap_titles: true },
    agenda: { fill_events: true, wrap_titles: true },
    week: { show_title: false, show_hours: false },
    days: { fill_events: true, wrap_titles: true },
  },
)
withOptions.landscape.rows[1]!.panes[1]!.grid = { rows: 2, columns: 3, start: 'today' }
withOptions.portrait.rows[2]!.panes[1]!.grid = { rows: 2, columns: 1, start: 'today' }

const partsWithOptions = layout(
  'parts-options',
  { rows: [row(1, ['week_parts', 1])] },
  { rows: [row(1, ['week_parts', 1])] },
  { week_parts: { show_title: false, fill_events: true, wrap_titles: true } },
)

const partsFromToday = layout(
  'parts-today',
  { rows: [row(1, ['week_parts', 1])] },
  { rows: [row(1, ['week_parts', 1])] },
  { week_parts: { start_today: true } },
)

const columnsFromToday = layout(
  'columns-today',
  { rows: [row(1, ['week', 1])] },
  { rows: [row(1, ['week', 1])] },
  { week: { start_today: true } },
)

// Four days from today: alone on the stage, and beside a photo, where the pane is narrow.
const fourDays = layout(
  'four-days',
  { rows: [row(1, ['week', 1])] },
  { rows: [row(1, ['week', 1])] },
  { week: { start_today: true, day_count: 4 } },
)

const photoAndFourDays = layout(
  'photo-four-days',
  { rows: [row(1, ['photo', 2], ['week', 1])] },
  { rows: [row(1, ['photo', 1]), row(1, ['week', 1])] },
  { week: { start_today: true, day_count: 4 } },
)

// Day tiles as a full month, with its title and the weekdays on top: alone, and in a pane beside the agenda.
const monthTiles: LayoutArrangement['rows'][number]['panes'][number] = { component: 'days', size: 2, grid: { rows: 2, columns: 4, start: 'month' } }
const monthTilesAlone: LayoutArrangement = { rows: [{ size: 1, panes: [monthTiles] }] }
const fullMonth = layout('full-month', monthTilesAlone, monthTilesAlone, { days: { show_dates_title: true, weekdays_on_top: true } })
const fullMonthAgenda = layout(
  'full-month-agenda',
  { rows: [{ size: 1, panes: [monthTiles, { component: 'agenda', size: 1 }] }] },
  { rows: [{ size: 1, panes: [monthTiles] }, row(1, ['agenda', 1])] },
  { days: { weekdays_on_top: true, fill_events: true } },
)

// The photo frame's overlays (PR 5.21): beside the agenda, the time and the
// weather in the walking corner (the top left, as burn-in shifting is off) and
// the date on its own at the bottom left; alone on the stage, the time and the
// date sharing a pill at the bottom right, with the weather left off.
const photoOverlays = layout(
  'photo-overlays',
  { rows: [row(1, ['photo', 2], ['agenda', 1])] },
  { rows: [row(2, ['photo', 1]), row(1, ['agenda', 1])] },
  { photo: { show_date: true, date_corner: 'bottom-left' } },
)

const photoAlone = layout(
  'photo-alone',
  { rows: [row(1, ['photo', 1])] },
  { rows: [row(1, ['photo', 1])] },
  { photo: { show_date: true, show_weather: false, time_corner: 'bottom-right', date_corner: 'bottom-right', show_next_event: true, next_event_corner: 'bottom-right' } },
)

// The next event and where it is (issue 244), beside the agenda: in a pill of its
// own at the bottom left, with the time and the weather top left.
const photoNextEvent = layout(
  'photo-next-event',
  { rows: [row(1, ['photo', 2], ['agenda', 1])] },
  { rows: [row(2, ['photo', 1]), row(1, ['agenda', 1])] },
  { photo: { show_next_event: true, show_next_location: true, next_event_corner: 'bottom-left' } },
)

// The day the photo was taken: beside the agenda, in a pill of its own at the
// bottom right, with the time and the weather in the walking corner (top left).
const photoDated = layout(
  'photo-dated',
  { rows: [row(1, ['photo', 2], ['agenda', 1])] },
  { rows: [row(2, ['photo', 1]), row(1, ['agenda', 1])] },
  { photo: { show_photo_date: true, photo_date_corner: 'bottom-right' } },
)

// Overlay sizes (issue 185): beside the agenda, an XXL clock with an XS weather
// in the walking corner (top left), and an XS date on its own at the bottom left.
const photoSized = layout(
  'photo-sized',
  { rows: [row(1, ['photo', 2], ['agenda', 1])] },
  { rows: [row(2, ['photo', 1]), row(1, ['agenda', 1])] },
  { photo: { show_date: true, date_corner: 'bottom-left', time_size: 'xxl', weather_size: 'xs', date_size: 'xs' } },
)

// The flip clock (`time_animation`) at rest, whose digits are on cards, on glass and on the theme's colour, with the date beneath it.
const photoFlip = (overlay_style: 'glass' | 'theme') => layout(
  `photo-flip-${overlay_style}`,
  { rows: [row(1, ['photo', 2], ['agenda', 1])] },
  { rows: [row(2, ['photo', 1]), row(1, ['agenda', 1])] },
  { photo: { show_date: true, time_size: 'xl', time_animation: 'flip', overlay_style } },
)

// The layout's own fonts, over every component that draws a clock or a day number.
const ownFonts: CustomLayout = {
  ...layout(
    'own-fonts',
    { rows: [row(1, ['photo', 1], ['month', 2]), { size: 1, panes: [{ component: 'agenda', size: 1 }, { component: 'days', size: 2, grid: { rows: 1, columns: 4, start: 'today' } }] }] },
    { rows: [row(1, ['photo', 1], ['month', 2]), { size: 1, panes: [{ component: 'agenda', size: 1 }, { component: 'days', size: 2, grid: { rows: 1, columns: 4, start: 'today' } }] }] },
  ),
  fonts: { clock: 'orbitron', day_numbers: 'righteous' },
}

// The star chart (architecture §4.8b). The frozen clock is Wednesday 28 October,
// so the week is Monday 26 October to Sunday 1 November. Isla counts the week
// against a goal of 6 and has beaten it, Theo counts days against a goal of 3
// and has two stars so far today, Poppy has no goal, and Dad's goal of 25 for the
// week is more than ten, so his progress is a bar.
const starChart: StarChart = {
  people: [
    { id: 'isla', name: 'Isla', initial: 'I', colour: '#D27FA0', period: 'week', goal: 6 },
    { id: 'theo', name: 'Theo', initial: 'T', colour: '#5F94C4', period: 'day', goal: 3 },
    { id: 'poppy', name: 'Poppy', initial: 'P', colour: '#9A7BC4', period: 'week', goal: null },
    { id: 'dad', name: 'Dad', initial: 'D', colour: '#7A8A5E', period: 'week', goal: 25 },
  ],
  counts: {
    isla: { '2026-10-26': 2, '2026-10-27': 3, '2026-10-28': 2 },
    theo: { '2026-10-26': 3, '2026-10-27': 4, '2026-10-28': 2 },
    poppy: { '2026-10-26': 1, '2026-10-27': 2, '2026-10-28': 1 },
    dad: { '2026-10-26': 5, '2026-10-27': 6, '2026-10-28': 4 },
  },
}

/** A layout with a star chart pane in the arrangement `at` (`[row, pane]`), a grid of `rows` by `columns` in each. */
const withStars = (id: string, landscape: LayoutArrangement, portrait: LayoutArrangement, grids: { landscape: [number, number, number, number], portrait: [number, number, number, number] }, options: LayoutOptions = {}): CustomLayout => {
  const shown = layout(id, landscape, portrait, options)
  for (const [arrangement, [rowIndex, paneIndex, rows, columns]] of [[shown.landscape, grids.landscape], [shown.portrait, grids.portrait]] as const) {
    arrangement.rows[rowIndex]!.panes[paneIndex]!.star_grid = { rows, columns }
  }
  return shown
}

// A strip of three cards under the week, and a column of three in portrait under
// the week. (Both arrangements hold the same components.)
const starsStrip = withStars(
  'stars-strip',
  { rows: [row(2, ['week', 1]), row(1, ['stars', 1])] },
  { rows: [row(2, ['week', 1]), row(1, ['stars', 1])] },
  { landscape: [1, 0, 1, 3], portrait: [1, 0, 3, 1] },
)

// A two by two block beside the agenda, with all four people, and in portrait a
// block under the agenda with its title hidden.
const starsBlock = withStars(
  'stars-block',
  { rows: [row(1, ['agenda', 1], ['stars', 2])] },
  { rows: [row(1, ['agenda', 1]), row(1, ['stars', 1])] },
  { landscape: [0, 1, 2, 2], portrait: [1, 0, 2, 2] },
  { stars: { show_title: false } },
)

const starsAlone = withStars(
  'stars-alone',
  { rows: [row(1, ['stars', 1])] },
  { rows: [row(1, ['stars', 1])] },
  { landscape: [0, 0, 2, 2], portrait: [0, 0, 2, 2] },
)

// A month pane beside an agenda: the forecast beside the dates in the month's
// small tiles (the icon alone), and with the pane's option off.
const monthAgenda = (id: string, options: LayoutOptions = {}) => layout(
  id,
  { rows: [row(1, ['month', 3], ['agenda', 1])] },
  { rows: [row(2, ['month', 1]), row(1, ['agenda', 1])] },
  options,
)

// Home Assistant tiles (issue 73) at 09:41 on Wednesday 28 October: the outside
// temperature tinted blue, the bins with an emoji, the washing machine
// mapped to a friendly word, a stale reading faded with its clock, a tile with
// no value yet, and two that do not show (one is off, one only shows at night).
const tile = (input: Record<string, unknown>) => tileSchema.parse(input)
const wallTiles: WallTiles = {
  tiles: [
    tile({ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', icon: 'thermometer', colour: '#5F94C4', decimals: 1 }),
    tile({ id: 'bins', label: 'Bins', entity_id: 'sensor.bins', icon: '🗑️' }),
    tile({ id: 'washing', label: 'Washing', entity_id: 'sensor.washing', icon: 'washing-machine', colour: '#7A8A5E', states: { running: 'Running' }, conditions: [{ type: 'state', not: ['off'] }] }),
    tile({ id: 'dryer', label: 'Dryer', entity_id: 'sensor.dryer', icon: 'fan', conditions: [{ type: 'state', not: ['off'] }] }),
    tile({ id: 'door', label: 'Back door', entity_id: 'binary_sensor.back_door', icon: 'door-open', colour: '#C67139', conditions: [{ type: 'time', after: '22:00', before: '06:00' }] }),
    tile({ id: 'power', label: 'Power', entity_id: 'sensor.power', icon: 'zap', decimals: 0 }),
    tile({ id: 'kitchen', label: 'Kitchen', entity_id: 'media_player.kitchen', icon: 'music', attribute: 'media_title' }),
  ],
  readings: {
    'sensor.outside': { state: '11.36', unit: '°C', attributes: {}, stale: false },
    'sensor.bins': { state: 'Thursday', unit: null, attributes: {}, stale: false },
    'sensor.washing': { state: 'running', unit: null, attributes: {}, stale: false },
    'sensor.dryer': { state: 'off', unit: null, attributes: {}, stale: false },
    'sensor.power': { state: '412.7', unit: 'W', attributes: {}, stale: true },
  },
}

// Tiles with an underline: the solar power now, 62% of the most there can be,
// under the energy made today; an empty one in the theme's colour, and a full,
// stale one on a tile with no icon.
const underlinedTiles: WallTiles = {
  tiles: [
    tile({ id: 'solar', label: 'Solar today', entity_id: 'sensor.solar_energy', icon: 'sun', colour: '#C67139', decimals: 1, underline: { entity_id: 'sensor.solar_power', min: 0, max: 4000 } }),
    tile({ id: 'car', label: 'Car', entity_id: 'sensor.car', icon: 'car', underline: { min: 20, max: 80 } }),
    tile({ id: 'tank', label: 'Water tank', entity_id: 'sensor.tank', colour: '#5F94C4', underline: { min: 0, max: 100 } }),
  ],
  readings: {
    'sensor.solar_energy': { state: '12.43', unit: 'kWh', attributes: {}, stale: false },
    'sensor.solar_power': { state: '2480', unit: 'W', attributes: {}, stale: false },
    'sensor.car': { state: '20', unit: '%', attributes: {}, stale: false },
    'sensor.tank': { state: '100', unit: '%', attributes: {}, stale: true },
  },
}

// Tiles whose text is styled part by part: a small, regular label with a bold
// value and a dimmed unit; a big value with a small unit; and a dimmed value
// over a big, bold second line.
const styledTextTiles: WallTiles = {
  tiles: [
    tile({ id: 'power', label: 'Power', entity_id: 'sensor.power', icon: 'zap', text_styles: { label: { size: 'xs', weight: 'regular' }, value: { weight: 'bold' }, unit: { dimmed: true } } }),
    tile({ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', colour: '#5F94C4', text_styles: { label: { dimmed: true }, value: { size: 'xl' }, unit: { size: 'xs', weight: 'bold' } } }),
    tile({ id: 'kitchen', label: 'Kitchen', entity_id: 'media_player.kitchen', icon: 'music', colour: '#C67139', attribute: 'media_title', detail: { attribute: 'media_artist' }, text_styles: { value: { size: 's', dimmed: true }, detail: { size: 'l', weight: 'bold' } } }),
  ],
  readings: {
    'sensor.power': { state: '412', unit: 'W', attributes: {}, stale: false },
    'sensor.outside': { state: '11.4', unit: '°C', attributes: {}, stale: false },
    'media_player.kitchen': { state: 'playing', unit: null, attributes: { media_title: 'Here Comes the Sun', media_artist: 'The Beatles' }, stale: false },
  },
}

// What two speakers are playing, the song over its artist, one song too long
// for its tile, beside a tile with one line.
const song = (id: string, label: string) => tile({ id, label, entity_id: `media_player.${id}`, icon: 'music', colour: '#C67139', attribute: 'media_title', detail: { attribute: 'media_artist' }, conditions: [{ type: 'state', is: ['playing'] }] })
const detailedTiles: WallTiles = {
  tiles: [
    song('kitchen', 'Kitchen'),
    tile({ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', icon: 'thermometer', colour: '#5F94C4', decimals: 1 }),
    song('lounge', 'Lounge'),
  ],
  readings: {
    'media_player.kitchen': { state: 'playing', unit: null, attributes: { media_title: 'Here Comes the Sun', media_artist: 'The Beatles' }, stale: false },
    'sensor.outside': { state: '11.36', unit: '°C', attributes: {}, stale: false },
    'media_player.lounge': { state: 'playing', unit: null, attributes: { media_title: 'Supercalifragilisticexpialidocious (From Mary Poppins)', media_artist: 'Julie Andrews & Dick Van Dyke' }, stale: true },
  },
}

// A strip of tiles under the week, and in portrait a block of them under the
// week. The layout draws the bins at XL and the power at S.
const tilesStrip = layout(
  'tiles-strip',
  { rows: [row(3, ['week', 1]), row(1, ['tiles', 1])] },
  { rows: [row(2, ['week', 1]), row(1, ['tiles', 1])] },
  { tiles: { tile_styles: { bins: { size: 'xl' }, power: { size: 's' } } } },
)

// Tiles floating on a layer over the bottom of the week, see-through: no ground
// under them, everything on the pane at 90%, the tiles at S, the outside
// temperature's card at 40%, the bins at L and the washing's text at 60%.
const tilesFloating = layout(
  'tiles-floating',
  { rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'tiles', x: 0, y: 4, width: 6, height: 2 }] }] },
  { rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'tiles', x: 0, y: 4, width: 6, height: 2 }] }] },
  {
    tiles: {
      tile_size: 's',
      background_opacity: 0,
      foreground_opacity: 90,
      tile_styles: { outside: { background_opacity: 40 }, bins: { size: 'l' }, washing: { foreground_opacity: 60 } },
    },
  },
)

// Two tiles on a layer in a corner of the wall, over a pane much taller than they are: top right in landscape, bottom left in portrait.
const tilesInCorner = layout(
  'tiles-corner',
  { rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'tiles', x: 4, y: 0, width: 2, height: 3 }] }] },
  { rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'tiles', x: 0, y: 3, width: 3, height: 3 }] }] },
  { tiles: { tile_ids: ['outside', 'bins'], background_opacity: 0 } },
)

// The tiles on glass, floating over the bottom of a photo with no ground of
// their own, as the photo's pills are drawn: so the two match.
const tilesOnGlass = layout(
  'tiles-glass',
  { rows: [row(1, ['photo', 1])], layers: [{ tiles: [{ component: 'tiles', x: 0, y: 4, width: 6, height: 2 }] }] },
  { rows: [row(1, ['photo', 1])], layers: [{ tiles: [{ component: 'tiles', x: 0, y: 4, width: 6, height: 2 }] }] },
  { tiles: { card_style: 'glass', background_opacity: 0, tile_size: 's' } },
)

// Three Tiles panes over a photo: the song in the bottom left corner, the power
// in the top right, and every tile that neither picked along the bottom right.
const cornerTiles = [
  { component: 'tiles_2' as const, x: 0, y: 4, width: 3, height: 2 },
  { component: 'tiles_3' as const, x: 4, y: 0, width: 2, height: 2 },
  { component: 'tiles' as const, x: 3, y: 4, width: 3, height: 2 },
]
const tilesInCorners = layout(
  'tiles-corners',
  { rows: [row(1, ['photo', 1])], layers: [{ tiles: cornerTiles }] },
  { rows: [row(1, ['photo', 1])], layers: [{ tiles: cornerTiles }] },
  {
    tiles: { card_style: 'glass', background_opacity: 0, tile_size: 's' },
    tiles_2: { tile_ids: ['kitchen'], card_style: 'glass', background_opacity: 0 },
    tiles_3: { tile_ids: ['lounge'], card_style: 'glass', background_opacity: 0, tile_size: 's' },
  },
)

// The photo's pills on the theme's tile colour, as the tiles are drawn: the time and the weather top left and the date bottom left, beside the agenda.
const photoThemeOverlays = layout(
  'photo-theme-overlays',
  { rows: [row(1, ['photo', 2], ['agenda', 1])] },
  { rows: [row(2, ['photo', 1]), row(1, ['agenda', 1])] },
  { photo: { show_date: true, date_corner: 'bottom-left', overlay_style: 'theme' } },
)

/** The server's own render of the fixture photo `id`, asked for on a display no spec here shows a photo on. */
async function photoNamed(request: APIRequestContext, id: string): Promise<PhotoInfo> {
  const seen: string[] = []
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await request.get('/api/photos/next?display=porch')
    const { photo } = photoResponseSchema.parse(await response.json())
    if (photo?.id === id) return photo
    if (photo) seen.push(photo.id)
    else await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`The server never offered ${id}, only ${seen.join(', ')}`)
}

/** Opens `display` showing `shown` with `photo` in its photo pane, and waits for the photo to be drawn at full strength. */
// The Today panel beside a full month of day tiles, as the month has it: a column at the
// left in landscape, and in portrait a wide pane above, with the days beside the date.
const todayAndMonth = (style?: 'classic') => layout(
  'today-month',
  { rows: [{ size: 1, panes: [{ component: 'today', size: 1 }, { ...monthTiles, size: 3 }] }] },
  { rows: [row(1, ['today', 1]), { size: 4, panes: [monthTiles] }] },
  { days: { show_dates_title: true, weekdays_on_top: true, style: style ?? 'display' }, ...(style && { today: { style } }) },
)
const todayAlone = layout('today-alone', { rows: [row(1, ['today', 1])] }, { rows: [row(1, ['today', 1])] }, { today: { panel_days: 7, fill_events: true } })

async function openWithPhoto(page: Page, display: string, shown: CustomLayout, photo: PhotoInfo, tiles?: WallTiles, shownEvents = events) {
  await playServer(page, { view: 'custom', layout: shown.id }, shownEvents, weather, { layouts: [shown], tiles })
  // Routes added last are tried first, so this answers before the one `playServer` may have set.
  await page.route('**/api/photos/next**', route => route.fulfill({ json: { photo } }))
  await page.goto(`/display?id=${display}`)
  await expect(page.getByTestId('custom-layout-view')).toBeVisible()
  await fontsReady(page)
  const top = page.locator('[data-testid^="photo-layer-"].top')
  await expect(top).toHaveCount(1)
  await expect.poll(() => top.evaluate(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0)).toBe(true)
  await expect.poll(() => top.evaluate(image => getComputedStyle(image).opacity)).toBe('1')
}

/** Opens `display` showing `shown`, and waits for every pane to be drawn. */
async function open(page: Page, display: string, shown: CustomLayout, stars?: StarChart, tiles?: WallTiles) {
  await page.route('**/api/photos/next**', route => route.fulfill({ json: { photo: null } }))
  await playServer(page, { view: 'custom', layout: shown.id }, events, weather, { layouts: [shown], stars, tiles })
  await page.goto(`/display?id=${display}`)
  await expect(page.getByTestId('custom-layout-view')).toBeVisible()
  await expect(page.getByTestId('stage')).toHaveAttribute('data-theme', display === 'kitchen' ? 'dark' : 'light')
  // A layout of the star chart alone has no events to wait for.
  if (shown.landscape.rows.every(({ panes }) => panes.every(pane => pane.component === 'stars'))) await fontsReady(page)
  else await settle(page)
  await fontsReady(page)
}

test.describe('landscape', () => {
  test('photo, week and agenda, light theme', async ({ page }) => {
    await open(page, 'hallway', photoWeekAgenda)

    await expect(page.getByTestId('layout-pane-photo')).toHaveCSS('width', '640px')
    await expect(page.getByTestId('layout-pane-week')).toHaveCSS('width', '1280px')
    await expect(page.getByTestId('layout-pane-agenda')).toHaveCSS('width', '640px')
    await expect(page).toHaveScreenshot('custom-photo-week-agenda-light.png')
  })

  test('photo, week and agenda, dark theme', async ({ page }) => {
    await open(page, 'kitchen', photoWeekAgenda)

    await expect(page).toHaveScreenshot('custom-photo-week-agenda-dark.png')
  })

  test('the agenda floating on a layer over a full-width week, light theme', async ({ page }) => {
    await open(page, 'hallway', layered)

    await expect(page.getByTestId('layout-pane-week')).toHaveCSS('width', '2560px')
    await expect(page.getByTestId('layout-pane-agenda')).toHaveAttribute('data-layer', '1')
    await expect(page).toHaveScreenshot('custom-layered-light.png')
  })

  test('the agenda on a layer, dark theme', async ({ page }) => {
    await open(page, 'kitchen', layered)

    await expect(page).toHaveScreenshot('custom-layered-dark.png')
  })

  test('a two by two grid of month, week, agenda and the week by part of day, scaled to fit', async ({ page }) => {
    await open(page, 'hallway', grid)

    // Every pane is smaller than its view's minimum, so every view is drawn shrunk.
    for (const pane of ['month', 'week', 'agenda', 'week_parts']) {
      expect(Number(await page.getByTestId(`layout-pane-${pane}`).locator('.virtual-stage').getAttribute('data-scale'))).toBeLessThan(1)
    }
    await expect(page).toHaveScreenshot('custom-grid-light.png')
  })

  test('the grid in the dark theme', async ({ page }) => {
    await open(page, 'kitchen', grid)

    await expect(page).toHaveScreenshot('custom-grid-dark.png')
  })
})

test.describe('landscape day grid', () => {
  test('a 2 by 4 day grid alone, light theme', async ({ page }) => {
    await open(page, 'hallway', daysAlone)

    await expect(page.getByTestId('day-tile')).toHaveCount(8)
    await expect(page).toHaveScreenshot('custom-days-light.png')
  })

  test('a 2 by 4 day grid alone, dark theme', async ({ page }) => {
    await open(page, 'kitchen', daysAlone)

    await expect(page).toHaveScreenshot('custom-days-dark.png')
  })

  test('a 3 by 7 day grid from the start of the week beside the agenda', async ({ page }) => {
    await open(page, 'hallway', daysAndAgenda)

    await expect(page.getByTestId('day-tile')).toHaveCount(21)
    await expect(page).toHaveScreenshot('custom-days-week-agenda-light.png')
  })
})

test.describe('landscape star chart', () => {
  test('a strip of three cards under the week, light theme', async ({ page }) => {
    await open(page, 'hallway', starsStrip, { ...starChart, people: starChart.people.slice(0, 3) })

    await expect(page.getByTestId('star-card')).toHaveCount(3)
    await expect(page).toHaveScreenshot('custom-stars-strip-light.png')
  })

  test('a strip of three cards, dark theme', async ({ page }) => {
    await open(page, 'kitchen', starsStrip, { ...starChart, people: starChart.people.slice(0, 3) })

    await expect(page).toHaveScreenshot('custom-stars-strip-dark.png')
  })

  test('a two by two block of cards beside the agenda, with a bar for a big goal', async ({ page }) => {
    await open(page, 'hallway', starsBlock, starChart)

    await expect(page.getByTestId('star-card')).toHaveCount(4)
    await expect(page).toHaveScreenshot('custom-stars-block-light.png')
  })

  test('no star charts yet', async ({ page }) => {
    await open(page, 'hallway', starsAlone, { people: [], counts: {} })

    await expect(page.getByTestId('star-empty')).toBeVisible()
    await expect(page).toHaveScreenshot('custom-stars-empty-light.png')
  })
})

test.describe('landscape tiles', () => {
  test('a strip of tiles under the week, light theme', async ({ page }) => {
    await open(page, 'hallway', tilesStrip, undefined, wallTiles)

    await expect(page.locator('[data-testid^="tile-"]:is(article)')).toHaveCount(5)
    await expect(page.getByTestId('tile-door')).toHaveCount(0)
    await expect(page).toHaveScreenshot('custom-tiles-strip-light.png')
  })

  test('a second line under the value, a long one cut off, light and dark', async ({ page }) => {
    await open(page, 'hallway', tilesStrip, undefined, detailedTiles)
    await expect(page.getByTestId('tile-detail')).toHaveCount(2)
    await expect(page.getByTestId('tiles-view')).toHaveScreenshot('custom-tiles-detail-light.png')

    await open(page, 'kitchen', tilesStrip, undefined, detailedTiles)
    await expect(page.getByTestId('tile-detail')).toHaveCount(2)
    await expect(page.getByTestId('tiles-view')).toHaveScreenshot('custom-tiles-detail-dark.png')
  })

  test('each part of a tile\'s text in its own size and weight, light and dark', async ({ page }) => {
    await open(page, 'hallway', tilesStrip, undefined, styledTextTiles)
    await expect(page.getByTestId('tiles-view')).toHaveScreenshot('custom-tiles-text-light.png')

    await open(page, 'kitchen', tilesStrip, undefined, styledTextTiles)
    await expect(page.getByTestId('tiles-view')).toHaveScreenshot('custom-tiles-text-dark.png')
  })

  test('underlines along the bottom of the tiles, light and dark', async ({ page }) => {
    await open(page, 'hallway', tilesStrip, undefined, underlinedTiles)
    await expect(page.getByTestId('tile-underline')).toHaveCount(3)
    await expect(page.getByTestId('tiles-view')).toHaveScreenshot('custom-tiles-underline-light.png')

    await open(page, 'kitchen', tilesStrip, undefined, underlinedTiles)
    await expect(page.getByTestId('tile-underline')).toHaveCount(3)
    await expect(page.getByTestId('tiles-view')).toHaveScreenshot('custom-tiles-underline-dark.png')
  })

  test('the display\'s highlight font on the titles, the clock and the tiles', async ({ page }) => {
    await page.route('**/api/displays', async (route) => {
      const response = await route.fetch()
      const displays = (await response.json()) as object[]
      await route.fulfill({ response, json: displays.map(settings => ({ ...settings, highlight_font: 'righteous' })) })
    })
    const arrangement: LayoutArrangement = { rows: [row(3, ['month', 2], ['agenda', 1]), row(1, ['tiles', 1])] }
    await open(page, 'hallway', layout('highlights', arrangement, arrangement), undefined, wallTiles)

    await expect(page.getByTestId('stage')).toHaveCSS('--font-display', /Numbers/)
    await expect(page).toHaveScreenshot('custom-highlight-font-light.png')
  })

  test('a strip of tiles, dark theme', async ({ page }) => {
    await open(page, 'kitchen', tilesStrip, undefined, wallTiles)

    await expect(page).toHaveScreenshot('custom-tiles-strip-dark.png')
  })

  test('see-through tiles floating over the week, with their own sizes and opacities', async ({ page }) => {
    await open(page, 'hallway', tilesFloating, undefined, wallTiles)

    const pane = page.getByTestId('layout-pane-tiles')
    await expect(pane).toHaveCSS('background-color', 'color(srgb 0 0 0 / 0)')
    await expect(page.getByTestId('tile-bins')).toHaveCSS('zoom', '1.25')
    await expect(page.getByTestId('tile-power')).toHaveCSS('zoom', '0.8')
    await expect(page).toHaveScreenshot('custom-tiles-floating-light.png')
  })

  test('tiles in the top right corner keep to the corner', async ({ page }) => {
    await open(page, 'hallway', tilesInCorner, undefined, wallTiles)

    // The pane's own padding is all there is above the tiles and to their right.
    const outside = (await page.getByTestId('tile-outside').boundingBox())!
    const bins = (await page.getByTestId('tile-bins').boundingBox())!
    expect(Math.round(outside.y)).toBe(40)
    expect(Math.round(bins.x + bins.width)).toBe(2560 - 40)
    await expect(page).toHaveScreenshot('custom-tiles-corner-light.png')
  })

  test('tiles shrunk to fit the top right corner still keep to it', async ({ page }) => {
    const arrangement: LayoutArrangement = { rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'tiles', x: 4, y: 0, width: 2, height: 1 }] }] }
    await open(page, 'hallway', layout('tiles-shrunk', arrangement, arrangement), undefined, wallTiles)

    const cards = page.locator('[data-testid^="tile-"]:is(article)')
    await expect(page.locator('.tiles')).not.toHaveAttribute('data-fit', '1')
    const boxes = await cards.evaluateAll(all => all.map(card => card.getBoundingClientRect().toJSON() as DOMRect))
    expect(Math.round(Math.min(...boxes.map(box => box.top)))).toBe(40)
    expect(Math.round(Math.max(...boxes.map(box => box.right)))).toBe(2560 - 40)
  })

  test('the offline badge neither moves nor covers tiles in the top right corner', async ({ page }) => {
    await open(page, 'hallway', tilesInCorner, undefined, wallTiles)
    const bins = page.getByTestId('tile-bins')
    const online = await bins.boundingBox()
    // The cache is written once the layout has arrived, and a load with the server gone draws from it.
    await expect.poll(() => page.evaluate(() => localStorage.getItem('wallcal:display:hallway')?.includes('tiles-corner') && localStorage.getItem('wallcal:display:hallway')?.includes('Thursday'))).toBe(true)
    await page.route('**/api/displays', route => route.abort())
    await page.route('**/api/events**', route => route.abort())
    await page.routeWebSocket(/\/_ws/, socket => socket.close())
    await page.reload()

    const badge = page.getByTestId('offline-badge')
    await expect(badge).toBeVisible()
    await expect(badge).toHaveClass(/side-left/)
    await expect.poll(() => bins.boundingBox()).toEqual(online)
  })
})

test.describe('pane options', () => {
  test('hidden titles, sidebar and hours, filled and wrapped events', async ({ page }) => {
    await open(page, 'hallway', withOptions)

    await expect(page.getByTestId('layout-pane-month').getByTestId('panel')).toHaveCount(0)
    await expect(page.getByTestId('layout-pane-month').getByTestId('month-title')).toHaveCount(0)
    await expect(page.getByTestId('layout-pane-week').getByTestId('gutter')).toHaveCount(0)
    await expect(page).toHaveScreenshot('custom-options-light.png')
  })

  test('the same in the dark theme', async ({ page }) => {
    await open(page, 'kitchen', withOptions)

    await expect(page).toHaveScreenshot('custom-options-dark.png')
  })

  test('the week by part of day with filled, wrapped lines', async ({ page }) => {
    await open(page, 'hallway', partsWithOptions)

    await expect(page.getByTestId('week-title')).toHaveCount(0)
    await expect(page).toHaveScreenshot('custom-parts-options-light.png')
  })

  test('the week by part of day starting from today', async ({ page }) => {
    await open(page, 'hallway', partsFromToday)

    await expect(page.getByTestId('day-row').first()).toHaveAttribute('data-today', 'true')
    await expect(page.getByTestId('veil')).toHaveCount(0)
    await expect(page).toHaveScreenshot('custom-parts-today-light.png')
  })

  test('the week by the hour starting from today', async ({ page }) => {
    await open(page, 'hallway', columnsFromToday)

    await expect(page.getByTestId('day-tile').first()).toHaveAttribute('data-today', 'true')
    await expect(page.getByTestId('veil')).toHaveCount(0)
    await expect(page).toHaveScreenshot('custom-week-today-light.png')
  })

  test('four days by the hour from today', async ({ page }) => {
    await open(page, 'hallway', fourDays)

    await expect(page.getByTestId('day-tile')).toHaveCount(4)
    await expect(page).toHaveScreenshot('custom-week-four-days-light.png')
  })

  test('four days by the hour in a narrow pane, in Classic', async ({ page }) => {
    await open(page, 'hallway', { ...photoAndFourDays, options: { week: { ...photoAndFourDays.options.week, style: 'classic' } } })

    await expect(page.getByTestId('week-label')).toHaveText('Next 4 days')
    await expect(page).toHaveScreenshot('custom-week-four-days-pane-classic.png')
  })

  test('four days by the hour in a narrow pane, dark theme', async ({ page }) => {
    await open(page, 'kitchen', photoAndFourDays)

    await expect(page).toHaveScreenshot('custom-week-four-days-pane-dark.png')
  })
})

test('a special day\'s art fills the room its events leave in the day tiles', async ({ page }) => {
  await playServer(page, { view: 'custom', layout: daysAlone.id }, events, weather, { layouts: [daysAlone], specialDays: specialDaysOn('2026-10-28') })
  await page.goto('/display?id=hallway')
  await settleWithArt(page)
  await fontsReady(page)

  // Thursday has three events and room for the cake. Saturday is full, so its pumpkin stays beside the date.
  const tile = (date: string) => page.locator(`[data-testid="day-tile"][data-date="${date}"]`)
  await expect(tile('2026-10-29').getByTestId('tile-art-fill')).toBeVisible()
  await expect(tile('2026-10-31').getByTestId('tile-art-fill')).toHaveCount(0)
  await expect(tile('2026-10-31').getByTestId('tile-art')).toBeVisible()
  await expect(page).toHaveScreenshot('custom-days-special-light.png')
})

test.describe('day tiles as a full month', () => {
  test('with its title and the weekdays on top', async ({ page }) => {
    await open(page, 'hallway', fullMonth)

    await expect(page.getByTestId('day-grid-title')).toHaveText('October 2026')
    await expect(page.getByTestId('day-tile')).toHaveCount(35)
    await expect(page).toHaveScreenshot('custom-days-month-light.png')
  })

  test('in Classic', async ({ page }) => {
    await open(page, 'hallway', { ...fullMonth, options: { days: { ...fullMonth.options.days, style: 'classic' } } })

    await expect(page).toHaveScreenshot('custom-days-month-classic.png')
  })

  test('beside the agenda, with coloured events, dark theme', async ({ page }) => {
    await open(page, 'kitchen', fullMonthAgenda)

    await expect(page).toHaveScreenshot('custom-days-month-agenda-dark.png')
  })

  test.describe('portrait', () => {
    test.use({ viewport: { width: 1440, height: 2560 } })

    test('with its title and the weekdays on top', async ({ page }) => {
      await open(page, 'hallway', fullMonth)

      await expect(page).toHaveScreenshot('custom-days-month-portrait-light.png')
    })
  })
})

test.describe('the Today panel', () => {
  test('beside a full month of day tiles', async ({ page }) => {
    await open(page, 'hallway', todayAndMonth())

    await expect(page.getByTestId('today-view').getByTestId('panel-day')).toHaveCount(4)
    await expect(page).toHaveScreenshot('custom-today-month-light.png')
  })

  test('in Classic, dark theme', async ({ page }) => {
    await open(page, 'kitchen', todayAndMonth('classic'))

    await expect(page).toHaveScreenshot('custom-today-month-classic-dark.png')
  })

  test('on the whole wall, with coloured events', async ({ page }) => {
    await open(page, 'hallway', todayAlone)

    await expect(page).toHaveScreenshot('custom-today-alone-light.png')
  })

  test('greets on a takeover, only as tall as its content', async ({ page }) => {
    const shown = todayAndMonth()
    await playServer(page, { view: 'custom', layout: shown.id }, events, weather, { layouts: [shown], now: new Date('2026-10-31T09:41:00Z'), specialDays: specialDaysOn('2026-10-31') })
    await page.goto('/display?id=hallway')
    await settleWithArt(page)
    await fontsReady(page)

    await expect(page.getByTestId('today-view').getByTestId('greeting')).toBeVisible()
    await expect(page).toHaveScreenshot('custom-today-takeover.png')
  })

  test.describe('portrait', () => {
    test.use({ viewport: { width: 1440, height: 2560 } })

    test('above a full month of day tiles', async ({ page }) => {
      await open(page, 'hallway', todayAndMonth())

      await expect(page).toHaveScreenshot('custom-today-month-portrait-light.png')
    })

    test('in Classic', async ({ page }) => {
      await open(page, 'hallway', todayAndMonth('classic'))

      await expect(page).toHaveScreenshot('custom-today-month-classic-portrait-light.png')
    })

    test('on the whole wall, with coloured events', async ({ page }) => {
      await open(page, 'hallway', todayAlone)

      await expect(page).toHaveScreenshot('custom-today-alone-portrait-light.png')
    })
  })
})

test.describe('the photo frame\'s overlays', () => {
  test('the time and the weather top left, and the date bottom left, beside the agenda', async ({ page, request }) => {
    await openWithPhoto(page, 'hallway', photoOverlays, await photoNamed(request, 'local:sunset-landscape.jpg'))
    await settle(page)

    const pills = page.getByTestId('layout-pane-photo').getByTestId('photo-pill')
    await expect(pills).toHaveCount(2)
    await expect(pills.nth(0)).toHaveAttribute('data-corner', 'top-left')
    await expect(pills.nth(0).getByTestId('photo-clock')).toHaveText('09:41')
    await expect(pills.nth(0).getByTestId('photo-weather')).toHaveText('12°')
    await expect(pills.nth(1)).toHaveAttribute('data-corner', 'bottom-left')
    await expect(pills.nth(1).getByTestId('photo-date')).toHaveText('Wednesday 28 October')
    await expect(page).toHaveScreenshot('custom-photo-overlays-light.png')
  })

  test('the time and the date in one pill at the bottom right, without the weather, full screen', async ({ page, request }) => {
    await openWithPhoto(page, 'kitchen', photoAlone, await photoNamed(request, 'local:sunset-landscape.jpg'))

    const pills = page.getByTestId('photo-pill')
    await expect(pills).toHaveCount(1)
    await expect(pills).toHaveAttribute('data-corner', 'bottom-right')
    await expect(pills.getByTestId('photo-weather')).toHaveCount(0)
    await expect(pills.getByTestId('photo-date')).toHaveText('Wednesday 28 October')
    await expect(page).toHaveScreenshot('custom-photo-alone-dark.png')
  })

  test('the next event and its location in their own pill at the bottom left, beside the agenda', async ({ page, request }) => {
    await openWithPhoto(page, 'hallway', photoNextEvent, await photoNamed(request, 'local:sunset-landscape.jpg'), undefined, ROOMY)
    await settle(page)

    const pills = page.getByTestId('layout-pane-photo').getByTestId('photo-pill')
    await expect(pills).toHaveCount(2)
    await expect(pills.nth(1)).toHaveAttribute('data-corner', 'bottom-left')
    await expect(pills.nth(1).getByTestId('photo-next-location')).toHaveText('Parkside Dental Practice')
    await expect(page).toHaveScreenshot('custom-photo-next-event-light.png')
  })

  test('the day the photo was taken in its own pill at the bottom right, beside the agenda', async ({ page, request }) => {
    const photo = await photoNamed(request, 'local:sunset-landscape.jpg')
    await openWithPhoto(page, 'hallway', photoDated, { ...photo, taken_at: '2019-07-14T13:05:00.000Z' })
    await settle(page)

    const pills = page.getByTestId('layout-pane-photo').getByTestId('photo-pill')
    await expect(pills).toHaveCount(2)
    await expect(pills.nth(0)).toHaveAttribute('data-corner', 'top-left')
    await expect(pills.nth(1)).toHaveAttribute('data-corner', 'bottom-right')
    await expect(pills.nth(1).getByTestId('photo-taken-date')).toHaveText('14 July 2019')
    await expect(page).toHaveScreenshot('custom-photo-dated-light.png')
  })

  test('on the theme\'s tile colour, as the tiles are drawn, beside the agenda', async ({ page, request }) => {
    await openWithPhoto(page, 'hallway', photoThemeOverlays, await photoNamed(request, 'local:sunset-landscape.jpg'))
    await settle(page)

    await expect(page.getByTestId('photo-view')).toHaveClass(/theme-overlays/)
    await expect(page.getByTestId('layout-pane-photo').getByTestId('photo-pill')).toHaveCount(2)
    await expect(page).toHaveScreenshot('custom-photo-theme-overlays-light.png')
  })

  for (const style of ['glass', 'theme'] as const) {
    test(`the flip clock's cards on ${style}`, async ({ page, request }) => {
      await openWithPhoto(page, 'hallway', photoFlip(style), await photoNamed(request, 'local:sunset-landscape.jpg'))
      await settle(page)

      await expect(page.getByTestId('photo-clock')).toHaveText('09:41')
      await expect(page.getByTestId('photo-pill')).toHaveScreenshot(`custom-photo-flip-${style}-light.png`)
    })
  }

  test('the layout\'s own fonts for the clock and the day numbers', async ({ page }) => {
    await open(page, 'hallway', ownFonts)

    await expect(page.getByTestId('layout-pane-agenda').getByTestId('clock-time')).toHaveCSS('font-family', /Numbers Orbitron/)
    await expect(page.getByTestId('layout-pane-days').getByTestId('today-number')).toHaveCSS('font-family', /Numbers Righteous/)
    await expect(page).toHaveScreenshot('custom-own-fonts-light.png')
  })

  test('three Tiles panes over a photo, each with its own tiles', async ({ page, request }) => {
    await openWithPhoto(page, 'hallway', tilesInCorners, await photoNamed(request, 'local:sunset-landscape.jpg'), detailedTiles)
    const shown = (pane: string) => page.getByTestId(`layout-pane-${pane}`).locator('article')
    await expect(shown('tiles')).toHaveCount(1)
    await expect(shown('tiles').first()).toContainText('Outside')
    await expect(shown('tiles_2').first()).toContainText('The Beatles')
    await expect(shown('tiles_3').first()).toContainText('Lounge')
    await expect(page).toHaveScreenshot('custom-tiles-corners.png')
  })

  test('tiles on glass floating over the photo, as its pills are drawn', async ({ page, request }) => {
    await openWithPhoto(page, 'hallway', tilesOnGlass, await photoNamed(request, 'local:sunset-landscape.jpg'), wallTiles)

    await expect(page.getByTestId('tile-outside')).toHaveClass(/glass/)
    await expect(page.getByTestId('tile-outside')).toHaveCSS('backdrop-filter', 'blur(28px)')
    await expect(page).toHaveScreenshot('custom-tiles-glass-light.png')
  })

  test('an XXL clock beside an XS weather, and an XS date, beside the agenda', async ({ page, request }) => {
    await openWithPhoto(page, 'hallway', photoSized, await photoNamed(request, 'local:sunset-landscape.jpg'))
    await settle(page)

    const pills = page.getByTestId('layout-pane-photo').getByTestId('photo-pill')
    await expect(pills).toHaveCount(2)
    await expect(pills.nth(0).getByTestId('photo-clock')).toHaveCSS('zoom', '1.8')
    await expect(pills.nth(0).getByTestId('photo-weather')).toHaveCSS('zoom', '0.65')
    await expect(pills.nth(1).getByTestId('photo-date')).toHaveCSS('zoom', '0.65')
    await expect(page).toHaveScreenshot('custom-photo-sized-light.png')
  })
})

test.describe('portrait', () => {
  test.use({ viewport: { width: 1440, height: 2560 } })

  test('a block of tiles under the week', async ({ page }) => {
    await open(page, 'hallway', tilesStrip, undefined, wallTiles)

    await expect(page.getByTestId('tile-outside')).toBeVisible()
    await expect(page).toHaveScreenshot('custom-tiles-portrait-light.png')
  })

  test('tiles in the bottom left corner keep to the corner', async ({ page }) => {
    await open(page, 'hallway', tilesInCorner, undefined, wallTiles)

    const outside = (await page.getByTestId('tile-outside').boundingBox())!
    const bins = (await page.getByTestId('tile-bins').boundingBox())!
    expect(Math.round(outside.x)).toBe(40)
    expect(Math.round(bins.y + bins.height)).toBe(2560 - 40)
  })

  test('photo above week above agenda, light theme', async ({ page }) => {
    await open(page, 'hallway', photoWeekAgenda)

    await expect(page.getByTestId('stage')).toHaveAttribute('data-orientation', 'portrait')
    await expect(page.getByTestId('layout-pane-photo')).toHaveCSS('height', '640px')
    await expect(page).toHaveScreenshot('custom-photo-week-agenda-portrait-light.png')
  })

  test('photo above week above agenda, dark theme', async ({ page }) => {
    await open(page, 'kitchen', photoWeekAgenda)

    await expect(page).toHaveScreenshot('custom-photo-week-agenda-portrait-dark.png')
  })

  test('the agenda on a layer over the bottom of the week', async ({ page }) => {
    await open(page, 'hallway', layered)

    await expect(page).toHaveScreenshot('custom-layered-portrait-light.png')
  })

  test('the grid', async ({ page }) => {
    await open(page, 'hallway', grid)

    await expect(page).toHaveScreenshot('custom-grid-portrait-light.png')
  })

  test('a 3 by 2 day grid above the agenda, from the start of the week', async ({ page }) => {
    await open(page, 'hallway', daysAndAgenda)

    await expect(page.getByTestId('day-tile')).toHaveCount(6)
    await expect(page).toHaveScreenshot('custom-days-week-agenda-portrait-light.png')
  })

  test('pane options', async ({ page }) => {
    await open(page, 'hallway', withOptions)

    await expect(page.getByTestId('layout-pane-month').getByTestId('today-band')).toHaveCount(0)
    await expect(page.getByTestId('layout-pane-month').getByTestId('next-days')).toHaveCount(0)
    await expect(page).toHaveScreenshot('custom-options-portrait-light.png')
  })

  test('a column of three cards under the week', async ({ page }) => {
    await open(page, 'hallway', starsStrip, { ...starChart, people: starChart.people.slice(0, 3) })

    await expect(page.getByTestId('star-card')).toHaveCount(3)
    await expect(page).toHaveScreenshot('custom-stars-strip-portrait-light.png')
  })

  test('a two by two block under the agenda, without its title, dark theme', async ({ page }) => {
    await open(page, 'kitchen', starsBlock, starChart)

    await expect(page.getByTestId('star-card')).toHaveCount(4)
    await expect(page).toHaveScreenshot('custom-stars-block-portrait-dark.png')
  })

  test('a 4 by 2 day grid below a photo', async ({ page }) => {
    await open(page, 'hallway', photoAboveDays)

    await expect(page.getByTestId('day-tile')).toHaveCount(8)
    await expect(page).toHaveScreenshot('custom-photo-days-portrait-light.png')
  })
})

test.describe('weather on dates', () => {
  test('a month pane beside an agenda shows the forecast beside the dates', async ({ page }) => {
    await open(page, 'hallway', monthAgenda('month-agenda'))

    await expect(page.getByTestId('cell-weather').first()).toBeVisible()
    await expect(page).toHaveScreenshot('custom-month-weather-dates-light.png')
  })

  test('the pane option leaves it out of the month and the agenda', async ({ page }) => {
    await open(page, 'hallway', monthAgenda('month-agenda-off', { month: { weather_on_dates: false }, agenda: { weather_on_dates: false } }))

    await expect(page.getByTestId('cell-weather')).toHaveCount(0)
    await expect(page.getByTestId('agenda-weather')).toHaveCount(0)
    await expect(page).toHaveScreenshot('custom-month-weather-dates-off-light.png')
  })
})
