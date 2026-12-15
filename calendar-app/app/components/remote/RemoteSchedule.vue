<script setup lang="ts">
import { CalendarClock, ChevronDown, Moon, Pause, Play, SkipForward } from 'lucide-vue-next'
import type { CommandInput, ScheduleRun, ScheduleUntil } from '../../../shared/display'
import type { CustomLayout } from '../../../shared/layouts'
import type { OverrideDays, Schedule } from '../../../shared/schedules'
import { REMOTE_PAUSE_MINUTES, remoteScheduleStatus, scheduleUntilChoices, scheduleUntilLabel } from '~/utils/remoteSchedule'

// The Schedule section (docs/schedules-plan.md §1, PR P.5): what the
// display's schedule is doing ("Month, 3 min left, then Agenda"), Pause (for
// 30 minutes, or until the next entry), Resume while it is paused, Next step,
// and the picker of the library's schedules. Every button is a command; the
// state that comes back is what the section shows. The section is there once
// the library has a schedule, or when the display runs one.

const props = defineProps<{
  /** `schedule` in the display's state: the run, or null with none. */
  run: ScheduleRun | null
  /** The schedule library, or null until it has been read. */
  schedules: readonly Schedule[] | null
  /** The custom layouts, to name a custom step. */
  layouts: readonly Pick<CustomLayout, 'id' | 'name'>[]
  /** The dates the server resolved for the running schedule's special-day overrides (PR P.9). */
  overrideDays?: OverrideDays
  /** The scenes the library's scene steps show, to name one (PR P.10). */
  scenes?: readonly { id: string, name: string }[]
  /** `schedule_until` in the display's state: the schedule run until a time, or null. */
  scheduleUntil?: ScheduleUntil | null
  /** The display's own schedule (its preference): an id, null for none, undefined while not known. */
  ownSchedule?: string | null
  timeZone: string
  /** Sends a command; true if the wall accepted it. */
  send: (command: CommandInput) => Promise<boolean>
}>()

const emit = defineEmits<{
  /** A `set_schedule` without `until` was accepted: the display's own schedule is now this. */
  ownSchedule: [schedule: string | null]
}>()

// Counts the minutes down between the server's messages.
const now = useNow(15_000)

const schedule = computed(() => props.run ? props.schedules?.find(candidate => candidate.id === props.run!.id) ?? null : null)
const status = computed(() => remoteScheduleStatus(props.run, schedule.value, props.timeZone, now.value, props.layouts, props.overrideDays, props.scenes))

/** The picker's choices: None, and the library by name. A run whose schedule has left the library keeps its id, so the picker still says what runs. */
const options = computed(() => {
  const list = (props.schedules ?? []).map(candidate => ({ value: candidate.id, label: candidate.name }))
  if (props.run && !list.some(option => option.value === props.run!.id)) list.push({ value: props.run.id, label: props.schedules ? 'Deleted schedule' : props.run.id })
  return [{ value: '', label: 'No schedule' }, ...list]
})

const busy = ref<string | null>(null)

async function act(key: string, command: CommandInput) {
  if (busy.value) return
  busy.value = key
  try {
    const accepted = await props.send(command)
    if (accepted && command.type === 'set_schedule' && command.until === undefined) emit('ownSchedule', command.schedule)
  } finally {
    busy.value = null
  }
}

/** The For picker: From now on, and the end of a day. */
const untilChoices = computed(() => scheduleUntilChoices(now.value, props.timeZone))
const untilTime = computed(() => props.scheduleUntil ? new Date(props.scheduleUntil.until) : null)
/** The instant the picker shows: a choice's, or the one the server holds, which gets an option of its own. */
const untilValue = computed(() => {
  if (!props.scheduleUntil || !untilTime.value) return ''
  return untilChoices.value.find(choice => new Date(choice.value).getTime() === untilTime.value!.getTime())?.value ?? props.scheduleUntil.until
})
const untilOptions = computed(() => {
  const list = [{ value: '', label: 'From now on' }, ...untilChoices.value]
  if (untilValue.value !== '' && !list.some(option => option.value === untilValue.value)) {
    const text = scheduleUntilLabel(untilTime.value!, props.timeZone, now.value)
    list.push({ value: untilValue.value, label: text.charAt(0).toUpperCase() + text.slice(1) })
  }
  return list
})

const ownName = computed(() => {
  if (props.ownSchedule === undefined) return null
  if (props.ownSchedule === null) return 'no schedule'
  return props.schedules?.find(candidate => candidate.id === props.ownSchedule)?.name ?? null
})
const untilHint = computed(() => {
  if (!untilTime.value) return ''
  const text = scheduleUntilLabel(untilTime.value, props.timeZone, now.value)
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}, then back to ${ownName.value ?? 'its own schedule'}`
})

function pick(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  const until = untilValue.value !== '' && untilTime.value && untilTime.value.getTime() > now.value.getTime() ? untilValue.value : undefined
  void act('pick', { type: 'set_schedule', schedule: value === '' ? null : value, ...(value !== '' && until ? { until } : {}) })
}

function pickUntil(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  void act('until', { type: 'set_schedule', schedule: props.run?.id ?? null, ...(value === '' ? {} : { until: value }) })
}

function backToOwn() {
  if (props.ownSchedule === undefined) return
  void act('until-end', { type: 'set_schedule', schedule: props.ownSchedule })
}
</script>

<template>
  <section aria-labelledby="schedule-title" data-testid="schedule-section">
    <h2 id="schedule-title" class="label">
      Schedule
    </h2>
    <div class="card schedule">
      <div v-if="run" class="now" data-testid="schedule-status">
        <span class="power" :class="{ off: status?.paused || status?.title === 'Between entries', live: status && !status.paused && status.title !== 'Between entries' }">
          <AppIcon :icon="status?.paused === 'night' ? Moon : status?.paused ? Pause : CalendarClock" :size="24" />
        </span>
        <div class="text">
          <p class="title" data-testid="schedule-title">
            {{ status?.title ?? 'Starting…' }}
          </p>
          <p v-if="status?.override" class="hint" data-testid="schedule-override">
            {{ status.override }}
          </p>
          <p v-if="status?.detail" class="hint" data-testid="schedule-detail">
            {{ status.detail }}
          </p>
        </div>
      </div>

      <div v-if="run && status" class="actions">
        <template v-if="status.paused">
          <button type="button" class="button primary" :disabled="busy !== null" data-testid="schedule-resume" @click="act('resume', { type: 'resume_schedule' })">
            <AppIcon :icon="Play" :size="20" />
            Resume
          </button>
        </template>
        <template v-else>
          <button type="button" class="button" :disabled="busy !== null || !status.canPause" data-testid="schedule-pause" @click="act('pause', { type: 'pause_schedule', minutes: REMOTE_PAUSE_MINUTES })">
            <AppIcon :icon="Pause" :size="20" />
            Pause {{ REMOTE_PAUSE_MINUTES }} min
          </button>
          <button type="button" class="button" :disabled="busy !== null || !status.canPause" data-testid="schedule-pause-entry" @click="act('pause-entry', { type: 'pause_schedule', minutes: null })">
            Until next entry
          </button>
        </template>
        <button type="button" class="button next" :disabled="busy !== null || !status.canNext" data-testid="schedule-next" @click="act('next', { type: 'next_step' })">
          <AppIcon :icon="SkipForward" :size="20" />
          Next step
        </button>
      </div>

      <label class="picker">
        <span class="picker-label">Runs</span>
        <span class="select">
          <select :value="run?.id ?? ''" :disabled="busy !== null" aria-label="Schedule" data-testid="schedule-select" @change="pick">
            <option v-for="option in options" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
          <AppIcon class="caret" :icon="ChevronDown" :size="22" />
        </span>
      </label>
      <label class="picker">
        <span class="picker-label">For</span>
        <span class="select">
          <select :value="untilValue" :disabled="busy !== null || !run" aria-label="For how long" data-testid="schedule-until-select" @change="pickUntil">
            <option v-for="option in untilOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
          <AppIcon class="caret" :icon="ChevronDown" :size="22" />
        </span>
      </label>
      <template v-if="scheduleUntil">
        <p class="hint none" data-testid="schedule-until">
          {{ untilHint }}
        </p>
        <button v-if="ownSchedule !== undefined" type="button" class="button back" :disabled="busy !== null" data-testid="schedule-until-end" @click="backToOwn">
          {{ ownSchedule === null ? 'Back to no schedule' : ownName ? `Back to ${ownName}` : 'Back to its own schedule' }}
        </button>
      </template>
      <p v-if="!run" class="hint none" data-testid="schedule-none">
        Without a schedule the wall stays on whatever you choose.
      </p>
    </div>
  </section>
</template>

<style scoped src="../../assets/remote-base.css"></style>

<style scoped>
.schedule {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
}

.now {
  display: flex;
  align-items: center;
  gap: 14px;
}

.text {
  min-width: 0;
}

.title {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
}

.actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.actions .button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 0 12px;
  white-space: nowrap;
}

/* Resume and Next step share the row; Pause and its "until" partner take it, and Next step goes under them. */
.actions .next {
  grid-column: 1 / -1;
}

.actions .primary + .next {
  grid-column: auto;
}

.picker {
  display: flex;
  align-items: center;
  gap: 12px;
}

.picker-label {
  flex: none;
  min-width: 3.2em;
  color: var(--muted);
  font-size: 16px;
  font-weight: 700;
}

.back {
  padding: 0 12px;
}

.none {
  margin: 0;
}
</style>
