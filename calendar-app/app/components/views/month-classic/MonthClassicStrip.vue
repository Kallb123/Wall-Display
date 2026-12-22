<script setup lang="ts">
import MonthClassicDay from './MonthClassicDay.vue'
import type { ClassicDayView } from '~/utils/monthClassic'

// The portrait Classic month's strip for the next three days (mock 5a): no cards,
// a 2px rule above it and between its columns, and in each column the day's
// name in the heading font, its forecast at the right and up to five rows. Each
// day is fitted by `useWrapFit`, so it is a `data-wrap-box`.
defineProps<{
  days: ClassicDayView[]
  locations: boolean
}>()
</script>

<template>
  <div class="next-days" data-motion-dates="x" data-testid="next-days">
    <MonthClassicDay
      v-for="day in days"
      :key="day.date"
      :day="day"
      size="strip"
      :locations="locations"
      data-wrap-box
    />
  </div>
</template>

<style scoped>
.next-days {
  display: grid;
  flex: none;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  box-sizing: border-box;
  height: 300px;
  padding-top: 22px;
  border-top: var(--classic-rule-major) solid var(--line);
}

.next-days .day {
  min-width: 0;
  padding: 0 22px 0 18px;
  overflow: hidden;
}

.next-days .day + .day {
  border-left: var(--classic-rule-major) solid var(--line);
}
</style>
