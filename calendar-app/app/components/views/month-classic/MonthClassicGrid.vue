<script setup lang="ts">
import MonthClassicWeek from './MonthClassicWeek.vue'
import type { LaneSpans } from '~/utils/monthPanel'
import type { Decorations } from '~/utils/monthSoft'
import type { MonthLayout } from '../../../../shared/month-layout'
import type { WeatherSnapshot } from '../../../../shared/weather'

// The Classic month's grid (mocks 1a and 5a): the small-caps weekday heads, then
// five ruled weeks, each a `MonthClassicWeek`. The grid's share of the view
// (`flex: 1`, which depends on the layout) is set by MonthClassicView.
defineProps<{
  layout: MonthLayout
  /** Each week's lane spans for wrapping titles, or nulls when the option is off. */
  spans: (LaneSpans | null)[]
  decorated: Decorations
  weather: WeatherSnapshot | null
  today: string
  portrait: boolean
  fillEvents: boolean
  showInitials: boolean
  /** Whether a cell shows its forecast, and whether that is the icon alone. */
  cellWeather: boolean
  compactTiles: boolean
}>()
</script>

<template>
  <div class="grid">
    <div class="weekdays">
      <div v-for="name in layout.weekdays" :key="name" class="weekday-name">
        {{ name }}
      </div>
    </div>

    <div class="weeks" data-motion-dates="y">
      <MonthClassicWeek
        v-for="(week, weekIndex) in layout.rows"
        :key="weekIndex"
        :week="week"
        :lanes="layout.lanes"
        :spans="spans[weekIndex] ?? null"
        :decorated="decorated"
        :weather="weather"
        :today="today"
        :portrait="portrait"
        :fill-events="fillEvents"
        :show-initials="showInitials"
        :cell-weather="cellWeather"
        :compact-tiles="compactTiles"
      />
    </div>
  </div>
</template>

<style scoped>
.grid {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.weekdays {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  padding-bottom: 12px;
  color: var(--muted);
  font-size: var(--classic-heading-size);
  font-weight: var(--classic-heading-weight);
  letter-spacing: var(--classic-heading-spacing);
  line-height: 1.2;
  text-transform: uppercase;
}

.weekday-name {
  padding-left: 16px;
}

.weeks {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
</style>
