<script setup lang="ts">
import { useCalendarMotion } from '~/composables/useCalendarMotion'
import { useWrapFit } from '~/composables/useWrapFit'
import { decorationAccent, decorationPeople, tileArt } from '~/utils/specialDays'
import { MIN_FILL_ART_HEIGHT, wrappedLines } from '~/utils/artRoom'
import { eventLabel } from '~/utils/eventLabel'
import { eventFill, isFilled } from '~/utils/eventFill'
import { tileTint } from '~/utils/themes'
import { formatHighLow, weatherIcon } from '~/utils/weather'
import {
  CLASSIC_DAY_LINE_GAP, CLASSIC_DAY_LINE_HEIGHT, CLASSIC_DAY_MORE_HEIGHT,
  DAY_CARD_GAP, DAY_CARD_HEIGHT, DAY_GRID_GAP, DAY_GRID_PADDING, DAY_HEAD_GAP, DAY_HEAD_HEIGHT, DAY_MORE_HEIGHT, DAY_TILE_PADDING,
  COMPACT_CARD_GAP, COMPACT_HEAD_GAP, COMPACT_HEAD_HEIGHT, COMPACT_MORE_HEIGHT, COMPACT_TILE_PADDING, DAY_TITLE_HEIGHT, DAY_WEEKDAYS_HEIGHT,
  classicDayPadding, compactCardHeight, compactFor, dayGridCellItems, dayGridFreeHeight, dayGridOverflowItems, dayGridTopHeight, dayTileHeight, dayTileWidth,
} from '../../utils/dayGrid'
import { splitTitle } from '../../utils/weekView'
import { showsLocations, styleOf } from '../../utils/views'
import type { ViewProps } from '../../utils/views'
import { dayGridLayout, dayGridShape } from '../../../shared/day-grid-layout'
import type { DayGridBar, DayGridCell, DayGridItem } from '../../../shared/day-grid-layout'
import { DEFAULT_DAY_GRID, DEFAULT_PANE_OPTIONS } from '../../../shared/layouts'
import { eventLocation } from '../../../shared/location'
import type { CalendarEvent } from '../../../shared/types/events'
import type { ItemPeople } from '../../../shared/month-layout'
import SpecialPerson from './SpecialPerson.vue'
import TileArtFill from './TileArtFill.vue'
import { specialDayArtUrl } from '../../../shared/special-days'
import { todayIn } from '../../../shared/dates'
import { eventSpan } from '../../../shared/event-days'
import { forecastOn, windOf } from '../../../shared/weather'
import { MAX_BADGE_INITIALS } from '../../../shared/week-layout'

// The day grid (architecture §4.8a): a layout component, drawn in a pane of a
// custom layout or on the whole stage. Rounded tiles in rows and columns, one
// day in each, from today (or the start of this week) onwards. A tile has a
// head (the date large with its weekday, the month on the first tile and the
// 1st, the number of events, the day's forecast) and the day's events as
// stacked cards: title over time, with the people as overlapping badges at the
// right. "+N more" when the tile is full.
//
// Which day is in which tile, what each event shows and how many fit is the
// layout engine's (`dayGridLayout`); the view only tells it how many lines a
// tile holds, from the tile's height (`dayGridCellItems`). Every size here is a
// constant of app/utils/dayGrid.ts, set on the root as CSS variables, so the
// capacity and the drawing cannot drift. A tile clips anything that does not
// fit. Colour is neutral: the theme's tile, surface and accent tokens only.
//
// Today's tile is tinted as the month's is, with the filled date. Under
// `start: 'week'` the days before today are under the month's veil, and an
// event that is over is dimmed. A special day's tint and art are drawn as in
// the month: the art fills what the events leave of the tile when that is tall
// enough (`MIN_FILL_ART_HEIGHT`), and is small beside the date when it is not. The takeover's palette is the stage's theme, so it reaches here
// with no code of its own.
//
// Classic (architecture §4.6a, mocks 6a to 6f and 6p) is this same component with
// other CSS and a little other markup, chosen by `data-style` on the root. There
// are no tiles or cards: the cells are ruled (2px lines above and beside them, no
// gap), and a cell's head is the date circle, the weekday in small caps, the
// forecast and the "N events" line. An event is a 34px line, a dot in the
// person's colour (up to three, overlapping) in place of the badges, its time and
// its title; an all-day event is a flat bar in the person's fill with pill ends
// where the event starts and ends and 8px ones where it carries on into the next
// day. Today is one tint inset from the rules, a decorated day's is the 26% mix
// of its colour with its art in the corner, and the past days of a grid that
// starts at the week's beginning get one veil for each run of them in a row, so
// the events on them are dimmed by the veil alone (on today, events that are over
// are dimmed as in Soft). A line is 39px with its gap where Soft's card is 82px,
// so a Classic cell holds about twice the events (`dayGridCellItems`). In a pane
// the grid is flush: the margin is only on a full stage, so a cell at
// `MIN_DAY_TILE` is exactly that size.
//
// An event of a day or more is one bar across the tiles it is on, as in the
// month, with its title once: the engine gives it a line that is free on all its
// days, the tiles leave that line empty (`linesOf`), and the bar is drawn over
// them and over the gaps between them, under the veils. It is broken only at the
// end of a row, or by a full day that has no line for it. A bar's line is fixed,
// so the events above one in a tile keep their height (`mayGrow`).
//
// Pane options (architecture §4.8), for a pane of a custom layout; without
// them the view is as it always was. `fill_events` fills a card with its
// person's colour instead of the neutral card, split between the people when
// there are several (`eventFill`), and `show_initials: false` leaves a filled
// card's badges out so the title has the room. `wrap_titles` lets a title take
// up to three lines: the engine has already decided how many cards fit at the
// fixed height, so a wrapped card only uses the tile's spare room, and
// `useWrapFit` turns wrapping on one card at a time while the tile's cards
// still fit (each `.cards` is the fixed-size box, each card an item in it).
//
// A full month (`start: 'month'`) is the weeks of the month, seven columns and
// as many rows as it needs, with the days of the months beside it quieter. Its
// tiles are small, so they are `compact`: no "N events" line, and in Soft a card
// is one line, its time before its title and no location, as many to a tile as
// the month view has (or two, the time under the title, in the narrow and tall
// tiles of a portrait wall: `compactFor`). `show_dates_title` puts the month (or the first and last
// dates of any other grid) above the tiles, and `weekdays_on_top` names the
// weekdays once above seven columns in place of on every tile. What is above
// the tiles comes out of their height (`dayGridTopHeight`).
//
// An event's location is a third line on its card, after the time and as quiet,
// only where there is room: once the titles have theirs, `useWrapFit` turns it
// on (`data-location="on"`) card by card while the tile's cards still fit, and
// the card grows by that line, as a wrapped one does. A card with no location,
// or with locations switched off (the display's preference, or the pane's
// option), is as it always was.
// `showLocations: undefined` keeps Vue from reading a prop that is left out as false: left out means on.
const props = withDefaults(defineProps<ViewProps>(), { showLocations: undefined })

const options = computed(() => props.paneOptions ?? DEFAULT_PANE_OPTIONS)
const style = computed(() => styleOf(props, 'days'))
const classic = computed(() => style.value === 'classic')
/** Whether the cards show their people's initials: always, unless they are coloured and the pane asks for none. */
const showInitials = computed(() => !options.value.fill_events || options.value.show_initials)
const root = ref<HTMLElement | null>(null)
useWrapFit(root, () => options.value.wrap_titles)
useCalendarMotion(root, props)

/** Whether a card is filled: the option asks for it, or an event style gives the event a colour. */
const fillsCard = (event: CalendarEvent): boolean => isFilled(event, options.value.fill_events)

/** A filled card's background and the ring of its overlapping badges (the same colour, so they are cut out of the card). A transparent one has neither, not even the neutral card. */
function cardStyle(event: CalendarEvent) {
  if (!fillsCard(event) && event.style_colour === undefined) return undefined
  const { background, ring } = eventFill(event.people, event.style_colour)
  return { background, '--card-ring': ring }
}

/** The location a card shows, or null for none (no location, only a link, or locations switched off). */
const locationOf = (event: CalendarEvent): string | null => showsLocations(props) && !(compact.value && !classic.value) ? eventLocation(event.location) : null

const grid = computed(() => dayGridShape(props.dayGrid ?? DEFAULT_DAY_GRID, props.daysFrom ?? todayIn(props.now, props.timezone), props.weekStart))
/** A full month's small tiles, and in Soft whether their cards are stacked. */
const compact = computed(() => grid.value.start === 'month' && (classic.value || compactFor(dayTileWidth(props.stage.width, grid.value.columns), tileHeight.value)))
const topHeight = computed(() => dayGridTopHeight(options.value, grid.value.columns))

const tileHeight = computed(() => dayTileHeight(props.stage.height - topHeight.value, grid.value.rows, style.value, props.pane))
const cellItems = computed(() => dayGridCellItems(tileHeight.value, style.value, compact.value))
const overflowItems = computed(() => dayGridOverflowItems(tileHeight.value, style.value, compact.value))

const layout = computed(() => dayGridLayout({
  now: props.now,
  timeZone: props.timezone,
  weekStart: props.weekStart,
  grid: grid.value,
  from: props.daysFrom,
  events: props.events,
  cellItems: cellItems.value,
  overflowItems: overflowItems.value,
}))

const title = computed(() => splitTitle(layout.value.title))
/** The weekdays above the columns, or null when they are on the tiles. */
const weekdays = computed(() => options.value.weekdays_on_top ? layout.value.weekdays : null)

const { days: binDays } = useBins()
/** Whether a day has too many bins beside its number for the wind to fit as well. */
const crowded = (date: string) => (binDays.value.get(date)?.length ?? 0) > 2

/** The weather icon and the day's high, or null when the forecast has neither, the pane's option is off, or the day is over (the grid can start at the week's beginning). */
function forecastOf(date: string) {
  if (!(props.paneOptions?.weather_on_dates ?? true)) return null
  const forecast = forecastOn(props.weather, date, todayIn(props.now, props.timezone))
  if (!forecast) return null
  const text = formatHighLow({ high: forecast.high, low: null })
  const icon = weatherIcon(forecast.condition)
  const wind = windOf(props.weather, forecast.wind_speed)
  return icon || text || wind ? { icon, text, wind } : null
}

/** What a decorated date has: the first day's id and accent (they set the tint) and every day's art. */
const decorated = computed(() => new Map(props.specialDays.tiles.flatMap(({ date, days }) => {
  const first = days[0]
  return first ? [[date, { id: first.id, accent: decorationAccent(first), art: tileArt(days), people: decorationPeople(days) }] as const] : []
})))

/** About how much taller than its fixed height a card gets when `useWrapFit` has the room: its title's further lines and its location. The events come before the art, so this is kept for them. */
function cardGrowth(item: DayGridItem): number {
  const place = locationOf(item.event) ? (classic.value ? 22 : 40) : 0
  if (!options.value.wrap_titles) return place
  const [size, line] = classic.value ? [20, 24] : compact.value ? [21, 26] : [28, 32]
  // The tile's and the card's padding, then what is beside the title: its badges or dots, and its time where that is on the same line.
  const badges = showInitials.value ? item.initials.length * 28 : 0
  const time = item.time && (classic.value || compact.value === true) ? 70 : 0
  const width = dayTileWidth(props.stage.width, grid.value.columns, style.value, props.pane) - (classic.value ? 40 : compact.value ? 44 : 78) - badges - time
  return (wrappedLines(eventLabel(item.event), width, size) - 1) * line + place
}

/** The dates whose special day's art fills the tile under its events, because they leave it the room, rather than sitting small beside the date. A tile with no events always has it, and a full one ("+N more") never. */
const filled = computed(() => new Set(layout.value.cells.filter((cell) => {
  if (!decorated.value.get(cell.date)?.art.length) return false
  if (cell.count === 0) return true
  if (cell.more) return false
  const lines = linesOf(cell)
  const growth = lines.reduce((sum, item, lane) => sum + (item && mayGrow(cell, lane) ? cardGrowth(item) : 0), 0)
  return dayGridFreeHeight(tileHeight.value, lines.length, style.value, compact.value) - growth >= MIN_FILL_ART_HEIGHT
}).map(cell => cell.date)))
const fillsTile = (cell: DayGridCell): boolean => filled.value.has(cell.date)

/** The art beside the date: none when it fills the tile instead. */
const headArt = (cell: DayGridCell): string[] => fillsTile(cell) ? [] : decorated.value.get(cell.date)?.art ?? []

function tileBackground(cell: DayGridCell): string {
  const base = cell.today ? 'var(--today-cell)' : cell.outside ? 'var(--tile-out)' : 'var(--tile)'
  const special = decorated.value.get(cell.date)
  return special ? tileTint(special.accent, base) : base
}

/** A cell's place in the grid, set outright so the bars and the veils (which share the grid) don't push the cells aside. */
const placement = (index: number) => ({ gridRow: Math.floor(index / grid.value.columns) + 1, gridColumn: (index % grid.value.columns) + 1 })

/** Classic: the 2px rules above a cell (every row but the first) and beside it (every column but the first). */
const ruled = (index: number) => ({ 'rule-top': index >= grid.value.columns, 'rule-left': index % grid.value.columns > 0 })

/** Classic: the tint behind a cell: today's, or a decorated day's mixed into the ground (or today's tint, which it then sits on), else none. */
function classicTint(cell: DayGridCell): string | undefined {
  const special = decorated.value.get(cell.date)
  const base = cell.today ? 'var(--today-cell)' : 'var(--bg)'
  if (special) return tileTint(special.accent, base)
  return cell.today ? base : undefined
}

/** One veil for each run of consecutive past cells in a grid row, as grid areas. They are over the bars, which cross from past days into today. */
const veils = computed(() => {
  const { columns } = grid.value
  const runs: { row: number, column: number, span: number }[] = []
  layout.value.cells.forEach((cell, index) => {
    if (!cell.past) return
    const column = index % columns
    const last = runs[runs.length - 1]
    if (last && column > 0 && last.row === Math.floor(index / columns) + 1) last.span++
    else runs.push({ row: Math.floor(index / columns) + 1, column: column + 1, span: 1 })
  })
  return runs
})

/** A tile's lines: its own events, and a space (null) where a bar crosses it or a line above one is empty. */
function linesOf(cell: DayGridCell): (DayGridItem | null)[] {
  const lines: (DayGridItem | null)[] = Array.from({ length: (cell.items.at(-1)?.lane ?? -1) + 1 }, () => null)
  for (const item of cell.items) if (!item.joined) lines[item.lane] = item
  return lines
}

/** Whether a line may grow to wrap its title or show its location: only below the last bar in the tile, which it would otherwise push its neighbours away from. */
const mayGrow = (cell: DayGridCell, lane: number): boolean => !cell.items.some(item => item.joined && item.lane > lane)

/** Whether a bar is dimmed as over, as a card is. In Classic the veil alone dims past days. */
const isDimmed = (bar: DayGridBar): boolean => bar.past && !(classic.value && layout.value.cells[bar.row * grid.value.columns + bar.column]!.past)

/** A bar's place: its row and columns, down past the head and the lines above its own. Its ends are round where the event starts and ends; elsewhere they run to the edge of the tile. */
function barStyle(bar: DayGridBar) {
  const inset = classic.value ? '8px' : 'var(--tile-padding)'
  const round = classic.value ? '999px' : 'var(--card-radius)'
  const start = bar.startsHere ? round : 'var(--classic-bar-end)'
  const end = bar.endsHere ? round : 'var(--classic-bar-end)'
  return {
    gridRow: `${bar.row + 1} / span 1`,
    gridColumn: `${bar.column + 1} / span ${bar.span}`,
    marginTop: `calc(var(--bars-top) + ${classic.value && bar.row > 0 ? 'var(--classic-rule-major)' : '0px'} + ${bar.lane} * (var(--card-height) + var(--card-gap)))`,
    marginLeft: bar.startsHere ? inset : '0',
    marginRight: bar.endsHere ? inset : '0',
    borderRadius: `${start} ${end} ${end} ${start}`,
    ...(classic.value ? { background: eventFill(bar.event.people, bar.event.style_colour).background } : cardStyle(bar.event)),
  }
}

/** Classic: a line's own look where it is not the plain dot, time and title: an all-day bar (the person's fill, pill ends where the event starts or ends and 8px ones where it goes on), or, with `fill_events`, a flat strip. */
function lineStyle(item: DayGridItem, cell: DayGridCell) {
  if (!item.allDay) return cardStyle(item.event)
  const span = eventSpan(item.event, props.timezone)
  const before = !!span && span.first < cell.date
  const after = !!span && span.last > cell.date
  const left = before ? 'var(--classic-bar-end)' : '999px'
  const right = after ? 'var(--classic-bar-end)' : '999px'
  return {
    background: eventFill(item.event.people, item.event.style_colour).background,
    borderRadius: `${left} ${right} ${right} ${left}`,
    marginLeft: before ? '0' : '8px',
    marginRight: after ? '0' : '8px',
  }
}

/** Classic: the dots of an item, one for each person it shows (a muted one for nobody), keyed by person. */
function dotsOf(item: ItemPeople): { id: string, colour: string }[] {
  const people = item.people.slice(0, MAX_BADGE_INITIALS).map(person => ({ id: person.id, colour: person.colour }))
  return people.length ? people : [{ id: 'nobody', colour: 'var(--muted)' }]
}

/** The badges an item gets: its first people. Keyed by person, as two can share an initial. */
function badgesOf(item: ItemPeople): { id: string, initial: string, colour: string }[] {
  return item.initials.slice(0, MAX_BADGE_INITIALS).map((initial, index) => ({ id: item.people[index]!.id, initial, colour: item.people[index]!.colour }))
}

const countText = (count: number): string => count === 0 ? 'No events' : count === 1 ? '1 event' : `${count} events`

const cssVars = computed(() => classic.value
  // Classic has no tile padding or head to size: its cells are ruled and its head is as tall as its two rows.
  ? {
      '--grid-padding': `${classicDayPadding(props.pane ?? false)}px`,
      '--grid-gap': '0px',
      '--card-height': `${CLASSIC_DAY_LINE_HEIGHT}px`,
      '--card-gap': `${CLASSIC_DAY_LINE_GAP}px`,
      '--more-height': `${CLASSIC_DAY_MORE_HEIGHT}px`,
      // The head's inset and its date row (and the "N events" line), each with its gap: see `CLASSIC_DAY_HEAD_HEIGHT`.
      '--bars-top': `${compact.value ? 59 : 90}px`,
      '--rows': grid.value.rows,
      '--columns': grid.value.columns,
    }
  : {
      '--grid-padding': `${DAY_GRID_PADDING}px`,
      '--grid-gap': `${DAY_GRID_GAP}px`,
      '--tile-padding': `${compact.value ? COMPACT_TILE_PADDING : DAY_TILE_PADDING}px`,
      '--head-height': `${compact.value ? COMPACT_HEAD_HEIGHT : DAY_HEAD_HEIGHT}px`,
      '--head-gap': `${compact.value ? COMPACT_HEAD_GAP : DAY_HEAD_GAP}px`,
      '--card-height': `${compact.value ? compactCardHeight(compact.value) : DAY_CARD_HEIGHT}px`,
      '--card-gap': `${compact.value ? COMPACT_CARD_GAP : DAY_CARD_GAP}px`,
      '--more-height': `${compact.value ? COMPACT_MORE_HEIGHT : DAY_MORE_HEIGHT}px`,
      '--bars-top': 'calc(var(--tile-padding) + var(--head-height) + var(--head-gap))',
      '--card-radius': compact.value ? '12px' : '22px',
      '--rows': grid.value.rows,
      '--columns': grid.value.columns,
    })
</script>

<template>
  <section ref="root" class="view" :class="{ compact, stacked: compact === 'stacked' }" :style="cssVars" data-testid="day-grid-view" :data-style="styleOf(props, 'days')">
    <h1 v-if="options.show_dates_title" class="title" :style="{ height: `${DAY_TITLE_HEIGHT}px` }" data-motion="text" data-testid="day-grid-title">
      <!-- The space is for the text ("October 2026"); between flex items it takes no room. -->
      <span class="title-range">{{ title.range }}</span>{{ ' ' }}<span v-if="title.year" class="title-year">{{ title.year }}</span>
    </h1>
    <div v-if="weekdays" class="weekdays" :style="{ height: `${DAY_WEEKDAYS_HEIGHT}px` }" data-testid="day-grid-weekdays">
      <span v-for="name in weekdays" :key="name">{{ name }}</span>
    </div>
    <div class="tiles" :data-motion-dates="grid.rows > 1 ? 'y' : 'x'" data-testid="day-grid-tiles">
      <div
        v-for="(cell, position) in layout.cells"
        :key="cell.date"
        class="tile"
        :class="[{ today: cell.today, outside: cell.outside }, classic ? ruled(position) : undefined]"
        :style="classic ? placement(position) : { ...placement(position), background: tileBackground(cell) }"
        data-testid="day-tile"
        :data-date="cell.date"
        :data-today="cell.today"
        :data-past="cell.past"
        :data-special="decorated.get(cell.date)?.id"
      >
        <div v-if="classic" class="tint" :style="{ background: classicTint(cell) }" />
        <header class="head">
          <div class="when">
            <span class="number" :class="{ today: cell.today }" :data-testid="cell.today ? 'today-number' : undefined">{{ cell.day }}</span>
            <span v-if="!weekdays || cell.month" class="names">
              <span v-if="!weekdays" class="weekday">{{ cell.weekday }}</span>
              <span v-if="cell.month" class="month" data-testid="tile-month">{{ cell.month }}</span>
            </span>
            <BinMarks :date="cell.date" :size="compact ? 30 : 36" />
            <span v-if="headArt(cell).length || decorated.get(cell.date)?.people.length" class="tile-art">
              <SpecialPerson
                v-for="person in decorated.get(cell.date)!.people"
                :key="person.id"
                :person="person"
                :variant="classic ? 'dot' : 'badge'"
                :size="classic ? '16px' : '36px'"
              />
              <img
                v-for="(name, index) in headArt(cell)"
                :key="`${name}-${index}`"
                :src="specialDayArtUrl(name)"
                alt=""
                draggable="false"
                data-testid="tile-art"
              >
            </span>
            <span v-if="forecastOf(cell.date)" class="weather" data-testid="day-weather">
              <AppIcon v-if="forecastOf(cell.date)!.icon" :icon="forecastOf(cell.date)!.icon!" :size="classic ? 26 : 30" />
              <span v-if="forecastOf(cell.date)!.text">{{ forecastOf(cell.date)!.text }}</span>
              <WindMark v-if="forecastOf(cell.date)!.wind && !crowded(cell.date)" :wind="forecastOf(cell.date)!.wind!" short />
            </span>
          </div>
          <div v-if="!compact" class="count" data-testid="tile-count">
            {{ countText(cell.count) }}
          </div>
        </header>

        <div class="cards" data-wrap-box>
          <template v-for="(item, lane) in linesOf(cell)" :key="item?.event.id ?? `space-${lane}`">
          <div v-if="!item" class="space" />
          <div
            v-else
            class="card"
            :class="{ past: classic ? item.past && !cell.past : item.past, filled: fillsCard(item.event) && !(classic && item.allDay), bar: classic && item.allDay }"
            :style="classic ? lineStyle(item, cell) : cardStyle(item.event)"
            :data-wrap-item="mayGrow(cell, lane) ? '' : undefined"
            data-motion="event"
            data-testid="event"
          >
            <span v-if="classic && (showInitials || item.allDay)" class="dots">
              <span v-for="dot in dotsOf(item)" :key="dot.id" class="dot" :style="{ background: dot.colour }" />
            </span>
            <span class="lines">
              <span class="name">{{ eventLabel(item.event) }}</span>
              <span v-if="item.time || !(classic || compact === true)" class="time">{{ item.time ?? 'All day' }}</span>
              <span v-if="locationOf(item.event)" class="place" data-location-line data-testid="event-location">{{ locationOf(item.event) }}</span>
            </span>
            <span v-if="!classic && item.initials.length && showInitials" class="badges">
              <span
                v-for="badge in badgesOf(item)"
                :key="badge.id"
                class="badge"
                :style="{ background: badge.colour }"
              >{{ badge.initial }}</span>
            </span>
          </div>
          </template>
          <div v-if="cell.more" class="more" data-motion="event" data-testid="more">
            +{{ cell.more }} more
          </div>
          <TileArtFill v-if="fillsTile(cell)" class="art-fill" :art="decorated.get(cell.date)!.art" />
        </div>
      </div>

      <!-- An event of a day or more: one bar across its days. -->
      <div
        v-for="bar in layout.bars"
        :key="`${bar.event.id}-${bar.row}-${bar.column}`"
        class="card across"
        :class="{ past: isDimmed(bar), filled: fillsCard(bar.event) && !classic, bar: classic }"
        :style="barStyle(bar)"
        data-motion="event"
        data-testid="event"
        data-kind="bar"
      >
        <span v-if="classic" class="dots">
          <span v-for="dot in dotsOf(bar)" :key="dot.id" class="dot" :style="{ background: dot.colour }" />
        </span>
        <span class="lines">
          <span class="name">{{ eventLabel(bar.event) }}</span>
          <span v-if="bar.time || !(classic || compact === true)" class="time">{{ bar.time ?? 'All day' }}</span>
        </span>
        <span v-if="!classic && bar.initials.length && showInitials" class="badges">
          <span
            v-for="badge in badgesOf(bar)"
            :key="badge.id"
            class="badge"
            :style="{ background: badge.colour }"
          >{{ badge.initial }}</span>
        </span>
      </div>

      <!-- Last, so it is over the tiles and the bars: a veil for each run of past days in a row. -->
      <div
        v-for="run in veils"
        :key="`${run.row}-${run.column}`"
        class="veil"
        :style="{ gridRow: `${run.row} / span 1`, gridColumn: `${run.column} / span ${run.span}` }"
        data-testid="veil"
      />
    </div>
  </section>
</template>

<style scoped>
/* Sizes are px on the stage the view is laid out on; the ones the capacity depends on come from app/utils/dayGrid.ts as variables. */
.view {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  padding: var(--grid-padding);
  overflow: hidden;
}

.tiles {
  position: relative;
  display: grid;
  flex: 1;
  grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
  grid-template-rows: repeat(var(--rows), minmax(0, 1fr));
  gap: var(--grid-gap);
  min-height: 0;
}

/* The title and the weekdays, each as tall as app/utils/dayGrid.ts says with the space under it. */
.title {
  display: flex;
  flex: none;
  align-items: baseline;
  gap: 20px;
  box-sizing: border-box;
  margin: 0;
  padding: 4px 12px 0;
  overflow: hidden;
  font-family: var(--font-display);
  font-weight: 400;
  line-height: 1;
  white-space: nowrap;
}

.title-range {
  font-size: 72px;
  letter-spacing: -0.02em;
}

.title-year {
  color: var(--muted);
  font-size: 40px;
}

.weekdays {
  display: grid;
  flex: none;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  column-gap: var(--grid-gap);
  color: var(--muted);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 0.08em;
  line-height: 32px;
  text-transform: uppercase;
}

.weekdays span {
  padding-left: 16px;
}

.tile {
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: var(--head-gap);
  min-width: 0;
  min-height: 0;
  padding: var(--tile-padding);
  overflow: hidden;
  border-radius: 36px;
  /* The cards: a touch of the text colour over whatever the tile is, so they show on today's and on a tinted tile as on the plain one. */
  --card: color-mix(in oklch, var(--text) 8%, transparent);
  --card-ring: color-mix(in oklch, var(--text) 8%, var(--tile));
  color: var(--text);
}

.head {
  display: flex;
  flex: none;
  flex-direction: column;
  justify-content: space-between;
  height: var(--head-height);
  min-width: 0;
}

.when {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  height: 60px;
}

.number {
  display: grid;
  flex: none;
  place-items: center;
  min-width: 60px;
  height: 60px;
  box-sizing: border-box;
  padding: 0 6px;
  border-radius: 999px;
  font-family: var(--font-day-number, var(--font-display));
  font-size: 48px;
  line-height: 1;
}

.number.today {
  background: var(--today-num-bg);
  color: var(--today-num-fg);
}

.names {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  line-height: 1;
}

.weekday {
  font-size: 24px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.month {
  color: var(--muted);
  font-size: 20px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.tile-art {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
  pointer-events: none;
}

.tile-art img {
  display: block;
  width: auto;
  max-width: 56px;
  height: 44px;
  object-fit: contain;
}

/* A decorated day with room to spare: the art fills the body of the tile under its cards, and gives way to them. */
.art-fill {
  flex: 1;
  overflow: hidden;
  --tile-art-inset: 4px 0 0;
}

.view[data-style='classic'] .art-fill {
  --tile-art-inset: 0 12px 8px;
}

/* At the right of the head, quiet. */
.weather {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  color: var(--muted);
  font-size: 24px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}

.weather svg {
  flex: none;
}

.count {
  overflow: hidden;
  color: var(--muted);
  font-size: 22px;
  font-weight: 600;
  line-height: 28px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cards {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--card-gap);
  min-height: 0;
  overflow: hidden;
}

.card {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  box-sizing: border-box;
  min-width: 0;
  height: var(--card-height);
  padding: 0 14px 0 18px;
  border-radius: var(--card-radius);
  background: var(--card);
  color: var(--text);
}

/* The line a bar has in a tile it crosses, or an empty one above it. */
.space {
  flex: none;
  height: var(--card-height);
}

/* An event of a day or more, over the tiles it crosses: the cards' colour, but solid, as it covers the gaps between them. */
.card.across {
  --card: color-mix(in oklch, var(--text) 8%, var(--tile));
  --card-ring: var(--card);
  position: relative;
  align-self: start;
}

.card.filled {
  color: var(--bar-text);
}

/* The muted time and location, on a fill. */
.card.filled .time,
.card.filled .place {
  color: inherit;
  opacity: 0.75;
}

/* A title that may wrap (useWrapFit sets data-wrap): the card grows from its fixed height, with the same 32px title line, so a one-line title looks as before. */
.card[data-wrap='on'],
.card[data-location='on'] {
  height: auto;
  min-height: var(--card-height);
  padding-block: 6px;
}

/* With a location line the card is taller than the badges, which stay level with the name and time as in a card without one: (74 - 32) / 2 - 6. */
.card[data-location='on'] {
  align-items: flex-start;
}

.card[data-location='on'] .badges {
  margin-top: 15px;
}

.card.past {
  opacity: 0.45;
}

.lines {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.name {
  overflow: hidden;
  font-size: 28px;
  font-weight: 700;
  line-height: 32px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-wrap='on'] .name {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow-wrap: anywhere;
  white-space: normal;
}

.time {
  overflow: hidden;
  color: var(--muted);
  font-size: 22px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  line-height: 26px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The location, under the time, smaller and just as quiet; hidden unless useWrapFit found room for it. */
.place {
  display: none;
  overflow: hidden;
  color: var(--muted);
  font-size: 20px;
  font-weight: 600;
  line-height: 24px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-location='on'] .place {
  display: block;
}

.badges {
  display: flex;
  flex: none;
}

.badge {
  display: grid;
  flex: none;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  color: var(--color-neutral-900);
  font-size: 17px;
  font-weight: 700;
}

.badge + .badge {
  margin-left: -10px;
}

/* Overlapping circles are ringed in the card they sit on. */
.badges:has(.badge + .badge) .badge {
  box-shadow: 0 0 0 3px var(--card-ring);
}

.more {
  flex: none;
  padding-left: 18px;
  color: var(--accent-ink);
  font-size: 24px;
  font-weight: 700;
  line-height: var(--more-height);
}

.veil {
  position: absolute;
  inset: 0;
  border-radius: 36px;
  background: var(--veil);
  pointer-events: none;
}

/* ---- A full month's compact tiles ---- */
.tile.outside .number:not(.today) {
  color: var(--faint);
}

.compact .tile,
.compact .veil {
  border-radius: 24px;
}

.compact .when {
  gap: 8px;
  height: var(--head-height);
}

.compact .number {
  min-width: 48px;
  height: 48px;
  font-size: 34px;
}

.compact .names {
  flex-direction: row;
  gap: 8px;
}

.compact .weekday,
.compact .month {
  font-size: 18px;
}

.compact .tile-art img {
  height: 36px;
}

.compact .weather {
  gap: 4px;
  font-size: 20px;
}

.compact .card {
  gap: 6px;
  padding: 0 6px 0 12px;
}

.compact .lines {
  flex-direction: row-reverse;
  align-items: baseline;
  justify-content: flex-end;
  gap: 8px;
}

.compact .name {
  min-width: 0;
  font-size: 21px;
  line-height: 26px;
}

.compact .time {
  flex: none;
  font-size: 19px;
}

.compact .card[data-wrap='on'] {
  padding-block: 4px;
}

.compact .badge {
  width: 24px;
  height: 24px;
  font-size: 13px;
}

.compact .more {
  padding-left: 12px;
  font-size: 19px;
}

/* Narrow and tall: the time under the title. */
.stacked .lines {
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  gap: 0;
}

.stacked .time {
  line-height: 22px;
}

/* ---- Classic (architecture §4.6a, mocks 6a to 6f and 6p) ----
   Ruled cells and dot lines in place of tiles and cards. Sizes the capacity depends on are the variables set from app/utils/dayGrid.ts; the rest are the --classic-* tokens. */
.view[data-style='classic'] .tile {
  gap: 5px;
  padding: 4px 0 6px;
  border-radius: 0;
}

.view[data-style='classic'] .tile.rule-top {
  border-top: var(--classic-rule-major) solid var(--line);
}

.view[data-style='classic'] .tile.rule-left {
  border-left: var(--classic-rule-major) solid var(--line);
}

/* Today's tint, or a decorated day's: one rounded shape inset from the rules, behind the whole cell. */
.tint {
  position: absolute;
  inset: var(--classic-today-inset);
  border-radius: var(--classic-today-radius);
  pointer-events: none;
}

.view[data-style='classic'] .head,
.view[data-style='classic'] .cards {
  position: relative;
}

.view[data-style='classic'] .head {
  gap: 5px;
  height: auto;
  justify-content: flex-start;
}

.view[data-style='classic'] .when {
  height: 50px;
  padding-left: 8px;
  gap: 12px;
}

.view[data-style='classic'] .number {
  min-width: var(--classic-date-circle);
  height: var(--classic-date-circle);
  padding: 0;
  font-family: var(--font-day-number, var(--font-body));
  font-size: var(--classic-date-size);
  font-weight: 700;
}

.view[data-style='classic'] .names {
  gap: 2px;
}

.view[data-style='classic'] .weekday,
.view[data-style='classic'] .month {
  font-size: var(--classic-heading-size);
  font-weight: var(--classic-heading-weight);
  letter-spacing: var(--classic-heading-spacing);
}

.view[data-style='classic'] .weekday {
  color: var(--muted);
}

.view[data-style='classic'] .month {
  color: var(--faint);
  font-size: var(--classic-text);
}

/* The special day's drawing, in the cell's top right corner. */
.view[data-style='classic'] .tile-art {
  position: absolute;
  top: 8px;
  right: 12px;
}

.view[data-style='classic'] .tile-art img {
  height: 48px;
  max-width: 58px;
}

.view[data-style='classic'] .weather {
  margin-left: 0;
  font-size: var(--classic-text);
}

.view[data-style='classic'] .count {
  padding-left: 16px;
  font-size: var(--classic-text);
  line-height: 26px;
}

/* A line: dot, time and title, with no card behind it. */
.view[data-style='classic'] .card {
  gap: 8px;
  padding: 0 14px 0 16px;
  border-radius: 0;
  background: transparent;
  font-size: var(--classic-text);
}

/* A timed line as a flat strip (fill_events), and an all-day bar (margins, ends and fill are set on the line itself). */
.view[data-style='classic'] .card.filled,
.view[data-style='classic'] .card.bar {
  padding: 0 14px;
  color: var(--bar-text);
}

.view[data-style='classic'] .card.filled {
  margin: 0 8px;
  border-radius: var(--classic-strip-radius);
}

.view[data-style='classic'] .card.filled .time,
.view[data-style='classic'] .card.filled .place {
  opacity: 1;
}

.view[data-style='classic'] .card.bar .time {
  color: inherit;
}

/* A wrapped title or a location makes the line grow from its 34px, the dot staying level with the first line: (34 - 12) / 2 - 5. */
.view[data-style='classic'] .card[data-wrap='on'],
.view[data-style='classic'] .card[data-location='on'] {
  height: auto;
  min-height: var(--card-height);
  padding-block: 5px;
}

.view[data-style='classic'] .card[data-wrap='on'],
.view[data-style='classic'] .card[data-location='on'] {
  align-items: flex-start;
}

.view[data-style='classic'] .card[data-wrap='on'] .dots,
.view[data-style='classic'] .card[data-location='on'] .dots {
  margin-top: 6px;
}

.dots {
  display: flex;
  flex: none;
}

.dot {
  flex: none;
  width: var(--classic-dot);
  height: var(--classic-dot);
  border-radius: 50%;
}

.dot + .dot {
  margin-left: calc(-1 * var(--classic-dot-overlap));
}

/* Time then title on one line, the location under the title. */
.view[data-style='classic'] .lines {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: baseline;
  gap: 0;
}

.view[data-style='classic'] .name {
  grid-column: 2;
  grid-row: 1;
  font-size: var(--classic-text);
  font-weight: 600;
  line-height: 24px;
}

.view[data-style='classic'] .card.bar .name {
  grid-column: 1 / -1;
  font-weight: 700;
}

.view[data-style='classic'] .time {
  grid-column: 1;
  grid-row: 1;
  margin-right: 8px;
  font-size: var(--classic-text);
  font-weight: 700;
  line-height: 24px;
}

.view[data-style='classic'] .place {
  grid-column: 2;
  grid-row: 2;
  font-size: 18px;
  line-height: 22px;
}

.view[data-style='classic'] .more {
  padding: 0 16px;
  font-size: var(--classic-text);
  line-height: var(--more-height);
}

/* The veils are the shape of today's tint. */
.view[data-style='classic'] .veil {
  margin: 6px 4px;
  border-radius: var(--classic-today-radius);
}
</style>
