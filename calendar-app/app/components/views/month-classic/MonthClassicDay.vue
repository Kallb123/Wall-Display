<script setup lang="ts">
import MonthClassicRows from './MonthClassicRows.vue'
import type { ClassicDayView } from '~/utils/monthClassic'

// One day of the Classic month's lists: its name in the heading font, the date
// beside it (the strip has the day's forecast at the right instead), then its
// rows, or "Nothing planned" when it has neither rows nor a "+N more". `size`
// is that of `MonthClassicRows`. The parent marks the list `data-wrap-box` for
// `useWrapFit` (the side column marks its whole list, the strip each day).
defineProps<{
  day: ClassicDayView
  size: 'column' | 'today' | 'strip'
  locations?: boolean
  /** Today's name is in the accent's ink; the others are plain. */
  today?: boolean
}>()
</script>

<template>
  <section class="day" :class="size" data-testid="panel-day" :data-date="day.date">
    <header class="head">
      <h2 class="label" :class="{ today }">
        {{ day.label }}
      </h2>
      <BinMarks class="day-bins" :date="day.date" :size="size === 'strip' ? 30 : 34" />
      <span v-if="size !== 'strip'" class="date">{{ day.dateLabel }}</span>
      <template v-else>
        <span class="spacer" />
        <span v-if="day.weather" class="day-weather" data-testid="day-weather">
          <AppIcon v-if="day.weather.icon" :icon="day.weather.icon" :size="26" />
          <span v-if="day.weather.text">{{ day.weather.text }}</span>
          <WindMark v-if="day.weather.wind" :wind="day.weather.wind" short />
        </span>
      </template>
    </header>

    <p v-if="!day.rows.length && !day.more" class="nothing" data-motion="event">
      Nothing planned
    </p>
    <MonthClassicRows v-else :day="day" :size="size" :locations="locations" />
  </section>
</template>

<style scoped>
.day {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.day.strip {
  gap: 10px;
}

.head {
  display: flex;
  align-items: baseline;
  gap: 16px;
}

.label {
  margin: 0;
  font-family: var(--font-display);
  font-size: 42px;
  font-weight: 400;
  line-height: 1.1;
}

.label.today {
  color: var(--accent-ink);
}

.day-bins {
  align-self: center;
}

.date {
  color: var(--muted);
  font-size: 24px;
  font-weight: 600;
}

/* The strip: a smaller name, and the day's icon and high at the right end. */
.strip .head {
  align-items: center;
  gap: 12px;
  color: var(--muted);
}

.strip .label {
  color: var(--text);
  font-size: 34px;
}

.spacer {
  flex: 1;
}

.day-weather {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  font-size: 20px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}

.day-weather svg {
  flex: none;
}

.nothing {
  margin: 0;
  color: var(--muted);
  font-size: 24px;
  font-weight: 600;
  line-height: 36.4px;
}

.strip .nothing {
  line-height: 34px;
}
</style>
