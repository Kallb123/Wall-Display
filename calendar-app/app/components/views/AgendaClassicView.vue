<script setup lang="ts">
import SpecialPerson from './SpecialPerson.vue'
import { agendaDays } from '~/utils/agenda'
import { agendaCard, agendaCardHeight, agendaClassicMaxRows, agendaDateWeather, agendaGreetingLines } from '~/utils/agendaClassic'
import { formatTime } from '~/utils/format'
import { useCalendarMotion } from '~/composables/useCalendarMotion'
import { useWrapFit } from '~/composables/useWrapFit'
import { showsLocations, showsWeatherOnDates } from '../../utils/views'
import type { ViewProps } from '../../utils/views'
import { DEFAULT_PANE_OPTIONS } from '../../../shared/layouts'
import AgendaClassicCard from './agenda-classic/AgendaClassicCard.vue'
import AgendaClassicDay from './agenda-classic/AgendaClassicDay.vue'

// The Classic agenda (PR 5.7c, architecture §4.6a, mocks 5s to 5x and 6o):
// today and tomorrow as two ruled lists, and a column on the right with the
// clock and the weather card (across the top in portrait, with today over
// tomorrow). It has the Soft agenda's engine (`agendaDays`: the same events in
// the same rows, "now" marker and "+N more"), and only draws it differently: no
// cards, a dot for the initial badge, today's list on one tint, and the clock
// moved out of today's list. It is its own component because it gains that
// column. Like Soft, it has no special day art; a takeover swaps the palette
// (the stage does that) and puts its greeting between the clock and the card.
//
// How many rows a list holds is the Classic row's (`agendaClassicMaxRows`), for
// the size of the stage or pane it is drawn on. With no weather there is no
// card and the column keeps the clock.
//
// Pane options (architecture §4.8): `fill_events` makes a timed row a flat strip
// in the person's fill, with `show_initials: false` dropping the dots;
// `wrap_titles` and `show_locations` are for `useWrapFit`; `weather_on_dates`
// switches the forecast beside each date. The card is the weather's own, and
// stays whatever the option says.
// `showLocations: undefined` keeps Vue from reading a prop that is left out as false: left out means on.
const props = withDefaults(defineProps<ViewProps>(), { showLocations: undefined })

const options = computed(() => props.paneOptions ?? DEFAULT_PANE_OPTIONS)
const root = ref<HTMLElement | null>(null)
useWrapFit(root, () => options.value.wrap_titles)
useCalendarMotion(root, props)

const portrait = computed(() => props.stage.orientation === 'portrait')
const time = computed(() => formatTime(props.now, props.timezone))
/** The person the takeover's day is linked to, if any. */
const person = computed(() => props.specialDays.takeover?.person ?? null)
const greeting = computed(() => props.specialDays.takeover?.greeting ?? null)
const card = computed(() => agendaCard(props.weather, props.now, props.timezone))

const maxRows = computed(() => agendaClassicMaxRows(props.stage, {
  card: agendaCardHeight(card.value),
  greeting: portrait.value ? agendaGreetingLines(greeting.value, props.stage.width - 128) : 0,
}))

const days = computed(() => agendaDays(props.events, props.now, props.timezone, { maxRows: maxRows.value, from: props.daysFrom }).map((day, index) => ({
  day,
  first: index === 0,
  weather: showsWeatherOnDates(props, 'agenda') ? agendaDateWeather(props.weather, day.date, props.now, props.timezone) : null,
})))

const dotsKept = computed(() => options.value.show_initials)
const locations = computed(() => showsLocations(props))
</script>

<template>
  <section ref="root" class="view" :class="{ portrait }" data-testid="agenda-view" data-style="classic">
    <aside class="side">
      <div class="clock" data-testid="clock-time">
        {{ time }}
      </div>

      <p v-if="greeting" class="greeting" data-testid="greeting">
        {{ greeting }}
        <SpecialPerson v-if="person" :person="person" variant='dot' size="0.28em" inline />
      </p>

      <AgendaClassicCard v-if="card" :card="card" />
    </aside>

    <div class="lists" :data-motion-dates="portrait ? 'y' : 'x'">
      <AgendaClassicDay
        v-for="entry in days"
        :key="entry.day.date"
        :day="entry.day"
        :first="entry.first"
        :portrait="portrait"
        :weather="entry.weather"
        :fill="options.fill_events"
        :initials="dotsKept"
        :locations="locations"
      />
    </div>
  </section>
</template>

<style scoped>
/* The column is last in landscape, so it is on the right. */
.view {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  gap: 64px;
  padding: 56px 64px;
  overflow: hidden;
}

.view.portrait {
  flex-direction: column;
  gap: 40px;
}

.side {
  display: flex;
  flex: none;
  flex-direction: column;
  order: 2;
  gap: 28px;
  width: 680px;
  min-width: 0;
}

.portrait .side {
  order: 0;
  width: auto;
}

.clock {
  padding-left: 8px;
  font-family: var(--font-clock, var(--font-display));
  font-size: 84px;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  line-height: 1;
}

.portrait .clock {
  font-size: 76px;
}

/* Between the clock and the card, in the accent: the ink of it, which reads on every ground. */
.greeting {
  margin: 0 0 -4px;
  padding-left: 8px;
  color: var(--accent-ink);
  font-family: var(--font-display);
  font-size: 56px;
  line-height: 1.1;
  overflow-wrap: anywhere;
  text-wrap: balance;
}

.lists {
  display: flex;
  flex: 1;
  flex-direction: row;
  min-width: 0;
  min-height: 0;
}

.portrait .lists {
  flex-direction: column;
}

.lists > * {
  flex: 1 1 0;
}

.portrait .lists > :first-child {
  flex-grow: 7;
}

.portrait .lists > :last-child {
  flex-grow: 5;
}
</style>
