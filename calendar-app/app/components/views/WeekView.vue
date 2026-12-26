<script setup lang="ts">
import { decorationAccent, tileArt } from '~/utils/specialDays'
import { PORTRAIT_WEEK_TILE_TINT, tileTint } from '~/utils/themes'
import { formatHighLow, weatherIcon } from '~/utils/weather'
import { showsLocations, showsWeatherOnDates, styleOf } from '../../utils/views'
import type { ViewProps } from '../../utils/views'
import { blockGapFor, gridRowsOf, paneTitle, percentOf, portraitMaxTracks, splitTitle, WEEK_CLASSIC } from '~/utils/weekView'
import type { DayForecast } from '~/utils/weekView'
import { useCalendarMotion } from '~/composables/useCalendarMotion'
import { useWrapFit } from '~/composables/useWrapFit'
import { DEFAULT_PANE_OPTIONS } from '../../../shared/layouts'
import { todayIn } from '../../../shared/dates'
import { forecastOn, windOf } from '../../../shared/weather'
import { weekLayout } from '../../../shared/week-layout'
import type { WeekDay } from '../../../shared/week-layout'
import WeekAllDayStrip from './week/WeekAllDayStrip.vue'
import WeekBand from './week/WeekBand.vue'
import WeekBandLabel from './week/WeekBandLabel.vue'
import WeekDayHead from './week/WeekDayHead.vue'
import WeekDayHours from './week/WeekDayHours.vue'
import WeekGutter from './week/WeekGutter.vue'
import WeekHeader from './week/WeekHeader.vue'

// The week in the Soft style (architecture §4.5; there is no mock, so it borrows
// the Soft month's language): the date range as a title, then seven tall rounded
// day tiles side by side. Down the left is a gutter of hour labels. In each
// tile, from the top: the weekday and date (with the day's forecast under it,
// when there is one), the all-day and multi-day events as bars in a strip that
// runs across the tiles, a thin folded band for anything before the first hour
// drawn, the hours themselves with the timed events as blocks, and a thin
// folded band for anything after the last. Events that overlap in time sit side
// by side. A "now" line crosses today's column.
//
// The layout (which lane a bar is in, which track a block is on, which hours
// are folded, where now is) is worked out by `weekLayout`; this only draws it.
// Every part of the week shares one CSS grid (the days through a subgrid of it), so the strip's bars and the bands
// can run across the tiles and the gutter, and the hour scale lines up in all
// seven columns. The hour scale is drawn in percentages of its own height: the
// layout gives minutes, and the grid gives that row whatever room is left.
//
// Special days (architecture §6) are the page's decision, drawn here as in the
// month: a decorated tile is tinted with its first day's palette accent and
// carries every day's art beside its date, and a takeover's greeting goes at the
// right of the title. The takeover's palette is the stage's, and its art is a
// layer behind this view, so the view has no background of its own and the art
// shows in the gaps between the tiles.
//
// On the portrait stage (PR 5.13, mocks 4c and 4d, architecture §4.6) the week
// is the same seven tiles, narrower: a smaller title, a slimmer gutter and
// tighter gaps, with the type sizes as they are in landscape or a little under.
// Each column is about 176 px wide, so no more than two blocks sit side by side
// (`PORTRAIT_MAX_TRACKS`) and the rest are counted in a "+N" chip at their start
// time, on the column's right edge. A block under 50 minutes is one line, the
// badge and the title; a longer one has the badge and time over a title that
// wraps to three lines. A takeover's greeting has a line to itself under the
// title, which already fills the width. Which day is where, and how the hours
// are folded, is not different: it is the same `weekLayout`. Landscape is drawn
// exactly as before.
//
// The weather (PR 2.7) is each day's icon and high / low in its heading. Any
// part that is not known is left out, and with no weather at all the heading is
// shorter and nothing is drawn.
//
// As a pane of the week and photo view (`pane`, PR 5.14, mock 4k) it is the same
// portrait layout in the box it is given, with a short title in place of the
// full one: the range without a year, and under it in muted type where the
// week is in time, "This week", "Next week", "Last week" or else the year.
//
// The Classic style (architecture §4.6a, mocks 5f to 5l and 6m) is this same
// component and layout with different drawing, chosen by `data-style` on the
// root: the day columns are divided by 2px rules and not tiles, the hour rules
// are drawn once across the week, a day's head is small caps with the forecast
// beside the date (under it in portrait), today's column is one tint from head
// to foot, a decorated day has a lighter tint, and a timed block is a flat
// block in the person's fill with a dot in place of the badge. The parts in
// `week/` have the Classic rules for their own elements and are told the style
// by `WEEK_CLASSIC`. Only what CSS cannot change is a `v-if` on the style here:
// the rules, and which background a column has. A takeover's greeting is on a
// line of its own under the title.
//
// A custom layout can switch two parts off and choose the first day (`paneOptions`, architecture §4.8):
// the title, so a layout that shows the date elsewhere does not say it twice, and
// the hour labels. Without the title the header holds the takeover's greeting
// alone, and is not drawn at all when there is none, so it takes no room and
// leaves no gap. Without the hour labels the gutter column stays in the grid
// with no width (so the columns, the strip's subgrid and the veil keep their
// numbers) and the grid is pulled back by the one gap after it; the seven days
// take the width. The hour rules and the now line are in the columns, and stay.
// `start_today` puts today in the first column and the six days after it beside
// it, in place of the week from its first day; a week pinned on the remote still
// starts at its first day, and a preview at its date. `day_count` draws fewer
// days than seven, in wider columns.
//
// A timed block shows its event's location (`eventLocation`, the first part of an
// address) as a second, quieter line under the title, but only in a block with
// room for it, a long event. The line is left out of the markup when locations
// are off (`showsLocations`: the display's preference, or the pane's
// `show_locations`), when the event has none worth showing and in a one-line
// block. Otherwise it is hidden unless `useWrapFit` set `data-location="on"` on
// the block's words (its title and location, which take no box of their own), which
// it does when the block's inner box still does not overflow with it. For that
// measure the title does not give way to the location, so a block whose title is
// already cut gets none, and a title is never cut shorter for a location. This view
// does not wrap titles, so the fit is only for the locations. The all-day bars,
// the band items and the "+N" chips have none.
// An optional boolean prop left out is false in Vue; `showLocations` left out means on (`showsLocations`), so it defaults to undefined.
//
// The drawing is split by part: the sizes and inline styles are in `utils/weekView`,
// and the title, a day's heading, the all-day strip, a band, the gutter and a day's
// hours (with its blocks) are components in `week/`. They are all children of the
// one grid below, so the markup is as it was in a single file. Their styles are
// scoped to them, and the `portrait` and `pane` classes of the root here still
// reach them as ancestors.
const props = withDefaults(defineProps<ViewProps>(), { showLocations: undefined })

const options = computed(() => props.paneOptions ?? DEFAULT_PANE_OPTIONS)
const locationsOn = computed(() => showsLocations(props))

const root = ref<HTMLElement | null>(null)
useWrapFit(root, () => false)
useCalendarMotion(root, props)
const showHeader = computed(() => options.value.show_title || !!props.specialDays.takeover?.greeting)

const portrait = computed(() => props.stage.orientation === 'portrait')

/** Drawn in the Classic style. */
const classic = computed(() => styleOf(props, 'week') === 'classic')
provide(WEEK_CLASSIC, classic)

const layout = computed(() => weekLayout({
  weekOf: props.weekOf,
  startAtDate: options.value.start_today,
  dayCount: options.value.day_count,
  now: props.now,
  timeZone: props.timezone,
  weekStart: props.weekStart,
  hours: props.weekHours,
  events: props.events,
  maxTracks: portrait.value ? portraitMaxTracks(props.stage.width, options.value.day_count) : undefined,
}))

/** How many days of the shown week are before today: the columns the veil covers. */
const pastDays = computed(() => layout.value.days.filter(day => day.past).length)

/** The pane's title: `26 Oct – 1 Nov` and, muted, "This week", "Next week", "Last week" or else the year of the week's first day; "Next 7 days" and the like when it starts from today. */
const shortTitle = computed(() => paneTitle(layout.value.days[0]!.date, layout.value.days.at(-1)!.date, props.now, props.timezone, props.weekStart))

/** `26 October – 1 November` and `2026`, so the year can be muted as in the month's title. */
const title = computed(() => splitTitle(layout.value.title))

/** Whether the forecasts are drawn at all: the pane's option, or else the display's preference for this view. Off, the head is as it is with no weather. */
const showsWeather = computed(() => showsWeatherOnDates(props, 'week'))
/** Today, `YYYY-MM-DD`: a day before it shows no forecast. */
const today = computed(() => todayIn(props.now, props.timezone))

/** Each column's forecast: an icon and `14° / 8°`, either of which can be missing; null when the forecast has neither (or there is none). */
const forecasts = computed<(DayForecast | null)[]>(() => layout.value.days.map((day) => {
  if (!showsWeather.value) return null
  const forecast = forecastOn(props.weather, day.date, today.value)
  if (!forecast) return null
  // Classic has room for the high only, beside the date.
  const text = formatHighLow(classic.value ? { high: forecast.high, low: null } : forecast)
  const icon = weatherIcon(forecast.condition)
  const wind = windOf(props.weather, forecast.wind_speed)
  return icon || text || wind ? { icon, text, wind } : null
}))
const anyWeather = computed(() => forecasts.value.some(forecast => forecast !== null))

/** What a decorated date has: the first day's id and accent (they set the tint) and every day's art, side by side. */
const decorated = computed(() => new Map(props.specialDays.tiles.flatMap(({ date, days }) => {
  const first = days[0]
  return first ? [[date, { id: first.id, accent: decorationAccent(first), art: tileArt(days) }] as const] : []
})))

/** A tile's background: today's own or the ordinary one, with a special day's tint mixed into it. */
function tileBackground(day: WeekDay): string {
  const base = day.today ? 'var(--today-cell)' : 'var(--tile)'
  const special = decorated.value.get(day.date)
  return special ? tileTint(special.accent, base, portrait.value ? PORTRAIT_WEEK_TILE_TINT : undefined) : base
}

/** A Classic column's tint, the shape behind the whole of the day: today's own, or a decorated day's lighter one, or none. */
function classicTint(day: WeekDay): string {
  if (day.today) return 'var(--today-cell)'
  const special = decorated.value.get(day.date)
  return special ? tileTint(special.accent, 'var(--bg)', 'var(--classic-tint-full)') : 'transparent'
}

/** What a Classic column sits on: its tint where it has one, else the page. The "+N" chip is ringed in it. */
function classicGround(day: WeekDay): string {
  const tint = classicTint(day)
  return tint === 'transparent' ? 'var(--bg)' : tint
}

/** What a column sits on (the ring of its "+N" chip). */
const groundOf = (day: WeekDay): string => classic.value ? classicGround(day) : tileBackground(day)

/** The blocks in one column. */
const blocksIn = (column: number) => layout.value.blocks.filter(block => block.column === column)

/** The "+N" chips in one column. */
const overflowIn = (column: number) => layout.value.overflow.filter(chip => chip.column === column)

const gridRows = computed(() => gridRowsOf(layout.value, portrait.value, anyWeather.value, classic.value))
</script>

<template>
  <section ref="root" class="view" :class="{ 'portrait': portrait, pane, 'no-hours': !options.show_hours }" data-testid="week-view" :data-style="styleOf(props, 'week')">
    <WeekHeader
      v-if="showHeader"
      :show-title="options.show_title"
      :pane="pane"
      :title="title"
      :short-title="shortTitle"
      :greeting="specialDays.takeover?.greeting"
      :person="specialDays.takeover?.person ?? null"
    />

    <div class="grid" :style="{ 'gridTemplateRows': gridRows, '--days': layout.days.length }">
      <!-- The gutter, which stays where it is when the week changes: the hours, and a label for each folded band. -->
      <template v-if="options.show_hours">
        <WeekGutter
          :hours="layout.hours"
          :range-minutes="layout.rangeMinutes"
          :now="layout.now"
        />
        <WeekBandLabel v-if="layout.early" :label="layout.early.label" edge="early" />
        <WeekBandLabel v-if="layout.late" :label="layout.late.label" edge="late" />
      </template>

      <!-- The seven days, on the grid's own rows and columns. They slide as one when the week changes. -->
      <div class="days" data-motion-dates="x">
        <!-- The tiles, one tall tile per day behind everything else in its column. -->
        <div
          v-for="day in layout.days"
          :key="day.date"
          class="tile"
          :style="classic ? { gridColumn: day.column + 1, '--tint': classicTint(day) } : { gridColumn: day.column + 1, background: tileBackground(day) }"
          data-testid="day-tile"
          :data-date="day.date"
          :data-today="day.today"
          :data-special="decorated.get(day.date)?.id"
        />

        <!-- Classic: the rules under the heading and the all-day strip, and the hour rules, drawn once across the week. -->
        <template v-if="classic">
          <div class="head-rule" />
          <div v-if="layout.allDay.lanes" class="strip-rule" />
          <div class="hour-rules" data-motion="event">
            <span
              v-for="(hour, index) in layout.hours"
              :key="hour"
              class="hour-rule"
              :style="{ top: percentOf(index * 60, layout.rangeMinutes) }"
            />
          </div>
        </template>

        <!-- Headings. -->
        <WeekDayHead
          v-for="day in layout.days"
          :key="`head-${day.date}`"
          :style="{ gridColumn: day.column + 1 }"
          :day="day"
          :art="decorated.get(day.date)?.art"
          :forecast="forecasts[day.column] ?? null"
          :portrait="portrait"
        />

        <!-- The all-day strip: the bars run across the tiles on the columns of the grid, which this one shares. -->
        <WeekAllDayStrip v-if="layout.allDay.lanes" :all-day="layout.allDay" />

        <!-- The folded hours before and after the range: a dashed edge and what is wholly inside them. -->
        <template v-for="(band, edge) in [layout.early, layout.late]" :key="edge">
          <WeekBand
            v-if="band"
            :band="band"
            :edge="edge === 0 ? 'early' : 'late'"
            :days="layout.days"
            :now="layout.now"
          />
        </template>

        <!-- The hours: a rule at each hour in each column, and the blocks. -->
        <WeekDayHours
          v-for="day in layout.days"
          :key="`hours-${day.date}`"
          :style="{ gridColumn: day.column + 1 }"
          :day="day"
          :hours="layout.hours"
          :range-minutes="layout.rangeMinutes"
          :blocks="blocksIn(day.column)"
          :overflow="overflowIn(day.column)"
          :now="layout.now"
          :tile-background="groundOf(day)"
          :block-gap="blockGapFor(portrait)"
          :locations-on="locationsOn"
        />

        <!-- Last, so it is over the tiles and what is on them. One strip across the past days, as in the month, so the gaps between them (where a bar runs on) are veiled too. Past days always come first. -->
        <div
          v-if="pastDays > 0"
          class="veil"
          :style="{ gridColumn: `1 / span ${pastDays}` }"
          data-testid="veil"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
/* Sizes are px on the 2560×1440 stage, in the language of the Soft month. The parts have their own styles in `week/`. */
.view {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 48px;
  overflow: hidden;
  /* So a pane is sized by the box it is in, not by the stage. */
  container-type: size;
}

/* A gutter for the hour labels, then an equal column for each day. Everything in the week is placed on this one grid; its rows are set from the layout. */
.grid {
  position: relative;
  display: grid;
  flex: 1;
  grid-template-columns: 96px repeat(var(--days), minmax(0, 1fr));
  column-gap: 14px;
  min-height: 0;
}

/* On the grid's tracks after the gutter, so its parts line up with the hour labels. */
.days {
  position: relative;
  display: grid;
  grid-column: 2 / -1;
  grid-row: 1 / -1;
  grid-template-rows: subgrid;
  grid-template-columns: subgrid;
}

.tile {
  grid-row: 1 / -1;
  border-radius: 32px;
}

.veil {
  grid-row: 1 / -1;
  border-radius: 32px;
  background: var(--veil);
  pointer-events: none;
}

/*
 * The portrait stage (1440×2560, mocks 4c and 4d). Sizes are the mock's; the
 * mock is drawn at the stage's own size, so they are px as they are.
 */
.portrait {
  gap: 24px;
  padding: 48px 40px;
}

.portrait .grid {
  grid-template-columns: 64px repeat(var(--days), minmax(0, 1fr));
  column-gap: 10px;
}

.portrait .tile,
.portrait .veil {
  border-radius: 28px;
}

/* No hour labels: the gutter column has no width and the grid is pulled back by the gap after it, so the days start at the grid's edge. */
.view.no-hours .grid {
  grid-template-columns: 0 repeat(var(--days), minmax(0, 1fr));
  margin-left: -14px;
}

.view.portrait.no-hours .grid {
  margin-left: -10px;
}

/*
 * Classic (architecture §4.6a, mocks 5f to 5l and 6m). Sizes are the mocks'.
 * The tile is only the column's left rule and the shape of its tint; the sizes
 * (--classic-*) are in tokens.css.
 */
.view[data-style='classic'] .grid {
  column-gap: 0;
}

.view[data-style='classic'].no-hours .grid,
.view[data-style='classic'].portrait.no-hours .grid {
  margin-left: 0;
}

.view[data-style='classic'] .tile {
  position: relative;
  border-left: var(--classic-rule-major) solid var(--line);
  border-radius: 0;
}

.view[data-style='classic'] .tile::before {
  position: absolute;
  inset: var(--classic-today-inset);
  border-radius: var(--classic-today-radius);
  background: var(--tint);
  content: '';
}

.view[data-style='classic'] .head-rule,
.view[data-style='classic'] .strip-rule {
  grid-column: 1 / -1;
  border-bottom: var(--classic-rule-major) solid var(--line);
  pointer-events: none;
}

.view[data-style='classic'] .head-rule {
  grid-row: 1;
}

.view[data-style='classic'] .strip-rule {
  grid-row: 2;
}

.view[data-style='classic'] .hour-rules {
  position: relative;
  grid-column: 1 / -1;
  grid-row: 4;
  pointer-events: none;
}

.view[data-style='classic'] .hour-rule {
  position: absolute;
  right: 0;
  left: 0;
  height: var(--classic-rule-minor);
  background: var(--line);
}

/* One veil over the run of past days, the shape of the tint, over everything in them. */
.view[data-style='classic'] .veil {
  z-index: 4;
  margin: var(--classic-today-inset) var(--classic-today-inset) var(--classic-today-inset) calc(var(--classic-today-inset) + var(--classic-rule-major));
  border-radius: var(--classic-today-radius);
}
</style>
