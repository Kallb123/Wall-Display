// The day grid's sizes (architecture §4.8a), in px on the stage the view is laid
// out on. The view sets its CSS from these, so the capacity worked out here and
// what is drawn cannot drift apart. Pure: no Nuxt or Vue imports.
//
// Soft draws rounded tiles with cards; Classic (architecture §4.6a) draws ruled
// cells with 34px lines, so it has sizes of its own (`CLASSIC_DAY_*`) and every
// function that depends on them takes the style. Soft's numbers are unchanged.

import type { Style } from '../../shared/styles'

/** The space between the grid and the edge of the stage. */
export const DAY_GRID_PADDING = 24
/** The gap between tiles, both ways. */
export const DAY_GRID_GAP = 14
/** The padding inside a tile. */
export const DAY_TILE_PADDING = 18
/** A tile's head: the date and weekday over the "3 events" line. */
export const DAY_HEAD_HEIGHT = 98
/** Between the head and the first card. */
export const DAY_HEAD_GAP = 10
/** An event card: the title over the time. */
export const DAY_CARD_HEIGHT = 74
/** Between cards. */
export const DAY_CARD_GAP = 8
/** The "+N more" line, under the last card. It is shorter than a card, so a full tile can often keep as many cards (`dayGridOverflowItems`). */
export const DAY_MORE_HEIGHT = 36

/** Classic: the space between the grid and the edge of a full stage. A pane has none (`classicDayPadding`). */
export const CLASSIC_DAY_PADDING = 24
/** Classic: a cell's head and rules, from its top edge to its first line: the 2px rule, 4px inset, the 50px date row, 5px, the 26px "N events" line, 5px, and 6px below the last line. */
export const CLASSIC_DAY_HEAD_HEIGHT = 98
/** Classic: an event line, and the gap between two. */
export const CLASSIC_DAY_LINE_HEIGHT = 34
export const CLASSIC_DAY_LINE_GAP = 5
/** Classic: the "+N more" line, the same height as an event line. */
export const CLASSIC_DAY_MORE_HEIGHT = 34

/**
 * A full month (`start: 'month'`) has small tiles, so it is drawn compact: Soft
 * has a smaller head with no "N events" line and one-line cards, and Classic,
 * whose events are one line already, only loses the "N events" line.
 */
export const COMPACT_TILE_PADDING = 10
export const COMPACT_HEAD_HEIGHT = 48
export const COMPACT_HEAD_GAP = 6
export const COMPACT_CARD_HEIGHT = 34
export const COMPACT_CARD_GAP = 5
export const COMPACT_MORE_HEIGHT = 28
/** The card with its time under its title (`compactFor`). */
export const STACKED_CARD_HEIGHT = 58
const STACKED_BELOW_WIDTH = 230
const STACKED_FROM_HEIGHT = 300
/** Whether a grid's tiles are a full month's small ones, and if so whether their cards are stacked. */
export type Compact = boolean | 'stacked'
export const COMPACT_CLASSIC_HEAD_HEIGHT = CLASSIC_DAY_HEAD_HEIGHT - 31

/** The title above the tiles (`show_dates_title`) and the weekday names (`weekdays_on_top`), each with the space under it. */
export const DAY_TITLE_HEIGHT = 96
export const DAY_WEEKDAYS_HEIGHT = 40

/** What a grid has above its tiles. */
export interface DayGridTop {
  show_dates_title: boolean
  weekdays_on_top: boolean
}

/** The height of what is above the tiles. The weekdays are only drawn over seven columns. */
export const dayGridTopHeight = (options: Partial<DayGridTop> | undefined, columns: number): number =>
  (options?.show_dates_title ? DAY_TITLE_HEIGHT : 0) + (options?.weekdays_on_top && columns === 7 ? DAY_WEEKDAYS_HEIGHT : 0)

/** Classic's margin round the grid: on a full stage only. A pane is flush, so a cell at `MIN_DAY_TILE` is that size. */
export const classicDayPadding = (pane: boolean): number => pane ? 0 : CLASSIC_DAY_PADDING

/** The height of one tile when `rows` of them share a stage of `stageHeight`. Classic has no gaps, and no margin in a `pane`. */
export function dayTileHeight(stageHeight: number, rows: number, style: Style = 'soft', pane = false): number {
  if (style === 'classic') return Math.max(0, (stageHeight - 2 * classicDayPadding(pane)) / rows)
  return Math.max(0, (stageHeight - 2 * DAY_GRID_PADDING - (rows - 1) * DAY_GRID_GAP) / rows)
}

/** The width of one tile when `columns` of them share a stage of `stageWidth`. */
export function dayTileWidth(stageWidth: number, columns: number, style: Style = 'soft', pane = false): number {
  if (style === 'classic') return Math.max(0, (stageWidth - 2 * classicDayPadding(pane)) / columns)
  return Math.max(0, (stageWidth - 2 * DAY_GRID_PADDING - (columns - 1) * DAY_GRID_GAP) / columns)
}

/** Soft's card in a full month's tile. */
export const compactCardHeight = (compact: Compact): number => compact === 'stacked' ? STACKED_CARD_HEIGHT : COMPACT_CARD_HEIGHT

/** How a full month's tiles are drawn in Soft: with the time under the title when they are too narrow for both on a line and tall enough to spare the room, as on a portrait wall. */
export const compactFor = (tileWidth: number, tileHeight: number): Compact =>
  tileWidth < STACKED_BELOW_WIDTH && tileHeight >= STACKED_FROM_HEIGHT ? 'stacked' : true

/** Soft's room for cards under a compact tile's head. */
const compactRoom = (tileHeight: number): number => tileHeight - 2 * COMPACT_TILE_PADDING - COMPACT_HEAD_HEIGHT - COMPACT_HEAD_GAP

/**
 * How many lines (cards, or the "+N more" line in place of the last) a tile of
 * `tileHeight` holds under its head, in `style`. At least 1: a tile always has the layout's
 * one line, and the tile clips what does not fit rather than letting it spill. `compact` is a full month's tiles.
 */
export function dayGridCellItems(tileHeight: number, style: Style = 'soft', compact: Compact = false): number {
  if (style === 'classic') {
    const head = compact ? COMPACT_CLASSIC_HEAD_HEIGHT : CLASSIC_DAY_HEAD_HEIGHT
    return Math.max(1, Math.floor((tileHeight - head + CLASSIC_DAY_LINE_GAP) / (CLASSIC_DAY_LINE_HEIGHT + CLASSIC_DAY_LINE_GAP)))
  }
  if (compact) return Math.max(1, Math.floor((compactRoom(tileHeight) + COMPACT_CARD_GAP) / (compactCardHeight(compact) + COMPACT_CARD_GAP)))
  const room = tileHeight - 2 * DAY_TILE_PADDING - DAY_HEAD_HEIGHT - DAY_HEAD_GAP
  return Math.max(1, Math.floor((room + DAY_CARD_GAP) / (DAY_CARD_HEIGHT + DAY_CARD_GAP)))
}

/**
 * How many cards a full tile of `tileHeight` shows above its "+N more" line:
 * as many as fit with the line under them, so it is `dayGridCellItems` or one
 * fewer. A tile at least `MIN_DAY_TILE` tall (app/utils/layouts.ts) holds one.
 */
export function dayGridOverflowItems(tileHeight: number, style: Style = 'soft', compact: Compact = false): number {
  if (style === 'classic') {
    const head = compact ? COMPACT_CLASSIC_HEAD_HEIGHT : CLASSIC_DAY_HEAD_HEIGHT
    const lines = Math.floor((tileHeight - head - CLASSIC_DAY_MORE_HEIGHT) / (CLASSIC_DAY_LINE_HEIGHT + CLASSIC_DAY_LINE_GAP))
    return Math.min(dayGridCellItems(tileHeight, style, compact), Math.max(0, lines))
  }
  if (compact) {
    const cards = Math.floor((compactRoom(tileHeight) - COMPACT_MORE_HEIGHT) / (compactCardHeight(compact) + COMPACT_CARD_GAP))
    return Math.min(dayGridCellItems(tileHeight, style, compact), Math.max(0, cards))
  }
  const room = tileHeight - 2 * DAY_TILE_PADDING - DAY_HEAD_HEIGHT - DAY_HEAD_GAP - DAY_MORE_HEIGHT
  return Math.min(dayGridCellItems(tileHeight), Math.max(0, Math.floor(room / (DAY_CARD_HEIGHT + DAY_CARD_GAP))))
}

/** The height left under `lines` cards (or lines) of a tile of `tileHeight`, with the gap under the last. */
export function dayGridFreeHeight(tileHeight: number, lines: number, style: Style = 'soft', compact: Compact = false): number {
  if (style === 'classic') {
    return tileHeight - (compact ? COMPACT_CLASSIC_HEAD_HEIGHT : CLASSIC_DAY_HEAD_HEIGHT) - lines * (CLASSIC_DAY_LINE_HEIGHT + CLASSIC_DAY_LINE_GAP)
  }
  if (compact) return compactRoom(tileHeight) - lines * (compactCardHeight(compact) + COMPACT_CARD_GAP)
  return tileHeight - 2 * DAY_TILE_PADDING - DAY_HEAD_HEIGHT - DAY_HEAD_GAP - lines * (DAY_CARD_HEIGHT + DAY_CARD_GAP)
}
