<script setup lang="ts">
import { ArrowDown, ArrowUp, ChevronDown, EyeOff, Plus, Trash2, X } from 'lucide-vue-next'
import type { CustomLayout } from '../../../shared/layouts'
import { MAX_OVERRIDE_ENTRIES, MAX_OVERRIDES } from '../../../shared/schedules'
import type { Override, OverrideDates, OverrideDays, OverrideEntry, OverrideMode, ScheduleStep } from '../../../shared/schedules'
import { todayIn } from '../../../shared/dates'
import type { PhotoFeedChoice } from '../../../shared/settings'
import { moveScheduleItem, newScheduleStep, normaliseClockTime, runsPastMidnight } from '~/utils/scheduleEditor'
import {
  OVERRIDE_DATE_KINDS,
  OVERRIDE_MODE_LABELS,
  OVERRIDE_MONTH_NAMES,
  newOverride,
  newOverrideEntry,
  overrideDatesLabel,
  overrideDatesOfKind,
  overrideEntryAllDay,
  overrideEntryLabel,
  scheduleOverrideReach,
  upcomingOverrideDays,
} from '~/utils/scheduleOverrides'
import type { OverrideFollowables } from '~/utils/scheduleOverrides'
import PlaylistSteps from './PlaylistSteps.vue'

// A schedule's date overrides (docs/schedules-plan.md §1, PR P.9): the days
// the week shouldn't apply. The list is the priority order, top first, moved
// with buttons; each override has a name, its days (one date, a range, a date
// every year, or the days of a special day or scene), how it applies (replace
// the day, or on top) and its own entries, each all day or a window, with a
// playlist or Screen off. Above the list, the next two weeks' days that an
// override changes; an override a higher one hides completely is marked. The
// schedule editor owns the form and the checks.

const props = withDefaults(defineProps<{
  overrides: readonly Override[]
  /** The parent's messages at a path (`overrides.0.name`, …). */
  errorsAt: (path: string) => string[]
  /** The special days and scenes an override can follow, or null until they have been read. */
  followables?: OverrideFollowables | null
  /** The dates each special-day override covers, by override id. */
  overrideDays?: OverrideDays
  layouts?: readonly Pick<CustomLayout, 'id' | 'name'>[]
  photoFeeds?: readonly PhotoFeedChoice[] | null
  /** The time zone the schedule runs in. Null leaves the upcoming days and the hidden marks out. */
  timeZone?: string | null
}>(), { followables: null, overrideDays: () => ({}), layouts: () => [], photoFeeds: null, timeZone: null })

const emit = defineEmits<{
  'update:overrides': [overrides: Override[]]
}>()

const id = useId()
const now = useNow(60_000)
const today = computed(() => props.timeZone ? todayIn(now.value, props.timeZone) : new Date().toISOString().slice(0, 10))
const followables = computed<OverrideFollowables>(() => props.followables ?? { specialDays: [], scenes: [] })
/** The scenes a scene step can show, or null until known. */
const stepScenes = computed(() => props.followables?.scenes ?? null)

const reach = computed(() => props.timeZone ? scheduleOverrideReach(props.overrides as Override[], props.overrideDays, props.timeZone, now.value) : null)
const upcoming = computed(() => props.timeZone && props.overrides.length > 0 ? upcomingOverrideDays(props.overrides as Override[], props.overrideDays, props.timeZone, now.value, props.layouts, 14, props.followables?.scenes ?? []) : null)

function setOverrides(overrides: Override[]) {
  emit('update:overrides', overrides)
}

function update(index: number, change: (override: Override) => Override) {
  setOverrides(props.overrides.map((override, at) => at === index ? change(override) : override))
}

function add() {
  if (props.overrides.length >= MAX_OVERRIDES) return
  setOverrides([...props.overrides, newOverride(props.overrides, today.value)])
  void nextTick(() => {
    const card = document.getElementById(`${id}-override-${props.overrides.length - 1}`)
    card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    card?.querySelector('input')?.focus({ preventScroll: true })
  })
}

const remove = (index: number) => setOverrides(props.overrides.filter((_, at) => at !== index))
const move = (index: number, delta: -1 | 1) => setOverrides(moveScheduleItem(props.overrides, index, delta))
const setName = (index: number, name: string) => update(index, override => ({ ...override, name }))
const setMode = (index: number, mode: OverrideMode) => update(index, override => ({ ...override, mode }))
const setDates = (index: number, dates: OverrideDates) => update(index, override => ({ ...override, dates }))

function pickKind(index: number, type: string) {
  setDates(index, overrideDatesOfKind(props.overrides[index]!.dates, type as OverrideDates['type'], today.value, followables.value))
}

/** The special-day choice's value: `day:<id>` or `scene:<id>`. */
function followValue(dates: OverrideDates): string {
  if (dates.type !== 'special_day') return ''
  return dates.special_day !== undefined ? `day:${dates.special_day}` : `scene:${dates.scene}`
}

function pickFollow(index: number, value: string) {
  const [kind, ...rest] = value.split(':')
  const target = rest.join(':')
  setDates(index, kind === 'scene' ? { type: 'special_day', scene: target } : { type: 'special_day', special_day: target })
}

/** Whether the special-day choice names something that has gone (or nothing yet), so the select can say so. */
function followMissing(dates: OverrideDates): boolean {
  if (dates.type !== 'special_day' || props.followables === null) return false
  if (dates.special_day !== undefined) return !followables.value.specialDays.some(day => day.id === dates.special_day)
  return !followables.value.scenes.some(scene => scene.id === dates.scene)
}

function setYearly(index: number, part: 'month' | 'day', value: string) {
  const dates = props.overrides[index]!.dates
  if (dates.type !== 'yearly') return
  setDates(index, { ...dates, [part]: Math.round(Number(value) || 0) })
}

// Entries

function updateEntry(index: number, entryIndex: number, change: (entry: OverrideEntry) => OverrideEntry) {
  update(index, override => ({ ...override, entries: override.entries.map((entry, at) => at === entryIndex ? change(entry) : entry) }))
}

function addEntry(index: number) {
  update(index, override => override.entries.length >= MAX_OVERRIDE_ENTRIES ? override : { ...override, entries: [...override.entries, { ...newOverrideEntry(), from: '07:00', to: '09:00' }] })
}

const removeEntry = (index: number, entryIndex: number) => update(index, override => ({ ...override, entries: override.entries.filter((_, at) => at !== entryIndex) }))
const setTime = (index: number, entryIndex: number, which: 'from' | 'to', value: string) => updateEntry(index, entryIndex, entry => ({ ...entry, [which]: value }))

/** All day is `00:00` to `00:00`; turning it off starts from a window of the daytime. */
function toggleAllDay(index: number, entryIndex: number) {
  updateEntry(index, entryIndex, entry => overrideEntryAllDay(entry) ? { ...entry, from: '07:00', to: '22:00' } : { ...entry, from: '00:00', to: '00:00' })
}

function setKind(index: number, entryIndex: number, kind: 'playlist' | 'screen_off') {
  updateEntry(index, entryIndex, (entry) => {
    if (entry.action.type === kind) return entry
    return { ...entry, action: kind === 'playlist' ? { type: 'playlist', steps: [newScheduleStep()] } : { type: 'screen_off', wake_on_presence: false } }
  })
}

function toggleWake(index: number, entryIndex: number) {
  updateEntry(index, entryIndex, entry => entry.action.type === 'screen_off' ? { ...entry, action: { ...entry.action, wake_on_presence: !entry.action.wake_on_presence } } : entry)
}

function setSteps(index: number, entryIndex: number, steps: ScheduleStep[]) {
  updateEntry(index, entryIndex, entry => entry.action.type === 'playlist' ? { ...entry, action: { ...entry.action, steps } } : entry)
}

const titleOf = (override: Override, index: number) => override.name.trim() || `Override ${index + 1}`

const modeHints: Record<OverrideMode, string> = {
  replace_day: 'On its days the week\'s entries are left out, and only these run. A week entry that starts the day before still runs to its end.',
  on_top: 'These run where they cover the time, and the week carries on around them.',
}
</script>

<template>
  <SettingsCard class="overrides-head" data-testid="schedule-overrides">
    <h2 :id="`${id}-title`" class="section-title">
      Date overrides
    </h2>
    <p class="sd-hint">
      For the days the week shouldn't apply, such as Christmas Day or a holiday. The list is the priority order: where two cover the same time, the higher one wins.
    </p>
    <div v-if="upcoming" class="upcoming" data-testid="override-upcoming">
      <h3 class="upcoming-title">
        The next two weeks
      </h3>
      <ul v-if="upcoming.length > 0" class="upcoming-list">
        <li v-for="day in upcoming" :key="day.date" class="upcoming-day" data-testid="override-upcoming-day">
          <span class="upcoming-date">{{ day.label }}</span>
          <span v-for="line in day.lines" :key="line" class="upcoming-line">{{ line }}</span>
        </li>
      </ul>
      <p v-else class="sd-hint" data-testid="override-upcoming-none">
        No override changes these days: the week runs as it is.
      </p>
    </div>
    <p v-for="message in errorsAt('overrides')" :key="message" class="sd-error">
      {{ message }}
    </p>
  </SettingsCard>

  <SettingsCard
    v-for="(override, index) in overrides"
    :id="`${id}-override-${index}`"
    :key="override.id"
    class="override"
    :aria-labelledby="`${id}-override-${index}-title`"
    :data-override="index"
    data-testid="schedule-override-card"
  >
    <div class="head">
      <h3 :id="`${id}-override-${index}-title`" class="title">
        <span class="number" :class="override.mode">{{ index + 1 }}</span>
        <span>
          {{ titleOf(override, index) }}
          <span class="summary">{{ overrideDatesLabel(override.dates, followables) }} · {{ OVERRIDE_MODE_LABELS[override.mode] }}</span>
        </span>
      </h3>
      <div class="head-buttons">
        <button type="button" class="icon" :aria-label="`Move ${titleOf(override, index)} up`" title="Higher priority" :disabled="index === 0" data-testid="override-up" @click="move(index, -1)">
          <AppIcon :icon="ArrowUp" :size="20" />
        </button>
        <button type="button" class="icon" :aria-label="`Move ${titleOf(override, index)} down`" title="Lower priority" :disabled="index === overrides.length - 1" data-testid="override-down" @click="move(index, 1)">
          <AppIcon :icon="ArrowDown" :size="20" />
        </button>
        <button type="button" class="icon" :aria-label="`Remove ${titleOf(override, index)}`" title="Remove override" data-testid="override-remove" @click="remove(index)">
          <AppIcon :icon="Trash2" :size="20" />
        </button>
      </div>
    </div>

    <p v-if="reach?.[index]?.hidden" class="hidden-note" data-testid="override-hidden">
      <AppIcon :icon="EyeOff" :size="20" />
      <span>Hidden by a higher one: {{ reach[index]!.hiddenBy.join(', ') }} {{ reach[index]!.hiddenBy.length === 1 ? 'covers' : 'cover' }} every day of this, so it never shows. Move it up to let it run.</span>
    </p>
    <p v-else-if="reach?.[index]?.days === 0" class="sd-hint" data-testid="override-no-days">
      None of its days fall in the next year.
    </p>

    <div class="sd-field">
      <label :for="`${id}-override-${index}-name`" class="sd-label">Name</label>
      <input
        :id="`${id}-override-${index}-name`"
        :value="override.name"
        class="sd-input"
        type="text"
        autocomplete="off"
        placeholder="Christmas Day"
        data-testid="override-name"
        @input="setName(index, ($event.target as HTMLInputElement).value)"
      >
      <p v-for="message in errorsAt(`overrides.${index}.name`)" :key="message" class="sd-error" data-testid="override-name-error">
        {{ message }}
      </p>
    </div>

    <div class="sd-field">
      <label :for="`${id}-override-${index}-kind`" class="sd-label">Days</label>
      <div class="days-row">
        <span class="sd-select kind">
          <select :id="`${id}-override-${index}-kind`" :value="override.dates.type" class="sd-input" data-testid="override-dates-kind" @change="pickKind(index, ($event.target as HTMLSelectElement).value)">
            <option v-for="kind in OVERRIDE_DATE_KINDS" :key="kind.type" :value="kind.type">{{ kind.label }}</option>
          </select>
          <AppIcon :icon="ChevronDown" :size="20" />
        </span>

        <template v-if="override.dates.type === 'yearly'">
          <input :value="override.dates.day" class="sd-input day-input" type="number" min="1" max="31" inputmode="numeric" :aria-label="`Day of the month, ${titleOf(override, index)}`" data-testid="override-day" @change="setYearly(index, 'day', ($event.target as HTMLInputElement).value)">
          <span class="sd-select month">
            <select :value="override.dates.month" class="sd-input" :aria-label="`Month, ${titleOf(override, index)}`" data-testid="override-month" @change="setYearly(index, 'month', ($event.target as HTMLSelectElement).value)">
              <option v-for="(month, monthIndex) in OVERRIDE_MONTH_NAMES" :key="month" :value="monthIndex + 1">{{ month }}</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </template>
        <input v-else-if="override.dates.type === 'date'" :value="override.dates.date" class="sd-input date" type="date" :aria-label="`Date, ${titleOf(override, index)}`" data-testid="override-date" @change="setDates(index, { type: 'date', date: ($event.target as HTMLInputElement).value })">
        <template v-else-if="override.dates.type === 'range'">
          <input :value="override.dates.from" class="sd-input date" type="date" :aria-label="`First day, ${titleOf(override, index)}`" data-testid="override-range-from" @change="setDates(index, { ...override.dates, from: ($event.target as HTMLInputElement).value } as OverrideDates)">
          <span class="unit">to</span>
          <input :value="override.dates.to" class="sd-input date" type="date" :aria-label="`Last day, ${titleOf(override, index)}`" data-testid="override-range-to" @change="setDates(index, { ...override.dates, to: ($event.target as HTMLInputElement).value } as OverrideDates)">
        </template>
        <span v-else class="sd-select follow">
          <select :value="followValue(override.dates)" class="sd-input" :aria-label="`Special day or scene, ${titleOf(override, index)}`" data-testid="override-special" @change="pickFollow(index, ($event.target as HTMLSelectElement).value)">
            <option v-if="followMissing(override.dates) || followValue(override.dates) === 'day:'" :value="followValue(override.dates)" disabled>
              {{ followValue(override.dates) === 'day:' ? 'Pick a special day' : 'Deleted' }}
            </option>
            <optgroup v-if="followables.specialDays.length > 0" label="Special days">
              <option v-for="day in followables.specialDays" :key="day.id" :value="`day:${day.id}`">{{ day.name }}</option>
            </optgroup>
            <optgroup v-if="followables.scenes.length > 0" label="Every special day with the scene">
              <option v-for="scene in followables.scenes" :key="scene.id" :value="`scene:${scene.id}`">{{ scene.name }}</option>
            </optgroup>
          </select>
          <AppIcon :icon="ChevronDown" :size="20" />
        </span>
      </div>
      <p v-if="override.dates.type === 'yearly' && override.dates.month === 2 && override.dates.day === 29" class="sd-hint">
        In a year without 29 February it falls on the 28th.
      </p>
      <p v-for="message in errorsAt(`overrides.${index}.dates`)" :key="message" class="sd-error" data-testid="override-dates-error">
        {{ message }}
      </p>
    </div>

    <div class="sd-field">
      <span :id="`${id}-override-${index}-mode`" class="sd-label">How it applies</span>
      <div class="switch" role="group" :aria-labelledby="`${id}-override-${index}-mode`">
        <button v-for="mode in (['replace_day', 'on_top'] as const)" :key="mode" type="button" class="seg" :aria-pressed="override.mode === mode" :data-testid="`override-mode-${mode}`" @click="setMode(index, mode)">
          {{ OVERRIDE_MODE_LABELS[mode] }}
        </button>
      </div>
      <p class="sd-hint">
        {{ modeHints[override.mode] }}
      </p>
    </div>

    <div
      v-for="(entry, entryIndex) in override.entries"
      :key="entryIndex"
      class="override-entry"
      :data-entry="entryIndex"
      data-testid="override-entry"
    >
      <div class="entry-head">
        <h4 class="entry-title">
          {{ overrideEntryLabel(entry) }}
        </h4>
        <button type="button" class="icon" :aria-label="`Remove entry ${entryIndex + 1} of ${titleOf(override, index)}`" title="Remove entry" :disabled="override.entries.length === 1" data-testid="override-entry-remove" @click="removeEntry(index, entryIndex)">
          <AppIcon :icon="X" :size="20" />
        </button>
      </div>
      <p v-for="message in errorsAt(`overrides.${index}.entries.${entryIndex}`)" :key="message" class="sd-error" data-testid="override-entry-error">
        {{ message }}
      </p>

      <button type="button" class="sd-switch" role="switch" :aria-checked="overrideEntryAllDay(entry)" data-testid="override-all-day" @click="toggleAllDay(index, entryIndex)">
        <span class="track" aria-hidden="true"><span class="knob" /></span>
        <span>All day</span>
      </button>

      <template v-if="!overrideEntryAllDay(entry)">
        <div class="times">
          <div class="sd-field">
            <label :for="`${id}-override-${index}-${entryIndex}-from`" class="sd-label">From</label>
            <input :id="`${id}-override-${index}-${entryIndex}-from`" :value="entry.from" class="sd-input" type="text" inputmode="numeric" autocomplete="off" maxlength="5" placeholder="HH:MM" data-testid="override-entry-from" @change="setTime(index, entryIndex, 'from', normaliseClockTime(($event.target as HTMLInputElement).value))">
          </div>
          <div class="sd-field">
            <label :for="`${id}-override-${index}-${entryIndex}-to`" class="sd-label">To</label>
            <input :id="`${id}-override-${index}-${entryIndex}-to`" :value="entry.to" class="sd-input" type="text" inputmode="numeric" autocomplete="off" maxlength="5" placeholder="HH:MM" data-testid="override-entry-to" @change="setTime(index, entryIndex, 'to', normaliseClockTime(($event.target as HTMLInputElement).value))">
          </div>
        </div>
        <p v-if="runsPastMidnight(entry)" class="sd-hint">
          Ends at {{ entry.to }} the next day.
        </p>
      </template>
      <p v-for="message in errorsAt(`overrides.${index}.entries.${entryIndex}.to`)" :key="message" class="sd-error" data-testid="override-time-error">
        {{ message }}
      </p>

      <div class="switch" role="group" :aria-label="`What entry ${entryIndex + 1} of ${titleOf(override, index)} does`">
        <button type="button" class="seg" :aria-pressed="entry.action.type === 'playlist'" data-testid="override-kind-playlist" @click="setKind(index, entryIndex, 'playlist')">
          Playlist
        </button>
        <button type="button" class="seg" :aria-pressed="entry.action.type === 'screen_off'" data-testid="override-kind-screen_off" @click="setKind(index, entryIndex, 'screen_off')">
          Screen off
        </button>
      </div>

      <PlaylistSteps
        v-if="entry.action.type === 'playlist'"
        :steps="entry.action.steps"
        :owner="`${titleOf(override, index)} entry ${entryIndex + 1}`"
        :path="`overrides.${index}.entries.${entryIndex}`"
        :errors-at="errorsAt"
        :layouts="layouts"
        :photo-feeds="photoFeeds"
        :scenes="stepScenes"
        @update:steps="setSteps(index, entryIndex, $event)"
      />
      <button v-else type="button" class="sd-switch" role="switch" :aria-checked="entry.action.wake_on_presence" data-testid="override-wake" @click="toggleWake(index, entryIndex)">
        <span class="track" aria-hidden="true"><span class="knob" /></span>
        <span>Wake the screen if someone's there</span>
      </button>
    </div>
    <p v-for="message in errorsAt(`overrides.${index}.entries`)" :key="message" class="sd-error">
      {{ message }}
    </p>

    <SettingsPillButton class="compact add" :disabled="override.entries.length >= MAX_OVERRIDE_ENTRIES" data-testid="add-override-entry" @click="addEntry(index)">
      <AppIcon :icon="Plus" :size="20" />
      Add an entry
    </SettingsPillButton>
  </SettingsCard>

  <SettingsPillButton class="add-override" :disabled="overrides.length >= MAX_OVERRIDES" data-testid="add-override" @click="add">
    <AppIcon :icon="Plus" :size="20" />
    Add an override
  </SettingsPillButton>
</template>

<style scoped>
.section-title {
  margin: 0;
  font-size: 20px;
  font-weight: 800;
}

.upcoming {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.upcoming-title {
  margin: 0;
  font-size: 16px;
  font-weight: 800;
}

.upcoming-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.upcoming-day {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 14px;
  border-radius: 16px;
  background: var(--bg);
}

.upcoming-date {
  font-size: 15px;
  line-height: 1.4;
  font-weight: 800;
}

.upcoming-line {
  color: var(--muted);
  font-size: 14px;
  /* Set, not `normal`: the → between steps can come from a fallback font, whose metrics would otherwise change the line's height from one machine to another. */
  line-height: 1.4;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.head,
.entry-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.head-buttons {
  display: flex;
  gap: 6px;
}

.title {
  display: flex;
  flex: 1 1 200px;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.summary {
  display: block;
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
}

.number {
  display: grid;
  flex: none;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  font-size: 15px;
  font-weight: 800;
}

.number.replace_day {
  background: var(--accent);
  color: var(--on-accent);
}

.number.on_top {
  background: var(--panel);
  color: var(--panel-text);
}

.hidden-note {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin: 0;
  padding: 10px 14px;
  border-radius: 16px;
  background: var(--bg);
  color: var(--accent-ink);
  font-size: 15px;
  font-weight: 700;
}

.days-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.days-row .kind {
  flex: 1 1 220px;
  max-width: 320px;
}

.days-row .month {
  flex: 1 1 160px;
  max-width: 220px;
}

.days-row .follow {
  flex: 1 1 240px;
  max-width: 360px;
}

.date {
  flex: 0 1 190px;
  min-width: 0;
}

input.day-input {
  width: 5.2em;
  padding: 0 10px;
  text-align: right;
}

.unit {
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

.override-entry {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  border: 2px solid var(--line);
  border-radius: 24px;
}

.entry-title {
  margin: 0;
  font-size: 16px;
  font-weight: 800;
}

.times {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  max-width: 420px;
}

.switch {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  max-width: 420px;
  padding: 4px;
  border-radius: var(--radius-pill);
  background: var(--bg);
}

.seg {
  min-height: 44px;
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: var(--muted);
  font: inherit;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}

.seg[aria-pressed='true'] {
  background: var(--accent);
  color: var(--on-accent);
}

.icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 2px solid var(--line);
  border-radius: 50%;
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
  touch-action: manipulation;
}

.icon:disabled {
  opacity: 0.4;
  cursor: default;
}

.seg:focus-visible,
.icon:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
}

.compact {
  padding: 0 14px;
  gap: 6px;
}

.add,
.add-override {
  align-self: flex-start;
}

/* On a phone the entries sit flat in the card, divided by a rule, so a playlist's steps get the card's whole width; the buttons go under the title. */
@media (max-width: 560px) {
  .head {
    flex-wrap: wrap;
  }

  .override-entry {
    padding: 16px 0 0;
    border: 0;
    border-top: 2px solid var(--line);
    border-radius: 0;
  }
}
</style>
