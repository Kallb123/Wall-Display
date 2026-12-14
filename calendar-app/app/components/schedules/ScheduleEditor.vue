<script setup lang="ts">
import { ArrowDown, ArrowUp, ChevronDown, Copy, Plus, Trash2, X } from 'lucide-vue-next'
import { VIEWS } from '../../../shared/display'
import type { View } from '../../../shared/display'
import type { CustomLayout } from '../../../shared/layouts'
import { MAX_ENTRIES, MAX_STEPS } from '../../../shared/schedules'
import type { Schedule, ScheduleEntry, ScheduleInput, ScheduleStep } from '../../../shared/schedules'
import { WEEKDAYS } from '../../../shared/schedule-windows'
import type { Weekday } from '../../../shared/schedule-windows'
import type { PhotoFeedChoice } from '../../../shared/settings'
import { photoFeedOptions } from '~/utils/layoutEditor'
import {
  SCHEDULE_DAY_LABELS,
  SCHEDULE_DAY_PRESETS,
  durationParts,
  isDayPreset,
  moveScheduleItem,
  newScheduleEntry,
  newScheduleInput,
  newScheduleStep,
  normaliseClockTime,
  runsPastMidnight,
  sameScheduleInput,
  scheduleActionLabel,
  scheduleBody,
  scheduleEditorErrors,
  scheduleEntryLabel,
  scheduleInputOf,
  scheduleNowLine,
  stepTakesPhotoFeed,
  stepWithDuration,
  stepWithView,
  toggleScheduleDay,
  weekStripNow,
} from '~/utils/scheduleEditor'
import { listNames, viewLabel } from '~/utils/settings'
import WeekStrip from './WeekStrip.vue'
import '~/assets/special-days-form.css'

// The editor for one schedule (docs/schedules-plan.md §1, PR P.4): its name,
// the week strip with the Now line and "Right now this shows…", and the
// entries, each a window on some days that runs a playlist of steps or turns
// the screen off. Steps are moved with buttons, not dragged, as the layout
// editor's panes are. The form checks as you type and Save waits until it is
// clean. The manager above owns the requests, as it does for layouts, and says
// what the server answered through `busy` and `serverError`. Make a new
// editor (a new `key`) for each schedule shown.

const props = withDefaults(defineProps<{
  /** The schedule being edited, or null for a new one. */
  saved: Schedule | null
  /** The custom layouts, for a custom step. */
  layouts?: readonly Pick<CustomLayout, 'id' | 'name'>[]
  /** A photo source is set up, so a photo step has something to show. */
  photosConfigured?: boolean
  /** The photo feeds that are set up, for a photo step's "Photos from". Null where they are not known, which leaves the choice out. */
  photoFeeds?: readonly PhotoFeedChoice[] | null
  /** The time zone the schedule runs in (the config's), for the Now line. Null leaves the line out. */
  timeZone?: string | null
  /** The other schedules' names, so a clash is caught before saving. */
  otherNames?: readonly string[]
  /** The displays that run this schedule, by name, for the delete question. */
  runningOn?: readonly string[]
  /** The action in progress (`save`, `delete`, …), so the buttons rest. */
  busy?: string | null
  /** What the server said was wrong with the last save. */
  serverError?: string | null
}>(), { layouts: () => [], photosConfigured: true, photoFeeds: null, timeZone: null, otherNames: () => [], runningOn: () => [], busy: null, serverError: null })

const emit = defineEmits<{
  dirty: [dirty: boolean]
  save: [body: ScheduleInput]
  delete: []
  duplicate: []
}>()

const id = useId()
const draft = ref<ScheduleInput>(props.saved ? scheduleInputOf(props.saved) : newScheduleInput())
const confirmingDelete = ref(false)

const isDirty = computed(() => props.saved === null || !sameScheduleInput(draft.value, scheduleInputOf(props.saved)))
watch(isDirty, dirty => emit('dirty', dirty), { immediate: true })

const errors = computed(() => scheduleEditorErrors(draft.value, { layouts: props.layouts, photosConfigured: props.photosConfigured, otherNames: props.otherNames }))
/** The messages at exactly this path. */
const errorsAt = (path: string) => errors.value.filter(error => error.path === path).map(error => error.message)
// A new schedule's empty name isn't an error to show until something is typed.
const nameError = computed(() => draft.value.name !== '' || props.saved ? errorsAt('name')[0] ?? null : null)
const canSave = computed(() => errors.value.length === 0 && isDirty.value && props.busy === null)

// The Now line moves on by itself; once a minute is often enough for a line that names minutes.
const now = useNow(30_000)
const stripNow = computed(() => props.timeZone ? weekStripNow(now.value, props.timeZone) : null)
const nowLine = computed(() => props.timeZone ? scheduleNowLine(draft.value, props.timeZone, now.value, props.layouts) : null)

// Entries

const entries = computed(() => draft.value.entries)

function updateEntry(index: number, change: (entry: ScheduleEntry) => ScheduleEntry) {
  draft.value = { ...draft.value, entries: draft.value.entries.map((entry, at) => at === index ? change(entry) : entry) }
}

function addEntry() {
  if (draft.value.entries.length >= MAX_ENTRIES) return
  draft.value = { ...draft.value, entries: [...draft.value.entries, newScheduleEntry()] }
  void nextTick(() => focusEntry(draft.value.entries.length - 1))
}

function removeEntry(index: number) {
  draft.value = { ...draft.value, entries: draft.value.entries.filter((_, at) => at !== index) }
}

const setDays = (index: number, days: readonly Weekday[]) => updateEntry(index, entry => ({ ...entry, days: [...days] }))
const toggleDay = (index: number, day: Weekday) => updateEntry(index, entry => ({ ...entry, days: toggleScheduleDay(entry.days, day) }))
const setTime = (index: number, which: 'from' | 'to', value: string) => updateEntry(index, entry => ({ ...entry, [which]: value }))

/** Switches an entry between a playlist and Screen off. A playlist that comes back starts afresh. */
function setKind(index: number, kind: 'playlist' | 'screen_off') {
  updateEntry(index, (entry) => {
    if (entry.action.type === kind) return entry
    return { ...entry, action: kind === 'playlist' ? { type: 'playlist', steps: [newScheduleStep()] } : { type: 'screen_off', wake_on_presence: false } }
  })
}

function toggleWake(index: number) {
  updateEntry(index, entry => entry.action.type === 'screen_off' ? { ...entry, action: { ...entry.action, wake_on_presence: !entry.action.wake_on_presence } } : entry)
}

/** Scrolls an entry into view and puts the focus on its card, for a tap on the week strip. */
function focusEntry(index: number) {
  const card = document.getElementById(`${id}-entry-${index}`)
  if (!card) return
  card.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  card.focus({ preventScroll: true })
}

// Steps

function stepsOf(index: number): ScheduleStep[] {
  const action = draft.value.entries[index]!.action
  return action.type === 'playlist' ? action.steps : []
}

function setSteps(index: number, steps: ScheduleStep[]) {
  updateEntry(index, entry => entry.action.type === 'playlist' ? { ...entry, action: { ...entry.action, steps } } : entry)
}

const updateStep = (index: number, stepIndex: number, step: ScheduleStep) => setSteps(index, stepsOf(index).map((candidate, at) => at === stepIndex ? step : candidate))
const addStep = (index: number) => {
  if (stepsOf(index).length < MAX_STEPS) setSteps(index, [...stepsOf(index), newScheduleStep()])
}
const removeStep = (index: number, stepIndex: number) => setSteps(index, stepsOf(index).filter((_, at) => at !== stepIndex))
const moveStep = (index: number, stepIndex: number, delta: -1 | 1) => setSteps(index, moveScheduleItem(stepsOf(index), stepIndex, delta))

const pickView = (index: number, stepIndex: number, view: string) => updateStep(index, stepIndex, stepWithView(stepsOf(index)[stepIndex]!, view as View, props.layouts))

function pickLayout(index: number, stepIndex: number, layout: string) {
  updateStep(index, stepIndex, { ...stepsOf(index)[stepIndex]!, layout })
}

/** A step's photo feed is picked by its place in the list, because null (the default) is not a value an option can hold. */
function feedOptionsFor(step: ScheduleStep) {
  return photoFeedOptions(props.photoFeeds ?? [], step.photo_feed)
}
function feedIndexOf(step: ScheduleStep): number {
  return Math.max(0, feedOptionsFor(step).findIndex(option => option.value === (step.photo_feed ?? null)))
}
function pickFeed(index: number, stepIndex: number, choice: string) {
  const step = stepsOf(index)[stepIndex]!
  const value = feedOptionsFor(step)[Number(choice)]?.value ?? null
  const { photo_feed: _feed, ...rest } = step
  updateStep(index, stepIndex, value === null ? rest : { ...rest, photo_feed: value })
}

function setDuration(index: number, stepIndex: number, part: 'minutes' | 'seconds', value: string) {
  const step = stepsOf(index)[stepIndex]!
  const parts = durationParts(step.seconds)
  const number = value === '' ? 0 : Number(value)
  updateStep(index, stepIndex, stepWithDuration(step, part === 'minutes' ? number : parts.minutes, part === 'seconds' ? number : parts.seconds))
}

/** The views a step can show. Custom is offered only when there is a layout, unless the step already shows one. */
function viewsFor(step: ScheduleStep): readonly View[] {
  return VIEWS.filter(view => view !== 'custom' || props.layouts.length > 0 || step.view === 'custom')
}

// Actions

function save() {
  if (canSave.value) emit('save', scheduleBody(draft.value))
}

function confirmDelete() {
  confirmingDelete.value = false
  emit('delete')
}

const deleteMessage = computed(() => {
  const base = 'This can\'t be undone.'
  if (props.runningOn.length === 0) return `It goes from the library. ${base}`
  return `${listNames([...props.runningOn])} ${props.runningOn.length === 1 ? 'runs' : 'run'} it, and will be left with no schedule: the wall stays as it is until you choose another. ${base}`
})
</script>

<template>
  <form class="editor" novalidate data-testid="schedule-editor" @submit.prevent="save">
    <SettingsCard>
      <div class="sd-field">
        <label :for="`${id}-name`" class="sd-label">Name</label>
        <input
          :id="`${id}-name`"
          v-model="draft.name"
          class="sd-input"
          type="text"
          autocomplete="off"
          placeholder="Kitchen week"
          :aria-invalid="nameError ? 'true' : undefined"
          :aria-describedby="nameError ? `${id}-name-error` : undefined"
          data-testid="schedule-name"
        >
        <p v-if="nameError" :id="`${id}-name-error`" class="sd-error" data-testid="schedule-name-error">
          Name {{ nameError }}
        </p>
      </div>
    </SettingsCard>

    <SettingsCard>
      <WeekStrip :entries="entries" :now="stripNow" @pick="focusEntry" />
      <p v-if="nowLine" class="now-line" role="status" data-testid="schedule-now">
        {{ nowLine }}
      </p>
      <p class="sd-hint">
        Each entry runs on its days from its start time to its end time. An end before the start runs past midnight. Between entries the wall stays as it is.
      </p>
      <p v-for="message in errorsAt('entries')" :key="message" class="sd-error" data-testid="entries-error">
        {{ message }}
      </p>
    </SettingsCard>

    <SettingsCard
      v-for="(entry, index) in entries"
      :id="`${id}-entry-${index}`"
      :key="index"
      class="entry"
      tabindex="-1"
      :aria-labelledby="`${id}-entry-${index}-title`"
      :data-entry="index"
      data-testid="schedule-entry"
    >
      <div class="entry-head">
        <h3 :id="`${id}-entry-${index}-title`" class="entry-title">
          <span class="entry-number" :class="entry.action.type">{{ index + 1 }}</span>
          <span>
            {{ scheduleEntryLabel(entry) }}
            <span class="entry-summary">{{ scheduleActionLabel(entry.action, layouts) }}</span>
          </span>
        </h3>
        <button type="button" class="icon" :aria-label="`Remove entry ${index + 1}`" title="Remove entry" data-testid="remove-entry" @click="removeEntry(index)">
          <AppIcon :icon="Trash2" :size="20" />
        </button>
      </div>

      <p v-for="message in errorsAt(`entries.${index}`)" :key="message" class="sd-error" data-testid="entry-error">
        {{ message }}
      </p>

      <div class="sd-field">
        <span :id="`${id}-entry-${index}-days`" class="sd-label">Days</span>
        <div class="chips" role="group" :aria-labelledby="`${id}-entry-${index}-days`">
          <button
            v-for="preset in SCHEDULE_DAY_PRESETS"
            :key="preset.label"
            type="button"
            class="chip preset"
            :aria-pressed="isDayPreset(entry.days, preset.days)"
            :data-testid="`preset-${preset.label.toLowerCase().replace(' ', '-')}`"
            @click="setDays(index, preset.days)"
          >
            {{ preset.label }}
          </button>
        </div>
        <div class="chips days" role="group" :aria-label="`Days of entry ${index + 1}`">
          <button
            v-for="day in WEEKDAYS"
            :key="day"
            type="button"
            class="chip day"
            :aria-pressed="entry.days.includes(day)"
            :data-testid="`day-${day}`"
            @click="toggleDay(index, day)"
          >
            {{ SCHEDULE_DAY_LABELS[day] }}
          </button>
        </div>
        <p v-for="message in errorsAt(`entries.${index}.days`)" :key="message" class="sd-error" data-testid="days-error">
          {{ message }}
        </p>
      </div>

      <div class="times">
        <div class="sd-field">
          <label :for="`${id}-entry-${index}-from`" class="sd-label">From</label>
          <input :id="`${id}-entry-${index}-from`" :value="entry.from" class="sd-input" type="text" inputmode="numeric" autocomplete="off" maxlength="5" placeholder="HH:MM" required data-testid="entry-from" @change="setTime(index, 'from', normaliseClockTime(($event.target as HTMLInputElement).value))">
        </div>
        <div class="sd-field">
          <label :for="`${id}-entry-${index}-to`" class="sd-label">To</label>
          <input :id="`${id}-entry-${index}-to`" :value="entry.to" class="sd-input" type="text" inputmode="numeric" autocomplete="off" maxlength="5" placeholder="HH:MM" required data-testid="entry-to" @change="setTime(index, 'to', normaliseClockTime(($event.target as HTMLInputElement).value))">
        </div>
      </div>
      <p v-if="runsPastMidnight(entry)" class="sd-hint" data-testid="past-midnight">
        Ends at {{ entry.to }} the next day.
      </p>
      <p v-for="message in errorsAt(`entries.${index}.to`)" :key="message" class="sd-error" data-testid="time-error">
        {{ message }}
      </p>

      <div class="switch" role="group" :aria-label="`What entry ${index + 1} does`">
        <button type="button" class="seg" :aria-pressed="entry.action.type === 'playlist'" data-testid="kind-playlist" @click="setKind(index, 'playlist')">
          Playlist
        </button>
        <button type="button" class="seg" :aria-pressed="entry.action.type === 'screen_off'" data-testid="kind-screen_off" @click="setKind(index, 'screen_off')">
          Screen off
        </button>
      </div>

      <template v-if="entry.action.type === 'playlist'">
        <ol class="steps" :aria-label="`Steps of entry ${index + 1}`">
          <li v-for="(step, stepIndex) in entry.action.steps" :key="stepIndex" class="step" :data-step="stepIndex" data-testid="schedule-step">
            <span class="step-number" aria-hidden="true">{{ stepIndex + 1 }}</span>
            <div class="step-fields">
              <label class="step-field view">
                <span class="group-label">View</span>
                <span class="sd-select">
                  <select :value="step.view" class="sd-input" :aria-label="`View of step ${stepIndex + 1}`" data-testid="step-view" @change="pickView(index, stepIndex, ($event.target as HTMLSelectElement).value)">
                    <option v-for="view in viewsFor(step)" :key="view" :value="view">{{ viewLabel(view) }}</option>
                  </select>
                  <AppIcon :icon="ChevronDown" :size="20" />
                </span>
              </label>
              <label v-if="step.view === 'custom'" class="step-field">
                <span class="group-label">Layout</span>
                <span class="sd-select">
                  <select :value="step.layout ?? ''" class="sd-input" :aria-label="`Layout of step ${stepIndex + 1}`" data-testid="step-layout" @change="pickLayout(index, stepIndex, ($event.target as HTMLSelectElement).value)">
                    <option v-if="!step.layout || !layouts.some(layout => layout.id === step.layout)" value="" disabled>{{ step.layout ? `${step.layout} (deleted)` : 'Pick a layout' }}</option>
                    <option v-for="layout in layouts" :key="layout.id" :value="layout.id">{{ layout.name }}</option>
                  </select>
                  <AppIcon :icon="ChevronDown" :size="20" />
                </span>
              </label>
              <label v-if="photoFeeds && stepTakesPhotoFeed(step.view)" class="step-field">
                <span class="group-label">Photos from</span>
                <span class="sd-select">
                  <select :value="feedIndexOf(step)" class="sd-input" :aria-label="`Photos from, step ${stepIndex + 1}`" data-testid="step-feed" @change="pickFeed(index, stepIndex, ($event.target as HTMLSelectElement).value)">
                    <option v-for="(option, optionIndex) in feedOptionsFor(step)" :key="option.value ?? ''" :value="optionIndex">{{ option.label }}</option>
                  </select>
                  <AppIcon :icon="ChevronDown" :size="20" />
                </span>
              </label>
              <div class="step-field duration" role="group" :aria-label="`How long step ${stepIndex + 1} stays up`">
                <span class="group-label">For</span>
                <input :value="durationParts(step.seconds).minutes" class="sd-input number" type="number" min="0" max="1440" inputmode="numeric" :aria-label="`Minutes, step ${stepIndex + 1}`" data-testid="step-minutes" @change="setDuration(index, stepIndex, 'minutes', ($event.target as HTMLInputElement).value)">
                <span class="unit">min</span>
                <input :value="durationParts(step.seconds).seconds" class="sd-input number" type="number" min="0" max="59" inputmode="numeric" :aria-label="`Seconds, step ${stepIndex + 1}`" data-testid="step-seconds" @change="setDuration(index, stepIndex, 'seconds', ($event.target as HTMLInputElement).value)">
                <span class="unit">s</span>
              </div>
            </div>
            <div class="step-buttons">
              <button type="button" class="icon" :aria-label="`Move step ${stepIndex + 1} up`" title="Move up" :disabled="stepIndex === 0" data-testid="step-up" @click="moveStep(index, stepIndex, -1)">
                <AppIcon :icon="ArrowUp" :size="20" />
              </button>
              <button type="button" class="icon" :aria-label="`Move step ${stepIndex + 1} down`" title="Move down" :disabled="stepIndex === entry.action.steps.length - 1" data-testid="step-down" @click="moveStep(index, stepIndex, 1)">
                <AppIcon :icon="ArrowDown" :size="20" />
              </button>
              <button type="button" class="icon" :aria-label="`Remove step ${stepIndex + 1}`" title="Remove step" :disabled="entry.action.steps.length === 1" data-testid="step-remove" @click="removeStep(index, stepIndex)">
                <AppIcon :icon="X" :size="20" />
              </button>
            </div>
            <p v-for="message in errorsAt(`entries.${index}.steps.${stepIndex}`)" :key="message" class="sd-error step-error" data-testid="step-error">
              {{ message }}
            </p>
          </li>
        </ol>
        <p v-for="message in errorsAt(`entries.${index}.steps`)" :key="message" class="sd-error" data-testid="steps-error">
          {{ message }}
        </p>
        <div class="step-actions">
          <SettingsPillButton class="compact" :disabled="entry.action.steps.length >= MAX_STEPS" data-testid="add-step" @click="addStep(index)">
            <AppIcon :icon="Plus" :size="20" />
            Add a step
          </SettingsPillButton>
          <p class="sd-hint">
            The steps play in order and round again, from the moment the window opens.
          </p>
        </div>
      </template>

      <template v-else>
        <button
          type="button"
          class="sd-switch"
          role="switch"
          :aria-checked="entry.action.wake_on_presence"
          :aria-describedby="`${id}-entry-${index}-wake-hint`"
          data-testid="wake-on-presence"
          @click="toggleWake(index)"
        >
          <span class="track" aria-hidden="true"><span class="knob" /></span>
          <span>Wake the screen if someone's there</span>
        </button>
        <p :id="`${id}-entry-${index}-wake-hint`" class="sd-hint">
          The screen goes off when the entry starts and on again when it ends. With this on, presence can turn it on in between, and it goes off again once nobody is there.
        </p>
      </template>
    </SettingsCard>

    <p v-if="entries.length === 0" class="empty" data-testid="entries-empty">
      No entries yet, so this schedule leaves the wall as it is. Add one to put views on it at set times.
    </p>

    <SettingsPillButton class="add-entry" :disabled="entries.length >= MAX_ENTRIES" data-testid="add-entry" @click="addEntry">
      <AppIcon :icon="Plus" :size="20" />
      Add an entry
    </SettingsPillButton>

    <SettingsNotice v-if="serverError" tone="error" data-testid="schedule-server-error">
      {{ serverError }}
    </SettingsNotice>

    <div class="actions">
      <p v-if="isDirty && saved" class="unsaved" data-testid="unsaved">
        Unsaved changes
      </p>
      <div class="buttons">
        <SettingsPillButton type="submit" variant="primary" :disabled="!canSave" data-testid="schedule-save">
          {{ busy === 'save' ? 'Saving…' : saved ? 'Save' : 'Add schedule' }}
        </SettingsPillButton>
        <template v-if="saved">
          <SettingsPillButton class="compact" :disabled="busy !== null" data-testid="schedule-duplicate" @click="emit('duplicate')">
            <AppIcon :icon="Copy" :size="20" />
            Duplicate
          </SettingsPillButton>
          <SettingsPillButton class="compact danger" :disabled="busy !== null" data-testid="schedule-delete" @click="confirmingDelete = true">
            <AppIcon :icon="Trash2" :size="20" />
            Delete
          </SettingsPillButton>
        </template>
      </div>
    </div>

    <SettingsConfirmDialog
      v-if="confirmingDelete && saved"
      :title="`Delete ${saved.name}?`"
      :message="deleteMessage"
      confirm-label="Delete"
      tone="danger"
      @confirm="confirmDelete"
      @cancel="confirmingDelete = false"
    />
  </form>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.now-line {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}

.entry:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
}

.entry-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.entry-title {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
  margin: 0;
  font-size: 18px;
  font-weight: 700;
}

.entry-summary {
  display: block;
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.entry-number {
  display: grid;
  flex: none;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  font-size: 15px;
  font-weight: 800;
}

.entry-number.playlist {
  background: var(--accent);
  color: var(--on-accent);
}

.entry-number.screen_off {
  background: var(--panel);
  color: var(--panel-text);
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 16px;
  border: 2px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-size: 15px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}

.chip.day {
  min-width: 56px;
  padding: 0 10px;
}

.chip[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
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

.steps {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.step {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px 12px;
  padding: 12px;
  border: 2px solid var(--line);
  border-radius: 20px;
}

.step-number {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--bg);
  font-size: 14px;
  font-weight: 800;
}

.step-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 16px;
  min-width: 0;
}

.step-field {
  display: flex;
  flex: 1 1 220px;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.step-field .sd-select {
  flex: 1;
  min-width: 0;
}

.step-field.duration {
  flex: 0 1 auto;
}

.number {
  width: 5.2em;
  padding: 0 10px;
  text-align: right;
}

.unit {
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

.group-label {
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
}

.step-buttons {
  display: flex;
  gap: 6px;
}

.step-error {
  grid-column: 2 / -1;
}

.step-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
}

.step-actions .sd-hint {
  flex: 1 1 240px;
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

.chip:focus-visible,
.seg:focus-visible,
.icon:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
}

.empty {
  margin: 0;
  color: var(--muted);
  font-size: 16px;
  font-weight: 600;
}

.add-entry {
  align-self: flex-start;
}

.compact {
  padding: 0 14px;
  gap: 6px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  padding: 12px 16px;
  border-radius: 32px;
  background: var(--surface);
  box-shadow: var(--shadow-soft);
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.actions .danger {
  border-color: var(--accent-ink);
  color: var(--accent-ink);
}

.unsaved {
  flex: 1 0 100%;
  margin: 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

@media (max-width: 560px) {
  .step {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .step-buttons {
    grid-column: 2;
  }
}
</style>
