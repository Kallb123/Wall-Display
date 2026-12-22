<script setup lang="ts">
import { ArrowLeft, CalendarClock, Plus, WifiOff } from 'lucide-vue-next'
import type { CustomLayout } from '../../../shared/layouts'
import type { Schedule, ScheduleInput } from '../../../shared/schedules'
import type { PhotoFeedChoice } from '../../../shared/settings'
import type { SpecialDay, SpecialDayScene } from '../../../shared/special-days'
import { SERVER_UNREACHABLE, listNames } from '~/utils/settings'
import { writeFailure } from '~/utils/specialDayEditor'
import ScheduleEditor from './ScheduleEditor.vue'

// The schedule library (docs/schedules-plan.md §1, PR P.4): the list of
// schedules, each with the displays that run it, and the editor for the one
// chosen. Like the layouts manager it owns every request (the list, and the
// writes behind the shared PIN). Which schedule a display runs is chosen on
// the Displays tab, so this only shows it. `compact` is the phone's: the list
// and the editor take turns instead of sitting side by side.

const props = withDefaults(defineProps<{
  /** The phone's layout: the list, or the editor with a way back to the list. */
  compact?: boolean
  /** The displays, and the id of the schedule each runs (null for none). */
  displays?: readonly { id: string, name: string, schedule: string | null }[]
  /** The custom layouts, for a custom step. */
  layouts?: readonly Pick<CustomLayout, 'id' | 'name'>[]
  /** A photo source is set up, so a photo step has something to show. */
  photosConfigured?: boolean
  /** The photo feeds that are set up, for a photo step's "Photos from". Null where they are not known. */
  photoFeeds?: readonly PhotoFeedChoice[] | null
  /** The special days and scenes, for an override that follows one. Null until they have been read. */
  specialDays?: readonly SpecialDay[] | null
  scenes?: readonly Pick<SpecialDayScene, 'id' | 'name'>[] | null
  /** The config's time zone, which schedules run in, for the editor's Now line. */
  timeZone?: string | null
}>(), { compact: false, displays: () => [], layouts: () => [], photosConfigured: true, photoFeeds: null, specialDays: null, scenes: null, timeZone: null })

const emit = defineEmits<{
  /** The list changed, after a load or a write. */
  changed: [schedules: Schedule[]]
}>()

const pin = usePinRequest(SERVER_UNREACHABLE)

const schedules = ref<Schedule[]>([])
const loaded = ref(false)
const unreachable = ref(false)

/** Reads the list again. The server's answer is what is shown after every write. */
async function load() {
  try {
    schedules.value = await $fetch<Schedule[]>('/api/schedules')
    unreachable.value = false
    emit('changed', schedules.value)
  } catch {
    unreachable.value = true
  } finally {
    loaded.value = true
  }
}

onMounted(load)

/** What is open: a saved schedule's id, `new` for one not yet saved, or nothing. */
const selected = ref<string | 'new' | null>(null)
const saved = computed(() => selected.value && selected.value !== 'new' ? schedules.value.find(schedule => schedule.id === selected.value) ?? null : null)
/** Each new schedule starts a fresh form. */
const newCount = ref(0)
const editorKey = computed(() => selected.value === 'new' ? `new:${newCount.value}` : selected.value ?? '')

// With nothing open on a roomy screen, open the first; a schedule that has gone (deleted elsewhere) opens nothing.
watch([loaded, schedules, selected], () => {
  if (!loaded.value) return
  if (selected.value && selected.value !== 'new' && !saved.value) selected.value = null
  if (selected.value === null && !props.compact && schedules.value[0]) selected.value = schedules.value[0].id
}, { immediate: true })

// Unsaved changes

const dirty = ref(false)
watch(editorKey, () => {
  dirty.value = false
})

interface Question {
  title: string
  message: string
  confirmLabel: string
  answer: (confirmed: boolean) => void
}
const question = ref<Question | null>(null)

/** Whether to go on: yes when nothing is unsaved, otherwise as the person answers. */
async function mayLeave(): Promise<boolean> {
  if (!dirty.value) return true
  question.value?.answer(false)
  const confirmed = await new Promise<boolean>((resolve) => {
    question.value = {
      title: 'Discard changes?',
      message: `You have unsaved changes to ${saved.value?.name ?? 'this new schedule'}.`,
      confirmLabel: 'Discard',
      answer: resolve,
    }
  })
  question.value = null
  if (confirmed) dirty.value = false
  return confirmed
}

function warnBeforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', warnBeforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', warnBeforeUnload))

async function select(id: string) {
  if (selected.value === id || !(await mayLeave())) return
  selected.value = id
}

async function add() {
  if (!(await mayLeave())) return
  newCount.value++
  selected.value = 'new'
}

async function back() {
  if (await mayLeave()) selected.value = null
}

// Notes

const note = ref<{ tone: 'note' | 'error', text: string } | null>(null)
const serverError = ref<string | null>(null)
watch(editorKey, () => {
  note.value = null
  serverError.value = null
})
watch(dirty, (changed) => {
  if (changed) note.value = null
})

// Writes

const busy = ref<string | null>(null)
const encode = encodeURIComponent

/**
 * Runs one write behind the PIN: `request` with the PIN this browser has, then
 * `done` with what the server answered. If the server asks for a PIN the dialog
 * opens and `retry` runs once one is accepted. A failure is worded in a note, or
 * under the form for a save, where the server's reason for refusing belongs.
 */
async function write<T>(action: string, request: (headers: Record<string, string>) => Promise<T>, done: (value: T) => Promise<void>, failure: string, retry: () => Promise<unknown>, to: 'note' | 'form' = 'note') {
  if (busy.value) return
  busy.value = action
  if (to === 'form') serverError.value = null
  try {
    const result = await pin.guard(request, retry)
    if (result) await done(result.value)
  } catch (caught) {
    const text = writeFailure(caught, failure)
    if (to === 'form') serverError.value = text
    else note.value = { tone: 'error', text }
  } finally {
    busy.value = null
  }
}

async function save(body: ScheduleInput) {
  const id = saved.value?.id ?? null
  await write('save', headers => $fetch<Schedule>(id ? `/api/schedules/${encode(id)}` : '/api/schedules', { method: id ? 'PUT' : 'POST', headers, body }), async (schedule) => {
    await load()
    dirty.value = false
    selected.value = schedule.id
    // The note is cleared when the editor changes (a watch on `editorKey`), which happens after this; let that go first or a new schedule's note never shows.
    await nextTick()
    note.value = { tone: 'note', text: runningOn(schedule).length > 0 ? `Saved. ${listNames(runningOn(schedule))} ${runningOn(schedule).length === 1 ? 'follows' : 'follow'} it from now.` : 'Saved. Choose it for a display on the Displays tab.' }
  }, 'The server couldn\'t save the schedule', () => save(body), 'form')
}

async function remove() {
  const schedule = saved.value
  if (!schedule) return
  await write('delete', headers => $fetch(`/api/schedules/${encode(schedule.id)}`, { method: 'DELETE', headers }), async () => {
    const index = schedules.value.findIndex(candidate => candidate.id === schedule.id)
    const rest = schedules.value.filter(candidate => candidate.id !== schedule.id)
    dirty.value = false
    selected.value = props.compact ? null : (rest[index] ?? rest.at(-1))?.id ?? null
    await load()
    note.value = { tone: 'note', text: `Deleted ${schedule.name}.` }
  }, 'The server couldn\'t delete the schedule', remove)
}

async function duplicate() {
  const schedule = saved.value
  if (!schedule) return
  await write('duplicate', headers => $fetch<Schedule>(`/api/schedules/${encode(schedule.id)}/duplicate`, { method: 'POST', headers }), async (copy) => {
    await load()
    selected.value = copy.id
    await nextTick()
    note.value = { tone: 'note', text: 'Copied. Give it a name of its own.' }
  }, 'The server couldn\'t copy the schedule', duplicate)
}

/** Which displays run the schedule, by name. */
const runningOn = (schedule: Pick<Schedule, 'id'>): string[] => props.displays.filter(display => display.schedule === schedule.id).map(display => display.name)
const otherNames = computed(() => schedules.value.filter(schedule => schedule.id !== saved.value?.id).map(schedule => schedule.name))

const entryCount = (schedule: Schedule) => `${schedule.entries.length} ${schedule.entries.length === 1 ? 'entry' : 'entries'}`

const showList = computed(() => !props.compact || selected.value === null)
const showEditor = computed(() => selected.value !== null && (selected.value === 'new' || saved.value !== null))
</script>

<template>
  <div class="manager" :class="{ compact }" data-testid="schedules-manager">
    <p v-if="unreachable" class="unreachable" role="status" data-testid="unreachable">
      <AppIcon :icon="WifiOff" :size="20" />
      {{ SERVER_UNREACHABLE }}
    </p>

    <p v-if="!loaded" class="loading" data-testid="loading">
      Loading&hellip;
    </p>

    <div v-else class="layout">
      <section v-if="showList" class="list" aria-label="Schedules" data-testid="schedules-list">
        <SettingsPillButton data-testid="add-schedule" @click="add">
          <AppIcon :icon="Plus" :size="20" />
          New schedule
        </SettingsPillButton>

        <ul class="rows">
          <li v-if="selected === 'new'">
            <div class="row current" aria-current="true" data-testid="new-row">
              <span class="thumb"><AppIcon :icon="CalendarClock" :size="22" /></span>
              <span class="text">
                <span class="name">New schedule</span>
                <span class="summary">Not saved yet</span>
              </span>
            </div>
          </li>
          <li v-for="schedule in schedules" :key="schedule.id">
            <button
              type="button"
              class="row"
              :class="{ current: selected === schedule.id }"
              :aria-current="selected === schedule.id ? 'true' : undefined"
              :data-id="schedule.id"
              data-testid="schedule-row"
              @click="select(schedule.id)"
            >
              <span class="thumb"><AppIcon :icon="CalendarClock" :size="22" /></span>
              <span class="text">
                <span class="name">{{ schedule.name }}</span>
                <span v-if="runningOn(schedule).length > 0" class="shown" data-testid="running-on">Runs on {{ listNames(runningOn(schedule)) }}</span>
                <span v-else class="summary">{{ entryCount(schedule) }}</span>
              </span>
              <span v-if="dirty && selected === schedule.id" class="dot" role="img" aria-label="Unsaved changes" data-testid="row-unsaved" />
            </button>
          </li>
        </ul>

        <p v-if="schedules.length === 0 && selected !== 'new'" class="empty" data-testid="list-empty">
          No schedules yet. A schedule puts layouts on the wall at set times, such as the agenda in the morning and the screen off at night.
        </p>
      </section>

      <div v-if="showEditor || !compact" class="column">
        <button v-if="compact && showEditor" type="button" class="back" data-testid="schedules-back" @click="back">
          <AppIcon :icon="ArrowLeft" :size="20" />
          All schedules
        </button>

        <SettingsNotice v-if="note" :tone="note.tone" data-testid="schedules-note">
          {{ note.text }}
        </SettingsNotice>

        <ScheduleEditor
          v-if="showEditor"
          :key="editorKey"
          :saved="saved"
          :layouts="layouts"
          :photos-configured="photosConfigured"
          :photo-feeds="photoFeeds"
          :special-days="specialDays"
          :scenes="scenes"
          :time-zone="timeZone"
          :other-names="otherNames"
          :running-on="saved ? runningOn(saved) : []"
          :busy="busy"
          :server-error="serverError"
          @dirty="dirty = $event"
          @save="save"
          @delete="remove"
          @duplicate="duplicate"
        />
        <SettingsCard v-else class="nothing" data-testid="nothing-selected">
          <span class="badge"><AppIcon :icon="CalendarClock" :size="30" /></span>
          <p class="nothing-text">
            Pick a schedule, or make a new one.
          </p>
        </SettingsCard>
      </div>
    </div>

    <SettingsConfirmDialog
      v-if="question"
      :title="question.title"
      :message="question.message"
      :confirm-label="question.confirmLabel"
      tone="danger"
      @confirm="question.answer(true)"
      @cancel="question.answer(false)"
    />

    <SettingsPinDialog
      v-if="pin.pinNeeded.value"
      :message="pin.pinMessage.value"
      :checking="pin.checkingPin.value"
      @submit="pin.submitPin"
      @cancel="pin.cancelPin"
    />
  </div>
</template>

<style scoped>
.manager {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.unreachable {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

.loading {
  margin: 0;
  padding: 32px 0;
  color: var(--muted);
  font-family: var(--font-display);
  font-size: 24px;
  text-align: center;
}

/* The list beside the editor; one above the other on a narrow screen, and on a phone they take turns. */
.layout {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}

.compact .layout {
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
}

.list {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  padding: 20px;
  border-radius: 28px;
  background: var(--surface);
  box-shadow: var(--shadow-soft);
}

.compact .list {
  padding: 16px;
}

.rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.row {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 64px;
  padding: 8px 12px;
  border: 2px solid transparent;
  border-radius: 20px;
  background: none;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
}

button.row:hover {
  background: var(--bg);
}

.row.current {
  border-color: var(--accent);
  background: var(--bg);
}

.row:focus-visible,
.back:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
}

.thumb {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--panel);
  color: var(--panel-text);
}

.text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.name,
.summary,
.shown {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.name {
  font-size: 17px;
  font-weight: 700;
}

.summary {
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
}

/* Which walls run it: a chip in the accent, so it stands out in the list. */
.shown {
  align-self: flex-start;
  max-width: 100%;
  padding: 1px 10px;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--on-accent);
  font-size: 12px;
  font-weight: 700;
}

.dot {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--accent);
}

.empty {
  margin: 0;
  padding: 8px 0;
  color: var(--muted);
  font-size: 15px;
  font-weight: 600;
  text-align: center;
}

.column {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.back {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  align-self: flex-start;
  min-height: 44px;
  padding: 0 4px;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
}

.nothing {
  flex-direction: row;
  align-items: center;
  gap: 20px;
}

.badge {
  display: grid;
  flex: none;
  place-items: center;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  background: var(--panel);
  color: var(--panel-text);
}

.nothing-text {
  margin: 0;
  color: var(--muted);
  font-size: 17px;
  font-weight: 500;
}

@media (max-width: 900px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
