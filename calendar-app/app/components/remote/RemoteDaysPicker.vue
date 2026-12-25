<script setup lang="ts">
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-vue-next'
import { DAYS_STEPS } from '../../../shared/display'
import type { DaysStep } from '../../../shared/display'
import { daysShownLabel } from '~/utils/remote'

// The "Days shown" section, for the agenda or a layout with an agenda or a day
// grid: step the day they count from back or forward by a day, a week or a month, pick one from a date
// picker, or go back to today. A grid's own start (today, or the start of the
// week) still applies to the day picked. A tap is only a request (`step`, `pick`);
// the page sends the command.

const props = defineProps<{
  /** The day on the wall counts from: the pinned one, else today. */
  value: string
  today: string
  /** The earliest and the latest day the wall may count from. */
  min: string
  max: string
  /** Whether a day is pinned, and so there is a way back to today. */
  pinned: boolean
  /** Whether the wall shows whole months from the day, so an arrow starts out moving by a month. */
  months?: boolean
}>()

const emit = defineEmits<{
  step: [to: 'prev' | 'next' | 'current', by: DaysStep]
  pick: [date: string]
}>()

const STEP_LABELS: Record<DaysStep, string> = { day: 'Day', week: 'Week', month: 'Month' }

/** What an arrow moves by. The phone keeps it while the page is open. */
const by = ref<DaysStep>(props.months ? 'month' : 'day')
watch(() => props.months, (months) => {
  by.value = months ? 'month' : 'day'
})

const label = computed(() => daysShownLabel(props.value, props.today))

function pick(event: Event) {
  const date = (event.target as HTMLInputElement).value
  if (date) emit('pick', date)
}

/** A tap anywhere on the pill opens the date picker, where the browser can. */
function openPicker(event: Event) {
  const input = event.target as HTMLInputElement & { showPicker?: () => void }
  try {
    input.showPicker?.()
  } catch {
    // Not from a user gesture, or not supported: the browser's own handling stays.
  }
}
</script>

<template>
  <section aria-labelledby="days-title" data-testid="days-picker">
    <h2 id="days-title" class="label">
      Days shown
    </h2>
    <div class="card picker">
      <div class="picker-row">
        <button
          type="button"
          class="arrow"
          :aria-label="`Back a ${by}`"
          :disabled="value <= min"
          data-testid="days-prev"
          @click="emit('step', 'prev', by)"
        >
          <AppIcon :icon="ChevronLeft" :size="26" />
        </button>
        <label class="date">
          <span class="date-text" data-testid="days-label">From {{ label }}</span>
          <AppIcon class="calendar-icon" :icon="CalendarDays" :size="20" />
          <input
            type="date"
            :value="value"
            :min="min"
            :max="max"
            aria-label="Start the days from"
            data-testid="days-date"
            @click="openPicker"
            @change="pick"
          >
        </label>
        <button
          type="button"
          class="arrow"
          :aria-label="`Forward a ${by}`"
          :disabled="value >= max"
          data-testid="days-next"
          @click="emit('step', 'next', by)"
        >
          <AppIcon :icon="ChevronRight" :size="26" />
        </button>
      </div>
      <div class="segments" role="group" aria-label="Step by">
        <button
          v-for="step in DAYS_STEPS"
          :key="step"
          type="button"
          class="segment"
          :class="{ active: by === step }"
          :aria-pressed="by === step"
          :data-testid="`days-by-${step}`"
          @click="by = step"
        >
          {{ STEP_LABELS[step] }}
        </button>
      </div>
      <button
        v-if="pinned"
        type="button"
        class="link"
        data-testid="days-current"
        @click="emit('step', 'current', by)"
      >
        Back to today
      </button>
    </div>
  </section>
</template>

<style scoped src="../../assets/remote-base.css"></style>

<style scoped>
.picker {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  padding: 14px;
}

.picker-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.arrow {
  display: grid;
  flex: none;
  place-items: center;
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: var(--bg);
  color: var(--text);
}

.arrow:disabled {
  opacity: 0.35;
}

/* The same pill as the month's and the week's lists, with the browser's date picker laid invisibly over it. */
.date {
  position: relative;
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  min-width: 0;
  height: 48px;
  padding: 0 40px 0 20px;
  border: 2px solid var(--line);
  border-radius: 999px;
  background: var(--bg);
  font-size: 17px;
  font-weight: 700;
}

.date-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.calendar-icon {
  position: absolute;
  top: 12px;
  right: 14px;
  color: var(--muted);
  pointer-events: none;
}

.date input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}

.date:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.segments {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 4px;
  padding: 4px;
  border-radius: 999px;
  background: var(--bg);
}

.segment {
  min-height: 44px;
  border-radius: 999px;
  font-size: 16px;
  font-weight: 700;
  transition: background 0.2s ease, color 0.2s ease;
}

.segment.active {
  background: var(--accent);
  color: var(--on-accent);
}
</style>
