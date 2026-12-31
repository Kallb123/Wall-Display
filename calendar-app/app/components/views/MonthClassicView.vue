<script setup lang="ts">
import MonthClassicCard from './month-classic/MonthClassicCard.vue'
import MonthClassicDay from './month-classic/MonthClassicDay.vue'
import MonthClassicGreeting from './month-classic/MonthClassicGreeting.vue'
import MonthClassicGrid from './month-classic/MonthClassicGrid.vue'
import MonthClassicStrip from './month-classic/MonthClassicStrip.vue'
import MonthClassicTitle from './month-classic/MonthClassicTitle.vue'
import { todayIn } from '~/utils/eventRanges'
import {
  CLASSIC_COMPACT_TILE_WIDTH, CLASSIC_MIN_TILE_WIDTH, CLASSIC_STRIP_ROWS,
  classicDayView, classicListHeight, classicRowsOf, classicTileWidthOn, classicWeatherCard, fitClassicDays,
} from '~/utils/monthClassic'
import { laneSpans, PORTRAIT_TODAY_ROWS } from '~/utils/monthPanel'
import { decorationsOf } from '~/utils/monthSoft'
import { showsLocations, showsWeatherOnDates } from '../../utils/views'
import type { ViewProps } from '../../utils/views'
import { monthLayout, LANES, PORTRAIT_LANES } from '../../../shared/month-layout'
import { DEFAULT_PANE_OPTIONS } from '../../../shared/layouts'

// The month in the Classic style (mocks 1a and 1b, 5a to 5e and 6l, architecture
// §4.6a): ruled week rows with no tiles, a coloured dot for each person where
// Soft has a badge, and the weather card of 1a. It is drawn from the same
// `monthLayout` as the Soft month, so the same events are in the same lanes and
// the same "+N more" is where it was; only the drawing differs, and the view
// works out nothing the layout has not. It is its own component, not Soft's with
// other CSS, because the side column is on the right of the grid and the portrait
// band is not Soft's.
//
// Landscape: the grid on the left and a 680px column on the right: the month
// title, a takeover's greeting, the weather card and then today and the days
// after it as lists, whole days only, as many as the column's height holds
// (`fitClassicDays`; the layout's four days at most). Portrait: the title, then a
// band with the card at the left and today's list at the right, the five ruled
// weeks with six lanes, and a strip of the next three days with a rule above it
// and between its days. The strip and the band are lists and take no card.
//
// Special days (architecture §6) are drawn from `specialDays`, which the page
// has decided: a decorated day's cell is tinted with its first day's palette
// accent (and today's tint wins where they meet) and carries every day's art in
// its top-right corner, and a takeover's greeting goes above the weather card.
// The takeover's colours are the stage's theme, so nothing else is done for it.
//
// The weather is the card (current conditions, today's high and low and the next
// three days), which is left out with no weather, and the forecast beside the
// dates in the grid, which follows `weather_on_dates` (the display's preference
// or the pane's option) and gives way as in Soft: left out under a special day's
// art, for days that are over and where the cells are too narrow.
//
// A custom layout's pane options (architecture §4.8) change the pieces, never
// the month: `show_title` and `show_sidebar` leave out the heading, and the
// column (the band and the strip in portrait), so the grid takes their room; a
// takeover's greeting is then drawn in a header row above the grid, so it is never
// lost. `fill_events` makes the grid's timed rows flat strips in the person's fill
// (the lists stay plain), `show_initials` (on) can leave their dots out,
// `wrap_titles` lets a title use more lines where there is room (in the grid by
// `laneSpans`, in the column and the strip by `useWrapFit`; the band is as tall
// as its content, so a wrapped row would push the weeks down, and is left alone),
// and `show_locations` adds a location line to the column's and the strip's rows.
// `showLocations` left out means on, not the false Vue makes of an omitted boolean.
const props = withDefaults(defineProps<ViewProps>(), { showLocations: undefined })

const options = computed(() => props.paneOptions ?? DEFAULT_PANE_OPTIONS)
/** Whether coloured events keep their dots: always, unless they are coloured and the pane asks for none. */
const showInitials = computed(() => !options.value.fill_events || options.value.show_initials)
const root = ref<HTMLElement | null>(null)
useWrapFit(root, () => options.value.wrap_titles)
useCalendarMotion(root, props)
const locationsOn = computed(() => showsLocations(props))

const today = computed(() => todayIn(props.now, props.timezone))
const portrait = computed(() => props.stage.orientation === 'portrait')

const layout = computed(() => monthLayout({
  month: props.month,
  today: today.value,
  timeZone: props.timezone,
  weekStart: props.weekStart,
  events: props.events,
  lanes: portrait.value ? PORTRAIT_LANES : undefined,
}))

const tileWidth = computed(() => classicTileWidthOn(props.stage.width, portrait.value, options.value.show_sidebar))
const compactTiles = computed(() => tileWidth.value < CLASSIC_COMPACT_TILE_WIDTH)
const showsCellWeather = computed(() => showsWeatherOnDates(props, 'month') && tileWidth.value >= CLASSIC_MIN_TILE_WIDTH)

/** The takeover's greeting when it has no column to go in, to be drawn in the header row. */
const headerGreeting = computed(() => options.value.show_sidebar ? null : props.specialDays.takeover?.greeting ?? null)
/** The person the takeover's day is linked to, if any. */
const takeoverPerson = computed(() => props.specialDays.takeover?.person ?? null)
const greeting = computed(() => props.specialDays.takeover?.greeting ?? null)

/** Each week's lane spans for wrapping titles, or nulls when the option is off. */
const spans = computed(() => layout.value.rows.map(week => options.value.wrap_titles ? laneSpans(week, portrait.value ? PORTRAIT_LANES : LANES) : null))

const { reminder } = useBins()

/** The weather card, or null for no weather (or none of it known). The forecast row is for the three days after today. */
const card = computed(() => classicWeatherCard(props.weather, props.now, today.value, layout.value.panel.slice(1).map(day => day.date)))

/** Portrait: whether the band has anything at the left of today's list. */
const hasBandNow = computed(() => !!(card.value || greeting.value || reminder.value))

/** Landscape: each of the layout's days trimmed to the rows that fit, then as many whole days as the column has height for. */
const sideDays = computed(() => {
  const days = layout.value.panel.map((day, index) => classicDayView(day, props.now, index === 0, props.weather))
  const available = classicListHeight({ stageHeight: props.stage.height, showTitle: options.value.show_title, greeting: greeting.value, card: card.value, reminder: reminder.value !== null })
  return days.slice(0, fitClassicDays(days.map(classicRowsOf), available))
})

/** Portrait: today's rows for the band, which has room for more than a column day. */
const bandDay = computed(() => classicDayView(layout.value.panel[0]!, props.now, true, props.weather, PORTRAIT_TODAY_ROWS))

/** Portrait: the three days after today, each in a column of the strip with its forecast. */
const stripDays = computed(() => layout.value.panel.slice(1).map(day => classicDayView(day, props.now, false, props.weather, CLASSIC_STRIP_ROWS, true)))

const decorated = computed(() => decorationsOf(props.specialDays.tiles))
</script>

<template>
  <section ref="root" class="view" :class="{ portrait, 'no-side': !options.show_sidebar }" data-testid="month-view" data-style="classic">
    <!-- Without the sidebar there is no column for the greeting, so it shares a row with the title above the grid. -->
    <header v-if="!options.show_sidebar && (options.show_title || headerGreeting)" class="head">
      <MonthClassicTitle v-if="options.show_title" :month="month" />
      <MonthClassicGreeting v-if="headerGreeting" class="head-greeting" :greeting="headerGreeting" :person="takeoverPerson" />
    </header>

    <template v-if="options.show_sidebar && portrait">
      <MonthClassicTitle v-if="options.show_title" :month="month" />

      <div class="band" :class="{ alone: !hasBandNow }" data-testid="today-band">
        <div v-if="hasBandNow" class="band-now">
          <MonthClassicGreeting v-if="greeting" :greeting="greeting" :person="takeoverPerson" />
          <MonthClassicCard v-if="card" :card="card" />
          <BinReminder class="bin-reminder" />
        </div>
        <MonthClassicDay :day="bandDay" size="today" today />
      </div>
    </template>

    <MonthClassicGrid
      class="main"
      :layout="layout"
      :spans="spans"
      :decorated="decorated"
      :weather="weather"
      :today="today"
      :portrait="portrait"
      :fill-events="options.fill_events"
      :show-initials="showInitials"
      :cell-weather="showsCellWeather"
      :compact-tiles="compactTiles"
    />

    <div v-if="options.show_sidebar && !portrait" class="side">
      <MonthClassicTitle v-if="options.show_title" :month="month" />
      <MonthClassicGreeting v-if="greeting" :greeting="greeting" :person="takeoverPerson" />
      <MonthClassicCard v-if="card" :card="card" />
      <BinReminder class="bin-reminder" />

      <div class="list" data-motion-dates="y" data-testid="panel" data-wrap-box>
        <MonthClassicDay
          v-for="(day, index) in sideDays"
          :key="day.date"
          :day="day"
          size="column"
          :today="index === 0"
          :locations="locationsOn"
        />
      </div>
    </div>

    <MonthClassicStrip v-if="options.show_sidebar && portrait" :days="stripDays" :locations="locationsOn" />
  </section>
</template>

<style scoped>
/* Sizes are px on the 2560×1440 stage, taken from the Classic mock (docs/design/source/MonthClassic.dc.html). The pieces (title, card, lists, grid, strip) are in ./month-classic and style themselves; what is here is the view's own layout. */
.view {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 680px;
  gap: 64px;
  padding: 56px 64px;
  overflow: hidden;
}

.main {
  grid-column: 1;
  grid-row: 1;
}

.side {
  display: flex;
  grid-column: 2;
  grid-row: 1;
  flex-direction: column;
  gap: 28px;
  min-width: 0;
  min-height: 0;
}

/* One line, `CLASSIC_REMINDER_HEIGHT` high, so the days under it are fitted to what is left. */
.bin-reminder {
  flex: none;
  height: 40px;
  padding: 0 8px;
  font-size: 30px;
}

.bin-reminder :deep(.words) {
  -webkit-line-clamp: 1;
  line-clamp: 1;
}

/* Today and the days after it, as many whole days as fit; what the pane's height cannot hold is not drawn, so nothing is cut. */
.list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 24px;
  min-height: 0;
  padding: 0 8px;
  overflow: hidden;
}

/* Without the sidebar: the title and a takeover's greeting in a row above the grid, which then has the whole width. */
.view.no-side {
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.head {
  display: flex;
  flex: none;
  align-items: baseline;
  justify-content: space-between;
  gap: 40px;
}

/* At the right of the title, or alone at the left when there is no title. */
.head .head-greeting {
  min-width: 0;
  margin-bottom: 0;
  text-align: right;
}

.head .head-greeting:first-child {
  flex: 1;
  text-align: left;
}

.no-side .main {
  flex: 1;
}

/* The portrait stage (1440×2560, mocks 5a to 5e): one column of title, today's band, the weeks and the strip. */
.view.portrait {
  display: flex;
  flex-direction: column;
  gap: 28px;
  padding: 48px 48px 40px;
}

.portrait .main {
  flex: 1;
}

/* The card at the left, 680px, and today's list at the right. With nothing at the left the list has the width. */
.band {
  display: grid;
  flex: none;
  grid-template-columns: 680px minmax(0, 1fr);
  gap: 40px;
  align-items: start;
}

.band.alone {
  grid-template-columns: minmax(0, 1fr);
}

.band-now {
  display: flex;
  flex-direction: column;
  gap: 28px;
  min-width: 0;
}
</style>
