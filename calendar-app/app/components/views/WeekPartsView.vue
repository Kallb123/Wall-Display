<script setup lang="ts">
import SpecialPerson from './SpecialPerson.vue'
import { decorationAccent, greetingSize, tileArt } from '~/utils/specialDays'
import { eventLabel } from '~/utils/eventLabel'
import { eventFill, isFilled } from '~/utils/eventFill'
import { personFill, tileTint } from '~/utils/themes'
import { formatHighLow, weatherIcon } from '~/utils/weather'
import { showsLocations, showsWeatherOnDates, styleOf } from '../../utils/views'
import type { ViewProps } from '../../utils/views'
import { useCalendarMotion } from '~/composables/useCalendarMotion'
import { useWrapFit } from '~/composables/useWrapFit'
import { DEFAULT_PANE_OPTIONS } from '../../../shared/layouts'
import type { ItemPeople } from '../../../shared/month-layout'
import { todayIn } from '../../../shared/dates'
import { eventLocation } from '../../../shared/location'
import { specialDayArtUrl } from '../../../shared/special-days'
import { eventSpan } from '../../../shared/event-days'
import { forecastOn, windOf } from '../../../shared/weather'
import { MAX_BADGE_INITIALS } from '../../../shared/week-layout'
import { LANDSCAPE_CELL_ITEMS, PORTRAIT_CELL_ITEMS, weekPartsLayout } from '../../../shared/week-parts-layout'
import type { HeadItem, WeekPartsRow } from '../../../shared/week-parts-layout'
import { classicHeadBarEnds, classicHeadBarShape, classicPartsCapacity } from '~/utils/weekPartsClassic'

// The week by part of day (architecture §4.5a; mock 4q, the week as a list, is
// the closest design): the week view with its axes flipped. The title, then a
// line naming the three parts of the day with their hours, then seven rounded
// rows, one for each day. A row has a head on the left (the date and weekday,
// the day's forecast, and the all-day, multi-day and overnight events as small
// bars, with a "+N" when there are more than two) and three cells, morning,
// afternoon and evening. A timed event is a line in the cell of the part it
// starts in: badge, start time and title, in start order, and the last line is
// "+N more" when the cell is full.
//
// Today's row has today's background, and the cell of the part we are in has the
// sage outline, in place of the week view's "now" line. Past days are under one
// veil and a past event is dimmed, as in the week view.
//
// The layout (which cell an event is in, what the head holds, which part is
// now) is worked out by `weekPartsLayout`; this only draws it. There is one
// structure for both stages. The rows share the height, so they are about
// 190 px tall on the 2560×1440 stage and about 340 px on the 1440×2560 one, and
// a cell holds four lines on the first and eight on the second
// (`LANDSCAPE_CELL_ITEMS`, `PORTRAIT_CELL_ITEMS`). The type is the same size on
// both. The portrait stage stacks the head's parts (date, weather, bars) in one
// column, where the landscape stage puts the bars beside the date.
//
// Special days (architecture §6) are drawn as in the week view: a decorated
// day's row is tinted with its first day's palette accent and carries every
// day's art beside its date, and a takeover's greeting goes at the right of the
// title (under it in portrait). A takeover's art is a layer behind this view, so
// the view has no background of its own and the art shows in the gaps between
// the rows.
//
// The weather (PR 2.7) is the day's icon and high / low in its head. Any part
// that is not known is left out.
//
// A custom layout can set some options (`paneOptions`, architecture §4.8).
// `start_today` puts today in the first row and the six days after it below, in
// place of the week from its first day; a week pinned on the remote is still that
// whole week, and a preview starts at its date.
// `show_title: false` drops the title; the header then holds the takeover's
// greeting alone, and is not drawn when there is none, so it takes no room. The
// parts line stays. `fill_events` gives each cell line the fill the head's items
// already have, inside the line's own 32 px box (no vertical padding, the badge
// is 24 px), so a filled line is no taller than a plain one and the cell still
// holds the lines it was counted for; with several people the fill is split
// between them (`eventFill`), and `show_initials: false` leaves the line's
// badges out, the title taking the room. The head's items are coloured and
// badged whatever the options say, and are left as they are. `wrap_titles` lets a title run on to up to
// three lines, but only where the cell has room: each cell is a fixed-size,
// overflow-hidden box and each line an item for `useWrapFit`, which measures and
// switches wrapping on from the top down while everything still fits. The head's
// items are not a bounded box (they sit in a flex column that nothing clips), so
// they stay one line.
//
// An event's location (`eventLocation`, the first part of an address) is a second,
// quieter line under a cell line's title, and only where there is room: it is
// left out of the markup when locations are off (`showsLocations`, the display's
// preference or the pane's `show_locations`) or the event has none worth showing,
// and otherwise hidden unless `useWrapFit` set `data-location="on"` on the line,
// which it does when the cell still holds everything after every title has its
// room. It works with title wrapping on or off, and it is the first thing to go:
// it never costs a line, a title's wrap, or a "+N more". The badge and time stay
// level with the title's first line. The head's items have none.
// The Classic style (architecture §4.6a, mocks 5m to 5r and 6n) is this component
// and layout with different drawing, chosen by `data-style` on the root. Seven
// rows opened by a 2px rule, with 1px rules between the head and the parts; the
// head is stacked in both orientations (the date row with the forecast and "+N",
// then up to two all-day bars shaped as the week's); a cell line is a dot, the
// time and the title, a flat strip with `fill_events`; today's row is one tint and
// the part we are in has a thin accent outline and its heading in `accentInk`; a
// decorated day has a lighter tint and its art at the right of the evening cell.
// The structure that differs is a `v-if` on the style (the head, the art, the
// dots); the rest is CSS. How many lines a cell holds and how many bars the head
// holds follow the row's height (`classicPartsCapacity`), so a short pane has
// two lines and one bar as mock 6n shows; Soft's counts are unchanged.
// An optional boolean prop left out is false in Vue; `showLocations` left out means on (`showsLocations`), so it defaults to undefined.
const props = withDefaults(defineProps<ViewProps>(), { showLocations: undefined })

const options = computed(() => props.paneOptions ?? DEFAULT_PANE_OPTIONS)
/** Whether the cell lines show their people's initials: always, unless they are coloured and the pane asks for none. */
const showInitials = computed(() => !options.value.fill_events || options.value.show_initials)
const showHeader = computed(() => options.value.show_title || !!props.specialDays.takeover?.greeting)

const root = ref<HTMLElement | null>(null)
useWrapFit(root, () => options.value.wrap_titles)
useCalendarMotion(root, props)

/** Whether locations are drawn at all: the pane's option, or else the display's preference. */
const locationsOn = computed(() => showsLocations(props))

const portrait = computed(() => props.stage.orientation === 'portrait')

/** Drawn in the Classic style. */
const classic = computed(() => styleOf(props, 'week_parts') === 'classic')

/** What the box has room for in Classic: Soft's counts are fixed by the orientation. */
const capacity = computed(() => classic.value
  ? classicPartsCapacity({ height: props.stage.height, portrait: portrait.value, showTitle: options.value.show_title, greeting: !!props.specialDays.takeover?.greeting })
  : null)

const layout = computed(() => weekPartsLayout({
  weekOf: props.weekOf,
  startAtDate: options.value.start_today,
  now: props.now,
  timeZone: props.timezone,
  weekStart: props.weekStart,
  dayParts: props.dayParts,
  events: props.events,
  cellItems: capacity.value?.cellItems ?? (portrait.value ? PORTRAIT_CELL_ITEMS : LANDSCAPE_CELL_ITEMS),
  headItems: capacity.value?.headItems,
}))

/** How many days of the shown week are before today: the rows the veil covers. */
const pastDays = computed(() => layout.value.rows.filter(row => row.past).length)

/** `26 October – 1 November` and `2026`, so the year can be muted as in the week's title. A title that spans two years keeps the first one in the text. */
const title = computed(() => {
  const match = /^(.*) (\d{4})$/.exec(layout.value.title)
  return match ? { range: match[1]!, year: match[2]! } : { range: layout.value.title, year: '' }
})

/** Whether the forecasts are drawn at all: the pane's option, or else the display's preference for this view. Off, the head is as it is with no weather. */
const showsWeather = computed(() => showsWeatherOnDates(props, 'week_parts'))
/** Today, `YYYY-MM-DD`: a day before it shows no forecast. */
const today = computed(() => todayIn(props.now, props.timezone))

/** Each day's forecast: an icon and `14° / 8°`, either of which can be missing; null when the forecast has neither (or there is none). */
const forecasts = computed(() => layout.value.rows.map((row) => {
  if (!showsWeather.value) return null
  const forecast = forecastOn(props.weather, row.date, today.value)
  if (!forecast) return null
  // Classic has room for the high only, beside the date.
  const text = formatHighLow(classic.value ? { high: forecast.high, low: null } : forecast)
  const icon = weatherIcon(forecast.condition)
  const wind = windOf(props.weather, forecast.wind_speed)
  return icon || text || wind ? { icon, text, wind } : null
}))

/** What a decorated date has: the first day's id and accent (they set the tint) and every day's art, side by side. */
const decorated = computed(() => new Map(props.specialDays.tiles.flatMap(({ date, days }) => {
  const first = days[0]
  return first ? [[date, { id: first.id, accent: decorationAccent(first), art: tileArt(days) }] as const] : []
})))

/** A Classic row's tint, the shape behind the whole of the day: today's own, or a decorated day's lighter one, or none. */
function classicTint(row: WeekPartsRow): string {
  if (row.today) return 'var(--today-cell)'
  const special = decorated.value.get(row.date)
  return special ? tileTint(special.accent, 'var(--bg)', 'var(--classic-tint-full)') : 'transparent'
}

/** The shape of a head bar in Classic: round where the event starts or ends that day, 8px where it carries on. */
function headBarStyle(item: HeadItem, row: WeekPartsRow) {
  const span = eventSpan(item.event, props.timezone)
  return { ...classicHeadBarShape(span ? classicHeadBarEnds(span, row.date) : { roundStart: true, roundEnd: true }), background: fillOf(item.colour) }
}

/** A row's background: today's own or the ordinary one, with a special day's tint mixed into it. */
function rowBackground(row: WeekPartsRow): string {
  const base = row.today ? 'var(--today-cell)' : 'var(--tile)'
  const special = decorated.value.get(row.date)
  return special ? tileTint(special.accent, base) : base
}

/** The badges an item gets: its first people, as many as the layout kept initials for. Keyed by person, as two can share an initial. */
function badgesOf(item: ItemPeople): { id: string, initial: string, colour: string }[] {
  return item.initials.slice(0, MAX_BADGE_INITIALS).map((initial, index) => ({ id: item.people[index]!.id, initial, colour: item.people[index]!.colour }))
}

/** A filled line's background and ring: split between the people when there are several (`eventFill`), the surface colour with nobody on it. */
function lineStyle(item: ItemPeople & { event: CalendarEvent }) {
  const { background, ring } = eventFill(item.people, item.event.style_colour)
  return { background, '--ring': ring }
}

/** An event's fill. With nobody on it (no person matched) it is the surface colour and has no badge. */
const fillOf = (colour: string | null): string => colour ? personFill(colour) : 'var(--surface)'
</script>

<template>
  <section ref="root" class="view" :class="{ portrait }" data-testid="week-parts-view" :data-style="styleOf(props, 'week_parts')">
    <header v-if="showHeader" class="header">
      <h1 v-if="options.show_title" class="title" data-motion="text" data-testid="week-title">
        <!-- The space is for the text ("26 October – 1 November 2026"); between flex items it takes no room. -->
        <span class="range">{{ title.range }}</span>{{ ' ' }}<span v-if="title.year" class="year">{{ title.year }}</span>
      </h1>
      <div
        v-if="specialDays.takeover?.greeting"
        class="greeting"
        data-testid="greeting"
        :style="classic ? undefined : { fontSize: `${greetingSize(specialDays.takeover.greeting)}px` }"
      >
        {{ specialDays.takeover.greeting }}
        <SpecialPerson v-if="specialDays.takeover.person" :person="specialDays.takeover.person" :variant="classic ? 'dot' : 'badge'" :size="classic ? '0.28em' : '0.7em'" inline />
      </div>
    </header>

    <!-- The three parts and their hours, over the cells' columns. -->
    <div class="parts">
      <div
        v-for="part in layout.parts"
        :key="part.name"
        class="part"
        :class="{ now: classic && layout.now?.part === part.name }"
        data-testid="part-heading"
        :data-part="part.name"
      >
        <span class="part-name">{{ part.label }}</span>
        <span class="part-hours">{{ part.hours }}</span>
      </div>
    </div>

    <div class="rows" data-motion-dates="y">
      <div
        v-for="row in layout.rows"
        :key="row.date"
        class="day-row"
        :class="{ decorated: classic && decorated.has(row.date) }"
        :style="classic ? { gridRow: row.row + 1, '--tint': classicTint(row) } : { gridRow: row.row + 1, background: rowBackground(row) }"
        data-testid="day-row"
        :data-date="row.date"
        :data-today="row.today"
        :data-special="decorated.get(row.date)?.id"
      >
        <div class="head">
          <template v-if="classic">
            <div class="head-top">
              <span
                class="number"
                :class="{ today: row.today }"
                :data-testid="row.today ? 'today-number' : undefined"
              >{{ row.day }}</span>
              <span class="weekday">{{ row.weekday }}</span>
              <BinMarks :date="row.date" :size="30" />
              <div v-if="forecasts[row.row]" class="day-weather" data-testid="day-weather">
                <AppIcon v-if="forecasts[row.row]!.icon" :icon="forecasts[row.row]!.icon!" :size="26" />
                <span v-if="forecasts[row.row]!.text">{{ forecasts[row.row]!.text }}</span>
                <WindMark v-if="forecasts[row.row]!.wind" :wind="forecasts[row.row]!.wind!" short />
              </div>
              <span v-if="row.head.more" class="head-more" data-motion="event" data-testid="head-more">+{{ row.head.more }}</span>
            </div>
            <div
              v-for="item in row.head.items"
              :key="item.event.id"
              class="head-item"
              :class="{ past: item.past }"
              :style="headBarStyle(item, row)"
              data-motion="event"
              data-testid="event"
              data-kind="head"
            >
              <span v-if="item.initials.length" class="dots">
                <span
                  v-for="badge in badgesOf(item)"
                  :key="badge.id"
                  class="dot"
                  :style="{ background: badge.colour }"
                />
              </span>
              <span v-if="item.time" class="time">{{ item.time }}</span>
              <span class="name">{{ eventLabel(item.event) }}</span>
            </div>
          </template>
          <div v-else class="when">
            <div class="date">
              <span
                class="number"
                :class="{ today: row.today }"
                :data-testid="row.today ? 'today-number' : undefined"
              >{{ row.day }}</span>
              <span class="weekday">{{ row.weekday }}</span>
              <BinMarks :date="row.date" :size="30" />
              <div v-if="!classic && decorated.get(row.date)?.art.length" class="tile-art">
                <img
                  v-for="(name, index) in decorated.get(row.date)!.art"
                  :key="`${name}-${index}`"
                  :src="specialDayArtUrl(name)"
                  alt=""
                  draggable="false"
                  data-testid="tile-art"
                >
              </div>
            </div>
            <div v-if="forecasts[row.row]" class="day-weather" data-testid="day-weather">
              <AppIcon v-if="forecasts[row.row]!.icon" :icon="forecasts[row.row]!.icon!" :size="26" />
              <span v-if="forecasts[row.row]!.text">{{ forecasts[row.row]!.text }}</span>
              <WindMark v-if="forecasts[row.row]!.wind" :wind="forecasts[row.row]!.wind!" short />
            </div>
          </div>
          <div v-if="!classic && row.head.items.length" class="head-items">
            <div
              v-for="item in row.head.items"
              :key="item.event.id"
              class="head-item"
              :class="{ past: item.past }"
              :style="{ background: fillOf(item.colour), '--ring': fillOf(item.colour) }"
              data-motion="event"
              data-testid="event"
              data-kind="head"
            >
              <span v-if="item.initials.length" class="badges">
                <span
                  v-for="badge in badgesOf(item)"
                  :key="badge.id"
                  class="badge"
                  :style="{ background: badge.colour }"
                >{{ badge.initial }}</span>
              </span>
              <span v-if="item.time" class="time">{{ item.time }}</span>
              <span class="name">{{ eventLabel(item.event) }}</span>
            </div>
            <span v-if="row.head.more" class="head-more" data-motion="event" data-testid="head-more">+{{ row.head.more }}</span>
          </div>
        </div>

        <div
          v-for="cell in row.cells"
          :key="cell.part"
          class="cell"
          :class="{ now: cell.now }"
          data-wrap-box
          data-testid="part-cell"
          :data-part="cell.part"
          :data-now="cell.now"
        >
          <!-- Drawn over the lines, so the outline can be seen even where a title runs under it. -->
          <span v-if="cell.now" class="now-ring" data-testid="now-part" />
          <div
            v-for="item in cell.items"
            :key="item.event.id"
            class="line"
            :class="{ past: item.past, ongoing: item.ongoing, filled: isFilled(item.event, options.fill_events), bare: options.fill_events && !showInitials }"
            :style="isFilled(item.event, options.fill_events) ? lineStyle(item) : { '--ring': 'transparent' }"
            data-wrap-item
            data-motion="event"
            data-testid="event"
            data-kind="line"
          >
            <span v-if="item.initials.length && showInitials" :class="classic ? 'dots' : 'badges'">
              <span
                v-for="badge in badgesOf(item)"
                :key="badge.id"
                :class="classic ? 'dot' : 'badge'"
                :style="{ background: badge.colour }"
              >{{ classic ? '' : badge.initial }}</span>
            </span>
            <span class="time">{{ item.time }}</span>
            <span class="words">
              <span class="name">{{ eventLabel(item.event) }}</span>
              <span
                v-if="locationsOn && eventLocation(item.event.location)"
                class="location"
                data-location-line
                data-testid="event-location"
              >{{ eventLocation(item.event.location) }}</span>
            </span>
          </div>
          <div v-if="cell.more" class="line-more" data-motion="event" data-testid="more">
            +{{ cell.more }} more
          </div>
        </div>

        <!-- Classic: a decorated day's art is at the right of the evening cell, not beside the date. -->
        <div v-if="classic && decorated.get(row.date)?.art.length" class="classic-art">
          <img
            v-for="(name, index) in decorated.get(row.date)!.art"
            :key="`${name}-${index}`"
            :src="specialDayArtUrl(name)"
            alt=""
            draggable="false"
            data-testid="tile-art"
          >
        </div>
      </div>

      <!-- Last, so it is over the rows and what is on them. One veil across the past days, which always come first. -->
      <div
        v-if="pastDays > 0"
        class="veil"
        :style="{ gridRow: `1 / span ${pastDays}` }"
        data-testid="veil"
      />
    </div>
  </section>
</template>

<style scoped>
/* Sizes are px on the 2560×1440 stage, in the language of the week view. */
.view {
  --head-width: 560px;
  --row-gap: 12px;

  position: absolute;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 40px 48px 44px;
  overflow: hidden;
}

.header {
  display: flex;
  flex: none;
  align-items: baseline;
  justify-content: space-between;
  gap: 48px;
  padding-left: 12px;
}

.title {
  display: flex;
  align-items: baseline;
  gap: 20px;
  margin: 0;
  font-family: var(--font-display);
  font-weight: 400;
  line-height: 1;
  white-space: nowrap;
}

.range {
  font-size: 80px;
  letter-spacing: -0.02em;
}

.year {
  color: var(--muted);
  font-size: 40px;
}

/* At the right of the title, where the week view has its own. The size is set from the length of the greeting. */
.greeting {
  min-width: 0;
  font-family: var(--font-display);
  line-height: 1.05;
  text-align: right;
  text-wrap: balance;
}

/* The same columns as a row's: the head's width (empty here), then the three cells. */
.parts {
  display: grid;
  flex: none;
  grid-template-columns: var(--head-width) repeat(3, minmax(0, 1fr));
}

.part {
  display: flex;
  align-items: baseline;
  gap: 14px;
  padding: 0 0 0 28px;
  white-space: nowrap;
}

.part:first-child {
  grid-column: 2;
}

.part-name {
  font-size: 30px;
  font-weight: 700;
}

.part-hours {
  color: var(--muted);
  font-size: 22px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  letter-spacing: 0.04em;
}

/* Seven equal rows that fill what is left. The veil shares the grid. */
.rows {
  position: relative;
  display: grid;
  flex: 1;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: repeat(7, minmax(0, 1fr));
  row-gap: var(--row-gap);
  min-height: 0;
}

.day-row {
  position: relative;
  display: grid;
  grid-column: 1;
  grid-template-columns: var(--head-width) repeat(3, minmax(0, 1fr));
  min-height: 0;
  border-radius: 32px;
}

.veil {
  grid-column: 1;
  border-radius: 32px;
  background: var(--veil);
  pointer-events: none;
}

.head {
  position: relative;
  display: flex;
  gap: 18px;
  min-width: 0;
  min-height: 0;
  padding: 16px 0 14px 22px;
}

.when {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 12px;
}

.date {
  display: flex;
  align-items: center;
  gap: 14px;
}

.number {
  display: grid;
  place-items: center;
  min-width: 44px;
  height: 44px;
  border-radius: 999px;
  font-family: var(--font-day-number, inherit);
  font-size: 30px;
  font-weight: 700;
}

.number.today {
  background: var(--today-num-bg);
  color: var(--today-num-fg);
}

.weekday {
  color: var(--muted);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 0.1em;
  line-height: 1;
  text-transform: uppercase;
}

/* Under the date, quiet. */
.day-weather {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 4px;
  color: var(--muted);
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}

.day-weather svg {
  flex: none;
}

/* After the weekday, for a special day's art. */
.tile-art {
  display: flex;
  align-items: center;
  gap: 6px;
  pointer-events: none;
}

.tile-art img {
  display: block;
  width: auto;
  max-width: 64px;
  height: 44px;
  object-fit: contain;
}

/* The all-day, multi-day and overnight events, one small bar each, beside the date. */
.head-items {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  /* Under the art, which is in the corner. */
  padding-top: 2px;
}

.head-item {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 3px 14px 3px 4px;
  border-radius: 999px;
  color: var(--bar-text);
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
  white-space: nowrap;
}

.head-item.past,
.line.past {
  opacity: 0.45;
}

.head-more {
  align-self: flex-start;
  padding: 0 14px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  font-size: 20px;
  font-weight: 700;
  line-height: 1.4;
}

.badges {
  display: flex;
  flex: none;
}

.badge {
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  color: var(--color-neutral-900);
  font-size: 14px;
  font-weight: 700;
}

.badge + .badge {
  margin-left: -8px;
}

/* Overlapping circles for an event shared by several people, ringed in whatever they sit on. */
.badges:has(.badge + .badge) .badge {
  box-shadow: 0 0 0 2px var(--ring);
}

.name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.time {
  flex: none;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}

/* A part of the day: its lines from the top, each one line of its own. */
.cell {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  box-sizing: border-box;
  min-width: 0;
  min-height: 0;
  padding: 16px 22px 12px 28px;
  overflow: hidden;
}

.line {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: 26px;
  font-weight: 600;
  line-height: 32px;
  white-space: nowrap;
}

.line .time {
  font-size: 24px;
}

/* The whole line in the person's colour, as the head's items are. No vertical padding: the line is 32 px and the badge 24, so the badge sits 4 px in from the pill's edge and the line is no taller than an unfilled one. */
.line.filled {
  padding: 0 14px 0 4px;
  border-radius: 999px;
  color: var(--bar-text);
}

.line.filled.bare {
  padding-left: 14px;
}

.line.filled .time {
  color: inherit;
  opacity: 0.75;
}

/* The title and, under it, the location. Where there is no location this is the title alone, as it was. */
.words {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  min-width: 0;
}

.words .name {
  flex: none;
}

/* A second, quieter line, only where the fit found room for it (data-location is set by useWrapFit). */
.location {
  display: none;
  min-width: 0;
  overflow: hidden;
  font-size: 20px;
  font-weight: 600;
  line-height: 26px;
  opacity: 0.7;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-location='on'] .location {
  display: block;
}

.line.filled .location {
  color: inherit;
}

/* Wrapping where the fit allowed it (data-wrap is set by useWrapFit): up to three lines, the badge and time staying on the first. */
.line[data-wrap='on'],
.line[data-location='on'] {
  align-items: flex-start;
}

.line[data-wrap='on'] .badges,
.line[data-location='on'] .badges {
  align-self: flex-start;
  margin-top: 4px;
}

/* A filled line of several lines is a rounded box, not a stadium. */
.line.filled[data-wrap='on'],
.line.filled[data-location='on'] {
  border-radius: 16px;
}

[data-wrap='on'] .name {
  display: -webkit-box;
  overflow: hidden;
  overflow-wrap: anywhere;
  white-space: normal;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
}

.line.ongoing .name {
  font-weight: 700;
}

.line-more {
  flex: none;
  color: var(--accent-ink);
  font-size: 22px;
  font-weight: 700;
  line-height: 32px;
}

/* Now: the sage ring round the part we are in, inset from the row's edge. */
.now-ring {
  position: absolute;
  inset: 6px;
  border: 4px solid var(--accent2);
  border-radius: 26px;
  pointer-events: none;
}

/*
 * The portrait stage (1440×2560). The rows are about 340 px tall, so the head
 * stacks its parts and a cell has room for eight lines. Type is as in landscape.
 */
.portrait {
  --head-width: 300px;
  --row-gap: 10px;

  gap: 14px;
  padding: 44px 40px 48px;
}

.portrait .header {
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}

.portrait .title {
  gap: 18px;
}

.portrait .range {
  font-size: 76px;
}

.portrait .year {
  font-size: 40px;
}

/* On a line of its own, as long as the stage is wide. */
.portrait .greeting {
  text-align: left;
}

.portrait .part {
  gap: 10px;
  padding-left: 16px;
}

.portrait .part-name {
  font-size: 28px;
}

.portrait .part-hours {
  font-size: 20px;
}

.portrait .day-row,
.portrait .veil {
  border-radius: 28px;
}

.portrait .head {
  flex-direction: column;
  gap: 14px;
  padding: 16px 12px 14px 18px;
}

.portrait .tile-art img {
  max-width: 64px;
  height: 40px;
}

.portrait .head-items {
  flex: none;
}

.portrait .cell {
  padding: 16px 10px 12px 16px;
}

.portrait .line {
  gap: 7px;
}

.portrait .now-ring {
  inset: 5px;
  border-radius: 22px;
}

/*
 * Classic (architecture §4.6a, mocks 5m to 5r and 6n). Rows are opened by a 2px
 * rule and have no background of their own: the tint is the shape behind the
 * whole row. The sizes (--classic-*) are in tokens.css.
 */
.view[data-style='classic'] {
  --head-width: 380px;
  --row-gap: 0px;

  gap: 12px;
  padding: 48px 64px;
}

.view[data-style='classic'].portrait {
  --head-width: 300px;

  padding: 48px 40px;
}

.view[data-style='classic'] .header {
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding-left: 8px;
}

.view[data-style='classic'] .range {
  font-size: 84px;
}

.view[data-style='classic'] .year {
  font-size: 48px;
}

.view[data-style='classic'].portrait .range {
  font-size: 76px;
}

.view[data-style='classic'].portrait .year {
  font-size: 40px;
}

.view[data-style='classic'] .greeting {
  color: var(--accent);
  font-size: 56px;
  line-height: 1.1;
  text-align: left;
}

.view[data-style='classic'] .parts {
  padding: 4px 0 10px;
}

.view[data-style='classic'] .part,
.view[data-style='classic'].portrait .part {
  gap: 14px;
  padding-left: 16px;
  color: var(--muted);
  font-size: var(--classic-heading-size);
  font-weight: var(--classic-heading-weight);
  text-transform: uppercase;
}

.view[data-style='classic'] .part.now {
  color: var(--accent-ink);
}

.view[data-style='classic'] .part-name,
.view[data-style='classic'].portrait .part-name {
  font-size: inherit;
  letter-spacing: var(--classic-heading-spacing);
}

.view[data-style='classic'] .part-hours,
.view[data-style='classic'].portrait .part-hours {
  color: var(--faint);
  font-size: inherit;
  letter-spacing: 0.06em;
}

.view[data-style='classic'] .day-row {
  border-top: var(--classic-rule-major) solid var(--line);
  border-radius: 0;
}

.view[data-style='classic'] .day-row::before {
  position: absolute;
  inset: var(--classic-today-inset);
  border-radius: var(--classic-today-radius);
  background: var(--tint);
  content: '';
}

.view[data-style='classic'] .veil {
  z-index: 3;
  margin: 6px var(--classic-today-inset) 2px;
  border-radius: var(--classic-today-radius);
}

/* The head: the date row, then the all-day bars, in both orientations. */
.view[data-style='classic'] .head {
  flex-direction: column;
  gap: 6px;
  padding: 8px 0 0;
}

.view[data-style='classic'] .head-top {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 16px 0 12px;
}

.view[data-style='classic'] .number {
  min-width: var(--classic-date-circle);
  height: var(--classic-date-circle);
  font-size: var(--classic-date-size);
}

.view[data-style='classic'] .weekday {
  font-size: var(--classic-heading-size);
  letter-spacing: var(--classic-heading-spacing);
}

.view[data-style='classic'] .day-weather {
  gap: 6px;
  margin-left: 6px;
  padding-left: 0;
  font-size: 20px;
}

.view[data-style='classic'] .head-more {
  align-self: auto;
  margin-left: auto;
  padding: 0;
  background: none;
  color: var(--accent-ink);
  line-height: normal;
}

.view[data-style='classic'] .head-item {
  box-sizing: border-box;
  flex: none;
  gap: 10px;
  height: var(--classic-lane);
  padding: 0 14px;
  overflow: hidden;
  font-size: 20px;
  line-height: normal;
}

/* A dot in the person's colour in place of the initial circle. */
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

.view[data-style='classic'] .head-item .time {
  color: var(--muted);
}

/* Every part sits in its own column of the one grid row, so the art, which shares the evening column, does not push a cell on to a row of its own. */
.view[data-style='classic'] .head {
  grid-row: 1;
  grid-column: 1;
}

.view[data-style='classic'] .cell {
  grid-row: 1;
}

.view[data-style='classic'] .cell[data-part='morning'] {
  grid-column: 2;
}

.view[data-style='classic'] .cell[data-part='afternoon'] {
  grid-column: 3;
}

.view[data-style='classic'] .cell[data-part='evening'] {
  grid-column: 4;
}

/* A part of the day: lines from the top, a 1px rule at its left. A decorated day keeps its lines clear of the art. */
.view[data-style='classic'] .cell,
.view[data-style='classic'].portrait .cell {
  gap: 0;
  margin: 10px 0;
  padding: 2px 0 0;
  border-left: var(--classic-rule-minor) solid var(--line);
}

.view[data-style='classic'] .day-row.decorated .cell {
  padding-right: 110px;
}

.view[data-style='classic'] .line,
.view[data-style='classic'].portrait .line {
  box-sizing: border-box;
  gap: 8px;
  min-height: var(--classic-lane);
  margin: 0 12px;
  padding: 0 14px 0 12px;
  font-size: 20px;
  line-height: 26px;
}

.view[data-style='classic'] .line .time {
  font-size: inherit;
}

.view[data-style='classic'] .line.filled,
.view[data-style='classic'] .line.filled[data-wrap='on'],
.view[data-style='classic'] .line.filled[data-location='on'] {
  border-radius: var(--classic-strip-radius);
}

.view[data-style='classic'] .line.filled.bare {
  padding-left: 14px;
}

.view[data-style='classic'] .line.filled .time {
  color: inherit;
  opacity: 1;
}

/* Wrapped or with a location the line is taller than 34px, and its dot stays level with the first line. */
.view[data-style='classic'] .line[data-wrap='on'],
.view[data-style='classic'] .line[data-location='on'] {
  padding-top: 4px;
  padding-bottom: 4px;
}

.view[data-style='classic'] .line[data-wrap='on'] .dots,
.view[data-style='classic'] .line[data-location='on'] .dots {
  align-self: flex-start;
  margin-top: 7px;
}

.view[data-style='classic'] .location {
  font-size: 18px;
  line-height: 22px;
}

/* Over, and so dimmed, only on today: a past day has its veil. */
.view[data-style='classic'] .head-item.past,
.view[data-style='classic'] .line.past {
  opacity: 1;
}

.view[data-style='classic'] .day-row[data-today='true'] .head-item.past,
.view[data-style='classic'] .day-row[data-today='true'] .line.past {
  opacity: 0.45;
}

.view[data-style='classic'] .line-more {
  box-sizing: border-box;
  height: var(--classic-lane);
  margin-left: 12px;
  padding: 0 12px;
  font-size: 20px;
  line-height: var(--classic-lane);
}

/* The part we are in: a thin accent outline, full height of the cell. */
.view[data-style='classic'] .now-ring,
.view[data-style='classic'].portrait .now-ring {
  inset: 0 4px;
  border: 2px solid var(--accent);
  border-radius: var(--classic-today-radius);
}

.view[data-style='classic'] .classic-art {
  z-index: 2;
  grid-row: 1;
  grid-column: 4;
  align-self: start;
  justify-self: end;
  padding: 12px 22px 0 0;
  pointer-events: none;
}

.view[data-style='classic'] .classic-art img {
  display: block;
  width: auto;
  max-width: 66px;
  height: 55px;
  object-fit: contain;
}
</style>
