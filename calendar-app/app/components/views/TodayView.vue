<script setup lang="ts">
import MonthGreeting from './month/MonthGreeting.vue'
import MonthNow from './month/MonthNow.vue'
import MonthPanelDay from './month/MonthPanelDay.vue'
import MonthClassicCard from './month-classic/MonthClassicCard.vue'
import MonthClassicDay from './month-classic/MonthClassicDay.vue'
import MonthClassicGreeting from './month-classic/MonthClassicGreeting.vue'
import { useCalendarMotion } from '~/composables/useCalendarMotion'
import { useWrapFit } from '~/composables/useWrapFit'
import { isFilled } from '~/utils/eventFill'
import { formatWeekday } from '~/utils/format'
import { classicDayView, classicWeatherCard } from '~/utils/monthClassic'
import { panelDayView } from '~/utils/monthSoft'
import { fitTodayDays, SOFT_PANEL_PADDING, TODAY_COLUMN_GAP, TODAY_GAP, TODAY_PADDING, TODAY_SIDE, todayIsWide, todayRoom } from '~/utils/todayPanel'
import { formatCurrent, weatherIcon } from '~/utils/weather'
import { showsLocations, styleOf } from '../../utils/views'
import type { ViewProps } from '../../utils/views'
import { addDays, todayIn } from '../../../shared/dates'
import { DEFAULT_PANE_OPTIONS } from '../../../shared/layouts'
import { panelDays } from '../../../shared/month-layout'
import { currentWeather } from '../../../shared/weather'

// Today and the days after it (architecture §4.8c): the month's side panel as a
// layout component of its own, so a layout can have it beside day tiles, a photo
// or anything else. It always starts at the real today, whatever month, week or
// day is pinned, and is drawn from the month's pieces: in Soft the sage panel
// with the big date, the weekday, the conditions and a list for each day, and in
// Classic the weather card over plain lists.
//
// A wide pane (`todayIsWide`) has the date or the card at the left and a day in
// each column beside it; any other stacks them. How many days and rows fit is
// worked out from the pane's size (`fitTodayDays`), so nothing is cut: a day
// with more ends in "+N more", and days that do not fit are left off the end.
//
// The pane's `panel_days` is the most days it lists. `show_weather` off leaves
// out the conditions, the forecasts and Classic's card. A takeover's greeting is
// at the top, as in the month's panel.
// `showLocations` left out means on, not the false Vue makes of an omitted boolean.
const props = withDefaults(defineProps<ViewProps>(), { showLocations: undefined })

const options = computed(() => props.paneOptions ?? DEFAULT_PANE_OPTIONS)
const style = computed(() => styleOf(props, 'today'))
const classic = computed(() => style.value === 'classic')
/** Whether the rows show their people's initials: always, unless they are coloured and the pane asks for none. */
const showInitials = computed(() => !options.value.fill_events || options.value.show_initials)
const locationsOn = computed(() => showsLocations(props))
const root = ref<HTMLElement | null>(null)
useWrapFit(root, () => options.value.wrap_titles)
useCalendarMotion(root, props)

const { reminder } = useBins()

const wide = computed(() => todayIsWide(props.stage))
const today = computed(() => todayIn(props.now, props.timezone))
const weather = computed(() => options.value.show_weather ? props.weather : null)
const greeting = computed(() => props.specialDays.takeover?.greeting ?? null)
const person = computed(() => props.specialDays.takeover?.person ?? null)

/** Classic's weather card, or null for no weather. Its forecast row is for the three days after today. */
const card = computed(() => classic.value ? classicWeatherCard(weather.value, props.now, today.value, [1, 2, 3].map(count => addDays(today.value, count))) : null)

/** Soft's conditions now, as an icon and words, or null for none (or if they are too old to say). */
const nowWeather = computed(() => {
  const current = currentWeather(weather.value, props.now)
  const text = current && formatCurrent(current)
  return current && text ? { icon: weatherIcon(current.condition), text } : null
})

/** The days that fit, each with the rows it may have. */
const days = computed(() => {
  const all = panelDays(today.value, props.events, props.timezone, options.value.panel_days)
  const room = todayRoom({ stage: props.stage, style: style.value, pane: props.pane ?? false, greeting: greeting.value, card: card.value, reminder: reminder.value !== null })
  const rows = fitTodayDays(all.map(day => day.allDay.length + day.timed.length), room, { style: style.value, wide: wide.value, filled: options.value.fill_events || all.some(day => [...day.allDay, ...day.timed].some(item => isFilled(item.event))) })
  return all.slice(0, rows.length).map((day, index) => ({ day, rows: rows[index]! }))
})
const softDays = computed(() => days.value.map(({ day, rows }, index) => panelDayView(day, props.now, index === 0, weather.value, rows)))
const classicDays = computed(() => days.value.map(({ day, rows }, index) => classicDayView(day, props.now, index === 0, weather.value, rows)))

const cssVars = computed(() => ({
  '--today-padding': `${props.pane ? TODAY_PADDING.pane : TODAY_PADDING.stage}px`,
  '--today-gap': `${TODAY_GAP[style.value]}px`,
  '--today-side': `${TODAY_SIDE[style.value]}px`,
  '--today-column-gap': `${TODAY_COLUMN_GAP}px`,
  '--panel-padding': `${SOFT_PANEL_PADDING.y}px ${SOFT_PANEL_PADDING.x}px`,
  '--today-columns': days.value.length,
}))
</script>

<template>
  <section ref="root" class="view" :class="{ wide, takeover: specialDays.takeover }" :style="cssVars" data-testid="today-view" :data-style="style">
    <div class="today-panel">
      <template v-if="classic">
        <MonthClassicGreeting v-if="greeting" class="today-greeting" :greeting="greeting" :person="person" />
        <div v-if="card || reminder" class="aside">
          <MonthClassicCard v-if="card" :card="card" />
          <BinReminder class="bin-reminder" />
        </div>
      </template>
      <template v-else>
        <MonthGreeting v-if="greeting" class="today-greeting" :greeting="greeting" :person="person" />
        <MonthNow class="aside" :day-number="Number(today.slice(8, 10))" :weekday="formatWeekday(now, timezone)" :weather="nowWeather" />
      </template>

      <div class="today-days" :data-motion-dates="wide ? 'x' : 'y'" data-wrap-box>
        <template v-if="classic">
          <MonthClassicDay v-for="(day, index) in classicDays" :key="day.date" :day="day" size="column" :today="index === 0" :locations="locationsOn" />
        </template>
        <template v-else>
          <MonthPanelDay v-for="day in softDays" :key="day.date" :day="day" :fill="options.fill_events" :initials="showInitials" :locations="locationsOn" />
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* Sizes that decide what fits come from app/utils/todayPanel.ts as variables; the pieces are the month's and style themselves. */
.view {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  padding: var(--today-padding);
  overflow: hidden;
}

.today-panel {
  box-sizing: border-box;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--today-gap);
  min-height: 0;
}

[data-style='soft'] .today-panel {
  padding: var(--panel-padding);
  overflow: hidden;
  border-radius: 64px;
  background: var(--panel);
  color: var(--panel-text);
}

/* During a takeover, only as tall as what is in it, so the art shows below, as in the month. */
.takeover[data-style='soft'] .today-panel {
  flex: 0 1 auto;
}

.aside,
.today-greeting {
  flex: none;
}

/* Classic's weather card with the bin reminder's line (`CLASSIC_REMINDER_HEIGHT`) under it. */
div.aside:not(.now) {
  display: flex;
  flex-direction: column;
  gap: var(--today-gap);
}

.bin-reminder {
  height: 40px;
  padding: 0 8px;
  font-size: 30px;
}

.bin-reminder :deep(.words) {
  -webkit-line-clamp: 1;
  line-clamp: 1;
}

.today-greeting {
  margin-bottom: 0;
}

.today-days {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 30px;
  min-height: 0;
  overflow: hidden;
}

[data-style='classic'] .today-days {
  gap: 24px;
  padding: 0 8px;
}

/* A wide pane: the date or the weather card at the left, and a column for each day. */
.wide .today-panel {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  grid-template-columns: var(--today-side) minmax(0, 1fr);
  column-gap: var(--today-column-gap);
  row-gap: 0;
}

.wide .today-greeting {
  grid-row: 1;
  grid-column: 1 / -1;
  margin-bottom: var(--today-gap);
}

.wide .aside {
  grid-row: 2;
  grid-column: 1;
  align-self: start;
}

.wide .today-days {
  display: grid;
  grid-row: 2;
  grid-column: 2;
  grid-template-columns: repeat(var(--today-columns), minmax(0, 1fr));
  gap: var(--today-column-gap);
}

/* Classic without its card: the days have the whole width. */
.wide .today-days:first-child,
.wide .today-greeting:first-child + .today-days {
  grid-column: 1 / -1;
}
</style>
