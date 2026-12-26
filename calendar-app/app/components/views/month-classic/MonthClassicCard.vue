<script setup lang="ts">
import type { WeatherCard } from '~/utils/monthClassic'

// The weather card of mock 1a, in the side column of the landscape month and in
// the portrait band: `surface` with a 40px radius, the conditions' icon in the
// accent at 96px, the temperature at 120px in the heading font, the condition
// and today's high and low beside it, and a forecast row for the next three
// days. Any part that is not known is left out, and the view draws no card at
// all with none of it. The top row is `weather-now` and each forecast `card-forecast`.
defineProps<{
  card: WeatherCard
}>()
</script>

<template>
  <div class="card" data-testid="weather-card">
    <div v-if="card.icon || card.temperature || card.condition || card.highLow || card.wind" class="now" data-testid="weather-now">
      <AppIcon v-if="card.icon" class="now-icon" :icon="card.icon" :size="96" />
      <div v-if="card.temperature" class="temperature" data-testid="weather-temperature">
        {{ card.temperature }}
      </div>
      <div v-if="card.condition || card.highLow || card.wind" class="words">
        <div v-if="card.condition" class="condition">
          {{ card.condition }}
        </div>
        <div v-if="card.highLow" class="high-low" data-testid="today-high-low">
          {{ card.highLow }}
        </div>
        <div v-if="card.wind" class="high-low" data-testid="weather-wind">
          {{ card.wind }}
        </div>
      </div>
    </div>

    <div v-if="card.forecast.length" class="forecast">
      <div v-for="day in card.forecast" :key="day.date" class="day" data-testid="card-forecast" :data-date="day.date">
        <span class="weekday">{{ day.weekday }}</span>
        <AppIcon v-if="day.icon" class="day-icon" :icon="day.icon" :size="34" />
        <span v-if="day.high || day.low" class="temperatures">
          <template v-if="day.high">{{ day.high }}</template>
          <span v-if="day.low" class="low">{{ day.high ? ' / ' : '' }}{{ day.low }}</span>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.card {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 28px;
  min-width: 0;
  padding: 36px 40px;
  border-radius: var(--classic-card-radius);
  background: var(--surface);
}

.now {
  display: flex;
  align-items: center;
  gap: 28px;
  height: 108px;
}

.now-icon {
  flex: none;
  color: var(--accent);
}

.temperature {
  flex: none;
  font-family: var(--font-display);
  font-size: 120px;
  line-height: 0.9;
}

.words {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.condition {
  font-size: 30px;
  font-weight: 700;
  line-height: 1.2;
}

.high-low {
  color: var(--muted);
  font-size: 24px;
  font-weight: 600;
  line-height: 1.2;
}

.forecast {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.day {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 34px;
  min-width: 0;
  font-size: 24px;
  line-height: 1;
  white-space: nowrap;
}

.weekday {
  width: 52px;
  font-weight: 700;
}

.day-icon {
  flex: none;
  color: var(--accent);
}

.temperatures {
  font-weight: 600;
}

.low {
  color: var(--muted);
}
</style>
