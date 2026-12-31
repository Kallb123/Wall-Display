<script setup lang="ts">
import MonthDayRows from './MonthDayRows.vue'
import type { PanelDayView } from '~/utils/monthSoft'

// One day in the landscape panel, or one of the portrait strip's cards: its
// heading with the day's forecast at the right, then its rows. `size` is that of
// `MonthPanelRows`. The strip's own colours are set by its styles, and it marks
// each card `data-wrap-box` for `useWrapFit` (the panel marks its whole list).
defineProps<{
  day: PanelDayView
  size?: 'standard' | 'roomy' | 'card'
  fill?: boolean
  initials?: boolean
  locations?: boolean
}>()

const { days } = useBins()
</script>

<template>
  <section class="day" :class="{ binned: days.has(day.date) }" data-testid="panel-day" :data-date="day.date">
    <header class="day-head">
      <h2 class="day-label">
        {{ day.label }}
      </h2>
      <BinMarks :date="day.date" :size="34" />
      <div v-if="day.weather" class="day-weather" :class="{ windy: day.weather.wind }" data-testid="day-weather">
        <AppIcon v-if="day.weather.icon" :icon="day.weather.icon" :size="34" />
        <span v-if="day.weather.text">{{ day.weather.text.split(' / ')[0] }}<span v-if="day.weather.text.includes(' / ')" class="low"> / {{ day.weather.text.split(' / ')[1] }}</span></span>
        <WindMark v-if="day.weather.wind" :wind="day.weather.wind" />
      </div>
    </header>

    <MonthDayRows :day="day" :size="size" :fill="fill" :initials="initials" :locations="locations" />
  </section>
</template>

<style scoped>
.day {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.day-head {
  container-type: inline-size;
  display: flex;
  align-items: center;
  gap: 14px;
}

.day-label {
  margin: 0;
  font-family: var(--font-display);
  font-size: 36px;
  font-weight: 400;
  line-height: 1.1;
}

/* At the right of the heading, where it doesn't compete with the events below. */
.day-weather {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  margin-left: auto;
  color: var(--panel-muted);
  font-size: 26px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}

.day-weather svg {
  flex: none;
}

/* With bins beside the name there is no room for the wind's unit, even in a heading as wide as the panel's. */
@container (max-width: 640px) {
  .binned .windy :deep(.unit) {
    display: none;
  }
}

/* The wind beside a long weekday: a narrow heading drops its unit, and a very narrow one the low too (and all of the wind, with bins beside the name). */
@container (max-width: 510px) {
  .windy :deep(.unit) {
    display: none;
  }
}

@container (max-width: 435px) {
  .windy {
    gap: 7px;
    font-size: 24px;
  }

  .windy .low,
  .binned .windy :deep(.wind) {
    display: none;
  }
}
</style>
