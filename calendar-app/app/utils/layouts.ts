import { LAYER_COLUMNS, LAYER_ROWS, MAX_WEEK_DAYS, isTilesComponent } from '../../shared/layouts'
import type { DayGrid, LayoutArrangement, LayoutComponent, ResolvedPaneOptions, StarGrid, TilesComponent } from '../../shared/layouts'
import { dayGridTopHeight } from './dayGrid'
import type { DayGridTop } from './dayGrid'
import { todayIsWide } from './todayPanel'
import type { Corner } from './burnIn'
import type { Stage } from './views'

// The geometry of a custom layout (PR 5.17, architecture §4.8): where each pane
// goes on the stage, and how a view component is fitted to a pane that may be
// smaller than the component was designed for. Pure: no Nuxt or Vue imports.

/** Which corners of a pane are rounded: the ones that are not corners of the stage. */
export interface RoundedCorners {
  topLeft: boolean
  topRight: boolean
  bottomRight: boolean
  bottomLeft: boolean
}

/** One pane placed on the stage, in whole pixels. */
export interface PaneBox {
  component: LayoutComponent
  x: number
  y: number
  width: number
  height: number
  /** 0 for a pane of the rows; 1 and up for a tile of a layer over them, the higher drawn over the lower. */
  layer: number
  /** Only the photo frame uses it: a card on the stage has its inner corners rounded, as the week and photo view's does. */
  rounded: RoundedCorners
  /** Only the day grid has one: copied from the pane. */
  grid?: DayGrid
  /** Only the star chart has one: copied from the pane. */
  starGrid?: StarGrid
}

/** Splits `total` into whole-pixel lengths in proportion to `weights`; the last takes the remainder so they tile exactly. */
function split(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0)
  const lengths: number[] = []
  let used = 0
  let weightSoFar = 0
  weights.forEach((weight, index) => {
    weightSoFar += weight
    // Rounding the running total, so the error never builds up, and the last edge is the stage's.
    const end = index === weights.length - 1 ? total : Math.round(total * weightSoFar / sum)
    lengths.push(end - used)
    used = end
  })
  return lengths
}

/** Which corners of a box are rounded: all but the ones that are corners of the stage. */
function roundedCorners(x: number, y: number, width: number, height: number, stage: { width: number, height: number }): RoundedCorners {
  const top = y === 0
  const left = x === 0
  const right = x + width === stage.width
  const bottom = y + height === stage.height
  return { topLeft: !(top && left), topRight: !(top && right), bottomRight: !(bottom && right), bottomLeft: !(bottom && left) }
}

/**
 * The panes of an arrangement on a stage. Rows share the stage's height by
 * their weights and the panes of a row share its width by theirs, with no gaps
 * (the views have their own padding), and the last row and pane take the
 * remainder so everything tiles exactly. A corner is rounded unless both of its
 * edges lie on the stage's border, which makes a photo pane above the week
 * round its lower corners, as the week and photo view does. The tiles of the
 * layers follow, bottom layer first (`layerTiles`).
 */
export function layoutPanes(arrangement: LayoutArrangement, stage: { width: number, height: number }): PaneBox[] {
  return [...rowPanes(arrangement, stage), ...layerTiles(arrangement, stage)]
}

/**
 * The tiles of an arrangement's layers on a stage. The stage is cut into
 * `LAYER_COLUMNS` by `LAYER_ROWS` cells, in whole pixels that tile it exactly,
 * and a tile covers its cells. Its corners are rounded as a pane's are.
 */
export function layerTiles(arrangement: LayoutArrangement, stage: { width: number, height: number }): PaneBox[] {
  if (!arrangement.layers?.length) return []
  const columnEdges = edges(split(stage.width, Array.from({ length: LAYER_COLUMNS }, () => 1)))
  const rowEdges = edges(split(stage.height, Array.from({ length: LAYER_ROWS }, () => 1)))
  return arrangement.layers.flatMap((layer, index) => layer.tiles.map((tile) => {
    const x = columnEdges[tile.x]!
    const y = rowEdges[tile.y]!
    const width = columnEdges[tile.x + tile.width]! - x
    const height = rowEdges[tile.y + tile.height]! - y
    return {
      component: tile.component,
      x,
      y,
      width,
      height,
      layer: index + 1,
      rounded: roundedCorners(x, y, width, height, stage),
      ...(tile.grid && { grid: tile.grid }),
      ...(tile.star_grid && { starGrid: tile.star_grid }),
    }
  }))
}

/** The running edges of lengths laid end to end, from 0 to their total. */
function edges(lengths: readonly number[]): number[] {
  const result = [0]
  for (const length of lengths) result.push(result.at(-1)! + length)
  return result
}

function rowPanes(arrangement: LayoutArrangement, stage: { width: number, height: number }): PaneBox[] {
  const heights = split(stage.height, arrangement.rows.map(row => row.size))
  const boxes: PaneBox[] = []
  let y = 0
  arrangement.rows.forEach((row, rowIndex) => {
    const widths = split(stage.width, row.panes.map(pane => pane.size))
    const height = heights[rowIndex]!
    let x = 0
    row.panes.forEach((pane, paneIndex) => {
      const width = widths[paneIndex]!
      boxes.push({
        component: pane.component,
        x,
        y,
        width,
        height,
        layer: 0,
        rounded: roundedCorners(x, y, width, height, stage),
        ...(pane.grid && { grid: pane.grid }),
        ...(pane.star_grid && { starGrid: pane.star_grid }),
      })
      x += width
    })
    y += height
  })
  return boxes
}

/** The size a component is designed for in one orientation: below it, the component is drawn at this size and scaled down. */
interface Minimum {
  width: number
  height: number
}

/**
 * The design minimum of each component, per layout orientation: the smallest
 * box its view lays out without clipping or overflowing, found by rendering
 * them. A pane smaller than this is drawn at the minimum and scaled down. The
 * photo frame and the tiles have none: they draw to any box, and the day grid's depends on its
 * grid instead (`MIN_DAY_TILE`), and so does the star chart's (`MIN_STAR_TILE`).
 */
export const COMPONENT_MINIMUMS: Record<Exclude<LayoutComponent, 'photo' | 'days' | 'today' | 'stars' | TilesComponent>, Record<'landscape' | 'portrait', Minimum>> = {
  month: { landscape: { width: 2200, height: 1300 }, portrait: { width: 1300, height: 2300 } },
  week: { landscape: { width: 1800, height: 1000 }, portrait: { width: 1000, height: 1200 } },
  week_parts: { landscape: { width: 1700, height: 1000 }, portrait: { width: 1100, height: 1400 } },
  agenda: { landscape: { width: 2400, height: 1350 }, portrait: { width: 1300, height: 2300 } },
  // The whole stage: the clock drifts a long way across it (`NIGHT_SPOTS`), and in a pane the clock and its drift shrink together.
  night: { landscape: { width: 2560, height: 1440 }, portrait: { width: 1440, height: 2560 } },
}

/**
 * The month's design minimum when its sidebar is hidden: without the 640 px
 * side column and its gap the landscape grid is narrower, and without the
 * today band and the next-days strip the portrait one is shorter. Worked out
 * from the view's sizes. In landscape the title then sits above the weeks, so
 * the grid is taller than the full month's 1300 (five weeks of four lanes, the
 * weekday header and the title come to about 1360). A hidden title is not worth
 * a minimum of its own.
 */
export const MONTH_MINIMUMS_NO_SIDEBAR: Record<'landscape' | 'portrait', Minimum> = {
  landscape: { width: 1550, height: 1370 },
  portrait: { width: 1300, height: 1700 },
}

/** The smallest a day grid's tile is drawn at: a pane with more tiles than fit at this size is drawn on a bigger stage and scaled down. Tall enough for one event card and the "+N more" line under its head (app/utils/dayGrid.ts). */
export const MIN_DAY_TILE: Minimum = { width: 320, height: 264 }

/** The same for a full month, whose tiles are compact. */
export const MIN_MONTH_DAY_TILE: Minimum = { width: 184, height: 190 }

/**
 * The smallest a star chart card is drawn at: a pane with more cards than fit
 * at this size is drawn on a bigger stage and scaled down. Wide and tall enough
 * for the head (initial, name, total) and a row of star icons for a goal of ten
 * (app/utils/starChart.ts). The week strip needs a taller card than this
 * (`starWeekFits`), so it appears only where the pane gives the cards more room.
 */
export const MIN_STAR_TILE: Minimum = { width: 540, height: 208 }

/** The smallest the Today panel is drawn at, side by side in a wide pane and stacked in any other: room for the date, the weather and a day of a few events. */
export const TODAY_MINIMUMS: Record<'wide' | 'stacked', Minimum> = {
  wide: { width: 1240, height: 440 },
  stacked: { width: 740, height: 640 },
}

/** The week's wide layout needs this much width; a narrower box gets the seven-column one, as the week and photo view's pane does. */
export const WEEK_WIDE_MIN_WIDTH = 1800

/** What each day fewer than seven takes off the week's widths: a column and its gap, at the width the seven have at the minimum. */
const WEEK_DAY_WIDTH = { landscape: 229, portrait: 122 }
/** The narrowest a week of few days is drawn: its title in a pane needs this much. */
const WEEK_TITLE_WIDTH = 640

/** The least width a week of `days` days needs for a layout, given what seven need. */
const weekWidth = (orientation: 'landscape' | 'portrait', sevenDays: number, days: number): number =>
  days >= MAX_WEEK_DAYS ? sevenDays : Math.max(WEEK_TITLE_WIDTH, sevenDays - (MAX_WEEK_DAYS - days) * WEEK_DAY_WIDTH[orientation])

/** How a component is drawn in a pane: the virtual stage it lays out on, and the factor that shrinks that to the pane (1 for no shrinking). */
export interface PaneFit {
  stage: Stage
  scale: number
}

/** The options that change how much room a component needs. */
type PaneFitOptions = Partial<Pick<ResolvedPaneOptions, 'show_sidebar' | 'day_count'> & DayGridTop>

/** The least room a day grid needs: its tiles, under the title and the weekdays if it has them. */
function daysMinimum(grid: DayGrid | undefined, options: PaneFitOptions | undefined): Minimum {
  const tile = grid?.start === 'month' ? MIN_MONTH_DAY_TILE : MIN_DAY_TILE
  const columns = grid?.columns ?? 1
  return { width: columns * tile.width, height: (grid?.rows ?? 1) * tile.height + dayGridTopHeight(options, columns) }
}

/** The least room a star chart needs: its cards. */
function starsMinimum(grid: StarGrid | undefined): Minimum {
  return { width: (grid?.columns ?? 1) * MIN_STAR_TILE.width, height: (grid?.rows ?? 1) * MIN_STAR_TILE.height }
}

/** The virtual stage of the box's shape that is at least `least` each way, and the factor that shrinks it to the box. */
function fitAtLeast(box: { width: number, height: number }, orientation: 'landscape' | 'portrait', least: Minimum): PaneFit {
  const scale = Math.min(1, box.width / least.width, box.height / least.height)
  return { stage: { width: Math.round(box.width / scale), height: Math.round(box.height / scale), orientation }, scale }
}

/**
 * Picks the orientation a component draws in for a box, and the virtual stage
 * it is drawn on. A box taller than wide asks for portrait; so does the week
 * when it is narrower than `WEEK_WIDE_MIN_WIDTH`. A box at least as big as the
 * component's minimum is drawn at its real size; a smaller one is drawn on a
 * stage of the box's shape that is just big enough, and shrunk uniformly. The
 * day grid and the star chart have no minimum of their own: its tiles are what must not get too
 * small, so its minimum is `grid.rows` by `grid.columns` tiles of `MIN_DAY_TILE`
 * (`MIN_MONTH_DAY_TILE` in a full month, whose `grid` must be as `dayGridShape` gives it), under
 * the title and the weekdays if it has them (the star chart likewise, with `MIN_STAR_TILE`; without a grid, one tile, which is only a safe fallback). A month with its
 * sidebar hidden (`options.show_sidebar` false) has the smaller
 * `MONTH_MINIMUMS_NO_SIDEBAR`, and a week of fewer than seven days
 * (`options.day_count`) needs less width for either of its layouts.
 */
export function paneFit(component: LayoutComponent, box: { width: number, height: number }, grid?: DayGrid, options?: PaneFitOptions, starGrid?: StarGrid): PaneFit {
  const days = options?.day_count ?? MAX_WEEK_DAYS
  const narrowWeek = component === 'week' && box.width < weekWidth('landscape', WEEK_WIDE_MIN_WIDTH, days)
  const orientation = box.height > box.width || narrowWeek ? 'portrait' : 'landscape'
  switch (component) {
    // The photo frame draws to any box, and so do the tiles, which wrap to fit and leave out what does not.
    case 'photo':
    case 'tiles':
    case 'tiles_2':
    case 'tiles_3':
    case 'tiles_4':
      return { stage: { width: box.width, height: box.height, orientation }, scale: 1 }
    case 'days':
      return fitAtLeast(box, orientation, daysMinimum(grid, options))
    case 'stars':
      return fitAtLeast(box, orientation, starsMinimum(starGrid))
    case 'today':
      return fitAtLeast(box, orientation, TODAY_MINIMUMS[todayIsWide(box) ? 'wide' : 'stacked'])
    case 'week': {
      const { width, height } = COMPONENT_MINIMUMS.week[orientation]
      return fitAtLeast(box, orientation, { width: weekWidth(orientation, width, days), height })
    }
    case 'month':
      return fitAtLeast(box, orientation, (options?.show_sidebar === false ? MONTH_MINIMUMS_NO_SIDEBAR : COMPONENT_MINIMUMS.month)[orientation])
    default:
      return fitAtLeast(box, orientation, COMPONENT_MINIMUMS[component][orientation])
  }
}

/** Which side of its pane a component's content keeps to, each way. */
export interface PaneAnchor {
  x: 'left' | 'center' | 'right'
  y: 'top' | 'center' | 'bottom'
}

const CENTRED: PaneAnchor = { x: 'center', y: 'center' }

/**
 * Where a Tiles pane keeps its cards: at the wall's edges it touches, so cards
 * in a corner sit in the corner however big the pane is. A pane that reaches
 * across the wall or all the way down it is a strip, and its cards are centred.
 */
export function tilesAnchor(box: Pick<PaneBox, 'x' | 'y' | 'width' | 'height'>, stage: { width: number, height: number }): PaneAnchor {
  const left = box.x === 0
  const right = box.x + box.width === stage.width
  const top = box.y === 0
  const bottom = box.y + box.height === stage.height
  if ((left && right) || (top && bottom)) return CENTRED
  return { x: left ? 'left' : right ? 'right' : 'center', y: top ? 'top' : bottom ? 'bottom' : 'center' }
}

/** Whether a Tiles pane keeps its cards in the stage's top right corner. The offline badge sits there too, and moves aside. */
export function tilesAtTopRight(panes: readonly PaneBox[], stage: { width: number, height: number }): boolean {
  return panes.some((pane) => {
    if (!isTilesComponent(pane.component)) return false
    const { x, y } = tilesAnchor(pane, stage)
    return x === 'right' && y === 'top'
  })
}

/**
 * Whether one of the photo frame's pills, in `corners`, is at the stage's top
 * right corner: a photo pane touches that corner and a pill is in its top
 * right. The offline badge sits there too, and moves aside.
 */
export function photoPillAtTopRight(panes: readonly PaneBox[], stageWidth: number, corners: readonly Corner[]): boolean {
  return corners.includes('top-right') && panes.some(pane => pane.component === 'photo' && pane.y === 0 && pane.x + pane.width === stageWidth)
}
