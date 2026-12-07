import { HEAD_ITEMS, LANDSCAPE_CELL_ITEMS, PORTRAIT_CELL_ITEMS } from '../../shared/week-parts-layout'

// The sums behind the Classic week by part of day (PR 5.7b, architecture §4.6a,
// mocks 5m to 5r and 6n): how tall a Classic row is on a stage or in a pane, and
// so how many lines a cell holds and how many all-day bars the head holds. Soft
// counts four lines (landscape) or eight (portrait) whatever the height, which is
// right at the 2560×1440 stage; Classic's lines are 34px with no gap, and at the
// design minimum (1700×1000) a row is about 108px, too short for four lines and two
// bars, so Classic lets the height decide. Pure: no Vue or Nuxt imports.

/** The height of a line in a cell, and of an all-day bar in the head (px). */
export const PARTS_CLASSIC_LINE = 34
/** What a cell takes besides its lines: the row's 2px rule, 10px margins above and below and 2px of padding (px). */
export const PARTS_CLASSIC_CELL_OVERHEAD = 24
/** What the head takes before its bars: 8px of padding, the 46px date row and 6px under it; a gap of 6px goes between bars (px). */
export const PARTS_CLASSIC_HEAD_OVERHEAD = 60
const PARTS_CLASSIC_HEAD_GAP = 6

/** The stage's vertical padding, the gap between the header, the parts line and the rows, and the parts line's own height (px). */
const PADDING = 96
const GAP = 12
const PARTS_LINE = 41
/** The title's height in landscape and portrait; a takeover's greeting adds its own line and the 8px between them. */
const TITLE = { landscape: 84, portrait: 76 }
const GREETING = 62
const HEADER_GAP = 8

export interface ClassicPartsBox {
  /** The height of the stage or pane the view is drawn on (px). */
  height: number
  portrait: boolean
  /** Whether the title is drawn. */
  showTitle: boolean
  /** Whether a takeover's greeting is drawn (on a line of its own under the title). */
  greeting: boolean
}

/** The height of one of the seven rows in the box. */
export function classicPartsRowHeight({ height, portrait, showTitle, greeting }: ClassicPartsBox): number {
  const lines = [showTitle ? TITLE[portrait ? 'portrait' : 'landscape'] : 0, greeting ? GREETING : 0].filter(Boolean)
  const header = lines.reduce((sum, line) => sum + line, 0) + Math.max(0, lines.length - 1) * HEADER_GAP
  const gaps = (header > 0 ? 2 : 1) * GAP
  return (height - PADDING - header - PARTS_LINE - gaps) / 7
}

/** How many lines a cell of a row this tall holds (the last gives way to "+N more"): the stage's own count at most, and at least 1. */
export function classicPartsCellItems(rowHeight: number, portrait: boolean): number {
  const fits = Math.floor((rowHeight - PARTS_CLASSIC_CELL_OVERHEAD) / PARTS_CLASSIC_LINE)
  return Math.max(1, Math.min(fits, portrait ? PORTRAIT_CELL_ITEMS : LANDSCAPE_CELL_ITEMS))
}

/** How many all-day bars a head of a row this tall holds before "+N": two at most, and at least 1. */
export function classicPartsHeadItems(rowHeight: number): number {
  const fits = Math.floor((rowHeight - PARTS_CLASSIC_HEAD_OVERHEAD - 2 + PARTS_CLASSIC_HEAD_GAP) / (PARTS_CLASSIC_LINE + PARTS_CLASSIC_HEAD_GAP))
  return Math.max(1, Math.min(fits, HEAD_ITEMS))
}

/** The capacity of a Classic week by part of day in a box: its cell lines and head bars. */
export function classicPartsCapacity(box: ClassicPartsBox): { cellItems: number, headItems: number } {
  const row = classicPartsRowHeight(box)
  return { cellItems: classicPartsCellItems(row, box.portrait), headItems: classicPartsHeadItems(row) }
}

/** The ends of a head bar for `date`: round where the event starts or ends that day, square (8px) where it carries on into the next. */
export function classicHeadBarEnds(span: { first: string, last: string }, date: string): { roundStart: boolean, roundEnd: boolean } {
  return { roundStart: span.first === date, roundEnd: span.last === date }
}

/** The corners and margins of a head bar, as an all-day bar in the week has them: a round end is inset from the head's edge. */
export function classicHeadBarShape({ roundStart, roundEnd }: { roundStart: boolean, roundEnd: boolean }): { borderRadius: string, margin: string } {
  const start = roundStart ? '999px' : '8px'
  const end = roundEnd ? '999px' : '8px'
  return {
    borderRadius: `${start} ${end} ${end} ${start}`,
    margin: `0 ${roundEnd ? '8px' : '0'} 0 ${roundStart ? '8px' : '0'}`,
  }
}
