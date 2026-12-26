<script setup lang="ts">
import type { AgendaCard } from '~/utils/agendaClassic'

// The weather card of mock 1a in the Classic agenda's right-hand column (and
// across the top in portrait): today's conditions, a big temperature, the high
// and low in words, and the next days' forecast. It is the card of §4.6a, in
// the surface colour with the accent on its icons. Any part can be missing.
defineProps<{
  card: AgendaCard
}>()
</script>

<template>
  <div class="card" data-testid="weather-card">
    <div v-if="card.icon || card.temperature || card.condition || card.range || card.wind" class="now" data-testid="weather-now">
      <AppIcon v-if="card.icon" class="icon" :icon="card.icon" :size="96" />
      <div v-if="card.temperature" class="temperature" data-testid="weather-temperature">
        {{ card.temperature }}
      </div>
      <div v-if="card.condition || card.range || card.wind" class="words">
        <div v-if="card.condition" class="condition" data-testid="weather-condition">
          {{ card.condition }}
        </div>
        <div v-if="card.range" class="range" data-testid="weather-range">
          {{ card.range }}
        </div>
        <div v-if="card.wind" class="range" data-testid="weather-wind">
          {{ card.wind }}
        </div>
      </div>
    </div>

    <div v-if="card.days.length" class="days" data-testid="weather-forecast">
      <div v-for="day in card.days" :key="day.date" class="day" data-testid="weather-forecast-day">
        <span class="short">{{ day.short }}</span>
        <AppIcon v-if="day.icon" class="icon" :icon="day.icon" :size="34" />
        <span class="high-low">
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
  flex-direction: column;
  gap: 28px;
  padding: 36px 40px;
  border-radius: var(--classic-card-radius);
  background: var(--surface);
}

/* No taller than the temperature: the lists beside it are fitted to that (`agendaCardHeight`). A third line of words uses the card's padding. */
.now {
  display: flex;
  align-items: center;
  gap: 28px;
  max-height: 108px;
}

.icon {
  flex: none;
  color: var(--accent);
}

.temperature {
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
}

.range {
  color: var(--muted);
  font-size: 24px;
  font-weight: 600;
}

.days {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.day {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  font-size: 24px;
}

.short {
  width: 52px;
  font-weight: 700;
}

.high-low {
  font-weight: 600;
  white-space: nowrap;
}

.low {
  color: var(--muted);
}
</style>
