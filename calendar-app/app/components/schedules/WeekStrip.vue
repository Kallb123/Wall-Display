<script setup lang="ts">
import { WEEKDAYS } from '../../../shared/schedule-windows'
import type { ScheduleEntry } from '../../../shared/schedules'
import { SCHEDULE_DAY_LABELS, scheduleEntryLabel, weekStripBars } from '~/utils/scheduleEditor'

// The week strip (docs/schedules-plan.md §1): seven rows, Monday first, with
// each entry's windows drawn as bars on a 24-hour track. A playlist is the
// accent, a screen-off is the panel's dark, and an entry that overlaps
// another is drawn in the warning colour. A window past midnight carries on
// at the start of the next day's row. The Now line marks the time in the
// schedule's time zone. Tapping a bar picks its entry, so the list below can
// scroll to it.

const props = defineProps<{
  entries: readonly ScheduleEntry[]
  /** Where now is: the row (0 for Monday) and minutes into it, or null to leave the line out. */
  now?: { day: number, minutes: number } | null
}>()

const emit = defineEmits<{
  pick: [entry: number]
}>()

const bars = computed(() => weekStripBars(props.entries))
const DAY_MINUTES = 24 * 60
const HOURS = [0, 6, 12, 18, 24]

const percent = (minutes: number) => `${(minutes / DAY_MINUTES) * 100}%`
</script>

<template>
  <div class="strip" role="group" aria-label="The week" data-testid="week-strip">
    <div class="hours" aria-hidden="true">
      <span class="day-name" />
      <span class="scale">
        <span v-for="hour in HOURS" :key="hour" class="hour" :style="{ left: percent(hour * 60) }">{{ String(hour).padStart(2, '0') }}</span>
      </span>
    </div>
    <div v-for="(weekday, day) in WEEKDAYS" :key="weekday" class="row" :data-day="weekday">
      <span class="day-name">{{ SCHEDULE_DAY_LABELS[weekday] }}</span>
      <span class="track">
        <span v-for="hour in HOURS.slice(1, -1)" :key="hour" class="tick" :style="{ left: percent(hour * 60) }" aria-hidden="true" />
        <button
          v-for="(bar, index) in bars.filter(candidate => candidate.day === day)"
          :key="index"
          type="button"
          class="bar"
          :class="[bar.kind, { clash: bar.clash, continued: bar.continued }]"
          :style="{ left: percent(bar.start), width: percent(bar.end - bar.start) }"
          :aria-label="`Entry ${bar.entry + 1}: ${scheduleEntryLabel(entries[bar.entry]!)}${bar.kind === 'screen_off' ? ', screen off' : ''}${bar.clash ? ', overlaps another' : ''}`"
          :data-entry="bar.entry"
          data-testid="strip-bar"
          @click="emit('pick', bar.entry)"
        >
          <span class="number">{{ bar.entry + 1 }}</span>
        </button>
        <span v-if="now && now.day === day" class="now" :style="{ left: percent(now.minutes) }" data-testid="strip-now">
          <span class="visually-hidden">Now</span>
        </span>
      </span>
    </div>
  </div>
</template>

<style scoped>
.strip {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.hours,
.row {
  display: grid;
  grid-template-columns: 3em minmax(0, 1fr);
  align-items: center;
  gap: 8px;
}

.scale {
  position: relative;
  height: 18px;
}

.hour {
  position: absolute;
  top: 0;
  translate: -50% 0;
  color: var(--muted);
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.hour:first-child {
  translate: 0 0;
}

.hour:last-child {
  translate: -100% 0;
}

.day-name {
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

.track {
  position: relative;
  height: 32px;
  border-radius: 10px;
  background: var(--bg);
}

.tick {
  position: absolute;
  top: 4px;
  bottom: 4px;
  width: 1px;
  background: var(--line);
}

.bar {
  position: absolute;
  top: 3px;
  bottom: 3px;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 4px;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: 8px;
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
}

.bar.playlist {
  background: var(--accent);
  color: var(--on-accent);
}

.bar.screen_off {
  background: var(--panel);
  color: var(--panel-text);
}

/* A clash wins over the kind: it is what needs fixing. */
.bar.clash {
  outline: 3px solid var(--accent-ink);
  outline-offset: -3px;
  background: repeating-linear-gradient(135deg, var(--accent-ink) 0 6px, transparent 6px 12px), var(--bg);
  color: var(--text);
}

.bar.continued {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}

.bar:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.number {
  font-size: 13px;
  font-weight: 800;
}

.now {
  position: absolute;
  top: -3px;
  bottom: -3px;
  width: 3px;
  translate: -50% 0;
  border-radius: 2px;
  background: var(--text);
  pointer-events: none;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
