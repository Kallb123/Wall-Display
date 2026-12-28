<script setup lang="ts">
import { ChevronDown, Plus, Trash2 } from 'lucide-vue-next'
import { TRANSPARENT } from '../../../shared/event-colour'
import type { CalendarSettings, CalendarSettingsStatus, PeopleStatus } from '../../../shared/settings'
import {
  CALENDAR_DETECT_LABELS,
  CALENDAR_SOURCE_LABELS,
  calendarAudience,
  calendarBody,
  calendarBodySchema,
  calendarCode,
  calendarCreateBody,
  calendarCreateSchema,
  calendarDirty,
  calendarDraft,
  calendarDraftErrors,
  calendarDraftOfBody,
  calendarFieldError,
  calendarFollowName,
  calendarMoveRule,
  calendarRuleErrors,
  calendarSetSourceType,
  calendarUrlState,
  newCalendarDraft,
  newCalendarRuleDraft,
} from '~/utils/calendarEditor'
import type { CalendarDetect, CalendarDetectIn, CalendarDraft, CalendarSourceType } from '~/utils/calendarEditor'
import { requestFailure } from '~/utils/remote'
import { SERVER_UNREACHABLE } from '~/utils/settings'
import RuleEditor from './RuleEditor.vue'
import '~/assets/special-days-form.css'

// The editor for one calendar on the Calendars tab (issue 207), or for a new
// one: its name, icon, default person, source, how names are found, and the
// rules that give events people and icons. It reads the calendar and the people
// it can name from the server when it opens, and a save is applied at once: the
// calendar syncs again, with no restart. The ICS address is write-only: the
// form says whether one is saved and its host, and sends one only when a new
// one is typed. The page owns the PIN dialog and what is shown after a save.

const props = defineProps<{
  /** The calendar being changed, or null for a new one. */
  calendarId: string | null
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{
  saved: [status: CalendarSettingsStatus, message: string]
  removed: [status: CalendarSettingsStatus, message: string]
  cancel: []
}>()

const id = useId()
const write = useSettingsWrite<CalendarSettingsStatus>(props.pin)
const { mode } = useEditorMode()

const settings = ref<CalendarSettingsStatus | null>(null)
const people = ref<PeopleStatus | null>(null)
const loadError = ref<string | null>(null)
const draft = ref<CalendarDraft | null>(null)
const baseline = ref<CalendarDraft | null>(null)
const submitted = ref(false)
const codeInvalid = ref(false)
const confirmRemove = ref(false)

const encode = encodeURIComponent
const isNew = computed(() => props.calendarId === null)
const saved = computed<CalendarSettings | null>(() => settings.value?.calendars.find(calendar => calendar.id === props.calendarId) ?? null)
const takenIds = computed(() => (settings.value?.calendars ?? []).filter(calendar => calendar.id !== props.calendarId).map(calendar => calendar.id))
const audience = computed(() => people.value ? calendarAudience(people.value) : [])
const personById = computed(() => new Map((people.value?.people ?? []).map(person => [person.id, person])))
const homeassistant = computed(() => settings.value?.homeassistant ?? false)
const urlState = computed(() => calendarUrlState(saved.value))
const title = computed(() => isNew.value ? 'New calendar' : `Edit ${saved.value?.name ?? saved.value?.id ?? props.calendarId}`)

async function load() {
  loadError.value = null
  try {
    const [loadedSettings, loadedPeople] = await Promise.all([
      $fetch<CalendarSettingsStatus>('/api/settings/calendar-settings'),
      $fetch<PeopleStatus>('/api/settings/people'),
    ])
    settings.value = loadedSettings
    people.value = loadedPeople
    const calendar = loadedSettings.calendars.find(other => other.id === props.calendarId) ?? null
    if (!isNew.value && !calendar) {
      loadError.value = 'This calendar is no longer in the config.'
      return
    }
    start(calendar)
  } catch (caught) {
    const { status } = requestFailure(caught)
    loadError.value = status === null ? SERVER_UNREACHABLE : 'The server couldn\'t read the calendar\'s settings'
  }
}

function start(calendar: CalendarSettings | null) {
  draft.value = calendar ? calendarDraft(calendar) : newCalendarDraft(people.value?.people[0]?.id ?? '')
  baseline.value = calendar ? calendarDraft(calendar) : newCalendarDraft(people.value?.people[0]?.id ?? '')
}

onMounted(load)

const dirty = computed(() => draft.value && baseline.value ? calendarDirty(saved.value, draft.value, baseline.value) : false)
const localErrors = computed(() => draft.value
  ? calendarDraftErrors(draft.value, { takenIds: takenIds.value, isNew: isNew.value, urlState: urlState.value, personIds: people.value?.people.map(person => person.id) })
  : {})
/** A rule's pattern that doesn't compile is said as it is typed; the rest waits until Save has been tried. */
const liveErrors = computed(() => Object.fromEntries(Object.entries(localErrors.value).filter(([path]) => /^rules\[\d+\]\.match$/.test(path))))
/** The local checks, then the server's refusal, by the body's paths. */
const shown = computed<Record<string, string>>(() => ({ ...liveErrors.value, ...(submitted.value ? localErrors.value : {}), ...write.fieldErrors.value }))
const error = (path: string) => calendarFieldError(shown.value, path)

function discard() {
  start(saved.value)
  write.clear()
  submitted.value = false
}

// The form

function onName() {
  if (draft.value) calendarFollowName(draft.value, takenIds.value)
}

function onId(value: string) {
  if (!draft.value) return
  draft.value.id = value
  draft.value.idTouched = true
}

function chooseSource(type: CalendarSourceType) {
  if (draft.value) calendarSetSourceType(draft.value, type)
}

function chooseDetect(detect: CalendarDetect) {
  if (draft.value) draft.value.detect = detect
}

function toggleDetectIn(where: CalendarDetectIn) {
  if (!draft.value) return
  const list = draft.value.detectIn
  draft.value.detectIn = list.includes(where) ? list.filter(other => other !== where) : [...list, where]
}

function addRule() {
  draft.value?.rules.push(newCalendarRuleDraft())
}

function removeRule(index: number) {
  draft.value?.rules.splice(index, 1)
}

const selectedPerson = computed(() => personById.value.get(draft.value?.person ?? ''))

// The Code view

const code = computed(() => draft.value ? calendarCode(saved.value, draft.value) : null)
const codeProblems = computed(() => Object.entries(localErrors.value).map(([path, message]) => `${path}: ${message}`))

function applyCode(body: unknown) {
  if (draft.value) draft.value = calendarDraftOfBody(body as Parameters<typeof calendarDraftOfBody>[0], draft.value)
}

// Saving

async function save() {
  const current = draft.value
  if (!current || write.saving.value) return
  write.clear()
  submitted.value = true
  if (Object.keys(localErrors.value).length > 0 || (mode.value === 'code' && codeInvalid.value)) return
  const body = isNew.value ? calendarCreateBody(saved.value, current) : calendarBody(saved.value, current)
  const label = current.name.trim() || current.id
  await write.run(
    headers => $fetch<CalendarSettingsStatus>(isNew.value ? '/api/settings/calendars' : `/api/settings/calendars/${encode(props.calendarId!)}`, { method: isNew.value ? 'POST' : 'PUT', body, headers }),
    status => emit('saved', status, isNew.value ? `Added ${label}. It syncs now.` : `Saved ${label}. The calendar syncs again now.`),
    'Saved. The calendar syncs again now.',
  )
}

async function remove() {
  confirmRemove.value = false
  const label = saved.value?.name ?? props.calendarId!
  await write.run(
    headers => $fetch<CalendarSettingsStatus>(`/api/settings/calendars/${encode(props.calendarId!)}`, { method: 'DELETE', headers }),
    status => emit('removed', status, `Removed ${label}. Its events have left the wall.`),
    'Removed.',
  )
}

const sourceTypes = Object.keys(CALENDAR_SOURCE_LABELS) as CalendarSourceType[]
const detects = Object.keys(CALENDAR_DETECT_LABELS) as CalendarDetect[]
</script>

<template>
  <form class="editor" novalidate :aria-label="title" data-testid="calendar-editor" @submit.prevent="save">
    <SettingsCard>
      <div class="top">
        <h2 class="heading" data-testid="editor-title">
          {{ title }}
        </h2>
        <SettingsModeSwitch v-if="draft" v-model="mode" />
      </div>

      <SettingsNotice v-if="loadError" tone="error" data-testid="editor-load-error">
        {{ loadError }}
      </SettingsNotice>
      <p v-else-if="!draft" class="loading" data-testid="editor-loading">
        Loading&hellip;
      </p>

      <template v-if="draft && code">
        <SettingsCodeView
          v-if="mode === 'code'"
          kind="calendar"
          label="The calendar"
          :value="code"
          :schema="isNew ? calendarCreateSchema : calendarBodySchema"
          :checks="codeProblems"
          @update="applyCode"
          @invalid="codeInvalid = $event"
        />

        <div v-else class="form">
          <section class="group" :aria-labelledby="`${id}-about`">
            <h3 :id="`${id}-about`" class="subhead">
              The calendar
            </h3>
            <div class="row">
              <div class="sd-field">
                <label :for="`${id}-name`" class="sd-label">Name <span class="optional">(optional)</span></label>
                <input :id="`${id}-name`" v-model="draft.name" class="sd-input" type="text" autocomplete="off" placeholder="Family" :aria-invalid="error('name') ? 'true' : undefined" data-testid="cal-name" @input="onName">
                <p v-if="error('name')" class="sd-error" data-testid="field-error-name">
                  Name {{ error('name') }}
                </p>
                <p v-else class="sd-hint">
                  Left empty, the wall shows the id.
                </p>
              </div>
              <div class="sd-field">
                <label :for="`${id}-id`" class="sd-label">Id</label>
                <input
                  :id="`${id}-id`"
                  :value="draft.id"
                  class="sd-input"
                  type="text"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  :readonly="!isNew"
                  :aria-invalid="error('id') ? 'true' : undefined"
                  data-testid="cal-id"
                  @input="onId(($event.target as HTMLInputElement).value)"
                >
                <p v-if="error('id')" class="sd-error" data-testid="field-error-id">
                  Id {{ error('id') }}
                </p>
                <p v-else class="sd-hint">
                  {{ isNew ? 'Lowercase letters, digits and hyphens. It can\'t be changed once the calendar is saved.' : 'Chosen when the calendar was added: it can\'t be changed.' }}
                </p>
              </div>
            </div>
            <div class="row">
              <div class="sd-field">
                <label :for="`${id}-icon`" class="sd-label">Icon <span class="optional">(optional)</span></label>
                <input :id="`${id}-icon`" v-model="draft.icon" class="sd-input" type="text" autocomplete="off" placeholder="🏠" :aria-invalid="error('icon') ? 'true' : undefined" data-testid="cal-icon">
                <p v-if="error('icon')" class="sd-error" data-testid="field-error-icon">
                  Icon {{ error('icon') }}
                </p>
                <p v-else class="sd-hint">
                  One emoji shown before every title.
                </p>
              </div>
              <div class="sd-field">
                <label :for="`${id}-person`" class="sd-label">Default person</label>
                <div class="person-pick">
                  <SettingsPersonBadge v-if="selectedPerson" :person="selectedPerson.values" :size="40" data-testid="cal-person-badge" />
                  <span class="sd-select">
                    <select :id="`${id}-person`" v-model="draft.person" class="sd-input" :aria-invalid="error('person') ? 'true' : undefined" data-testid="cal-person">
                      <option v-if="!selectedPerson" :value="draft.person">
                        {{ draft.person === '' ? 'Choose someone' : `${draft.person} (not in the config)` }}
                      </option>
                      <option v-for="person in people?.people ?? []" :key="person.id" :value="person.id">
                        {{ person.values.name || person.name }}
                      </option>
                    </select>
                    <AppIcon :icon="ChevronDown" :size="22" />
                  </span>
                </div>
                <p v-if="error('person')" class="sd-error" data-testid="field-error-person">
                  Default person {{ error('person') }}
                </p>
                <p v-else class="sd-hint">
                  Whom an event is for when no name or rule picks someone.
                </p>
              </div>
            </div>
            <div class="sd-field" data-testid="cal-colour">
              <span :id="`${id}-colour`" class="sd-label">Event background</span>
              <SettingsEventColourPicker v-model="draft.colour" :labelledby="`${id}-colour`" none-label="Each person's colour" />
              <p v-if="error('colour')" class="sd-error" data-testid="field-error-colour">
                Colour {{ error('colour') }}
              </p>
              <p v-else class="sd-hint" data-testid="cal-colour-note">
                <template v-if="draft.colour === ''">
                  Events are coloured by who they are for.
                </template>
                <template v-else-if="draft.colour === TRANSPARENT">
                  Transparent: events have no background. Their initials and dots keep each person's colour.
                </template>
                <template v-else>
                  Every event of this calendar has this colour. Initials and dots keep each person's colour.
                </template>
                An event style with a colour is used instead.
              </p>
            </div>
            <div class="sd-field" data-testid="cal-casing">
              <span :id="`${id}-casing`" class="sd-label">Title casing</span>
              <SettingsEventCasingPicker v-model="draft.casing" :labelledby="`${id}-casing`" none-label="As written" />
              <p v-if="error('casing')" class="sd-error" data-testid="field-error-casing">
                Casing {{ error('casing') }}
              </p>
              <p v-else class="sd-hint">
                How the titles of its events are written on the wall. A rule or an event style with a casing is used instead.
              </p>
            </div>
          </section>

          <section class="group" :aria-labelledby="`${id}-source`">
            <h3 :id="`${id}-source`" class="subhead">
              Where its events come from
            </h3>
            <div class="sd-field">
              <span :id="`${id}-type`" class="sd-label">Source</span>
              <div class="sd-pills" role="radiogroup" :aria-labelledby="`${id}-type`">
                <label v-for="type in sourceTypes" :key="type" class="sd-pill">
                  <input type="radio" :name="`${id}-type`" :value="type" :checked="draft.sourceType === type" :disabled="type === 'homeassistant' && !homeassistant" :data-testid="`cal-source-${type}`" @change="chooseSource(type)">
                  <span class="face">{{ CALENDAR_SOURCE_LABELS[type] }}</span>
                </label>
              </div>
              <p v-if="!homeassistant" class="sd-hint" data-testid="cal-no-ha">
                Home Assistant isn't set up, so a calendar can't read from it yet. Set it up on the Home Assistant tab first.
              </p>
            </div>

            <template v-if="draft.sourceType === 'ics'">
              <SettingsSecretField
                v-model="draft.url"
                label="ICS address"
                name="cal-url"
                :state="urlState"
                :error="error('source.url')"
                :disabled="write.saving.value"
                :hint="'The calendar\'s secret address (iCal or ICS), from its sharing settings. It is stored as a secret and never shown again.'"
              />
              <p v-if="saved?.source.type === 'ics' && saved.source.host" class="host" data-testid="cal-host">
                Host: {{ saved.source.host }}
              </p>
            </template>
            <div v-else class="sd-field">
              <label :for="`${id}-entity`" class="sd-label">Home Assistant calendar</label>
              <input :id="`${id}-entity`" v-model="draft.entityId" class="sd-input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="calendar.bin_collection" :aria-invalid="error('source.entity_id') ? 'true' : undefined" data-testid="cal-entity">
              <p v-if="error('source.entity_id')" class="sd-error" data-testid="field-error-entity">
                Entity {{ error('source.entity_id') }}
              </p>
            </div>

            <div class="sd-field poll">
              <label :for="`${id}-poll`" class="sd-label">Check every</label>
              <div class="poll-row">
                <input :id="`${id}-poll`" v-model="draft.poll" class="sd-input" type="text" inputmode="numeric" autocomplete="off" :aria-invalid="error('source.poll_seconds') ? 'true' : undefined" data-testid="cal-poll">
                <span class="sd-select">
                  <select v-model="draft.pollUnit" class="sd-input" aria-label="Unit" data-testid="cal-poll-unit">
                    <option value="seconds">
                      seconds
                    </option>
                    <option value="minutes">
                      minutes
                    </option>
                  </select>
                  <AppIcon :icon="ChevronDown" :size="22" />
                </span>
              </div>
              <p v-if="error('source.poll_seconds')" class="sd-error" data-testid="field-error-poll">
                Interval {{ error('source.poll_seconds') }}
              </p>
              <p v-else class="sd-hint">
                At least 30 seconds. The usual is {{ draft.sourceType === 'ics' ? '2 minutes' : '5 minutes' }}.
              </p>
            </div>
          </section>

          <section class="group" :aria-labelledby="`${id}-names`">
            <h3 :id="`${id}-names`" class="subhead">
              Finding names
            </h3>
            <div class="sd-field">
              <span :id="`${id}-detect`" class="sd-label">Look for people's names</span>
              <div class="sd-pills" role="radiogroup" :aria-labelledby="`${id}-detect`">
                <label v-for="detect in detects" :key="detect" class="sd-pill">
                  <input type="radio" :name="`${id}-detect`" :value="detect" :checked="draft.detect === detect" :data-testid="`cal-detect-${detect}`" @change="chooseDetect(detect)">
                  <span class="face">{{ CALENDAR_DETECT_LABELS[detect] }}</span>
                </label>
              </div>
              <p class="sd-hint" data-testid="cal-detect-note">
                <template v-if="draft.detect === 'off'">
                  Every event goes to the default person, and to whoever the rules name.
                </template>
                <template v-else-if="draft.detect === 'edges'">
                  A name at the start of the title or of a description line, such as "Theo: Swimming".
                </template>
                <template v-else>
                  A name anywhere in the title or description.
                </template>
              </p>
            </div>
            <template v-if="draft.detect !== 'off'">
              <div class="sd-field">
                <span :id="`${id}-where`" class="sd-label">Where</span>
                <div class="sd-pills" role="group" :aria-labelledby="`${id}-where`">
                  <label v-for="where in (['title', 'description'] as const)" :key="where" class="sd-pill">
                    <input type="checkbox" :checked="draft.detectIn.includes(where)" :data-testid="`cal-in-${where}`" @change="toggleDetectIn(where)">
                    <span class="face">{{ where === 'title' ? 'Title' : 'Description' }}</span>
                  </label>
                </div>
                <p v-if="error('detect_in')" class="sd-error" data-testid="field-error-detect-in">
                  Where to look {{ error('detect_in') }}
                </p>
              </div>
              <div class="sd-field">
                <button type="button" class="sd-switch" role="switch" :aria-checked="draft.stripNames" aria-labelledby="cal-strip-label" data-testid="cal-strip" @click="draft.stripNames = !draft.stripNames">
                  <span class="track" aria-hidden="true"><span class="knob" /></span>
                  <span id="cal-strip-label">Hide the names</span>
                </button>
                <p class="sd-hint">
                  Show "Swimming", not "Theo: Swimming", once the name has told whose event it is.
                </p>
              </div>
            </template>
          </section>

          <section class="group" :aria-labelledby="`${id}-rules`">
            <h3 :id="`${id}-rules`" class="subhead">
              Rules
            </h3>
            <p class="sd-hint">
              A rule gives the events it matches people, an icon, a title casing, or a mix of them, by their text, the time they start or their day. They are tried in order, and the first matching rule with an icon or a casing decides it, so the order matters.
            </p>
            <ol v-if="draft.rules.length > 0" class="rules" data-testid="rules">
              <RuleEditor
                v-for="(rule, index) in draft.rules"
                :key="rule.key"
                v-model="draft.rules[index]!"
                :index="index"
                :count="draft.rules.length"
                :audience="audience"
                :errors="calendarRuleErrors(shown, index)"
                :disabled="write.saving.value"
                @move="calendarMoveRule(draft.rules, index, $event)"
                @remove="removeRule(index)"
              />
            </ol>
            <p v-else class="sd-hint" data-testid="no-rules">
              No rules yet.
            </p>
            <div>
              <SettingsPillButton :disabled="write.saving.value" data-testid="add-rule" @click="addRule">
                <AppIcon :icon="Plus" :size="20" />
                Add rule
              </SettingsPillButton>
            </div>
          </section>
        </div>

        <SettingsNotice v-for="problem in write.problems.value" :key="problem" tone="error" data-testid="editor-problem">
          {{ problem }}
        </SettingsNotice>
        <SettingsNotice v-if="write.outcome.value?.tone === 'error'" tone="error" data-testid="editor-outcome">
          {{ write.outcome.value.text }}
        </SettingsNotice>

        <div class="foot">
          <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
          <div class="buttons">
            <SettingsPillButton :disabled="write.saving.value" data-testid="editor-cancel" @click="emit('cancel')">
              {{ dirty ? 'Close without saving' : 'Close' }}
            </SettingsPillButton>
            <SettingsPillButton v-if="!isNew" :disabled="write.saving.value" data-testid="cal-remove" @click="confirmRemove = true">
              <AppIcon :icon="Trash2" :size="20" />
              Remove calendar
            </SettingsPillButton>
          </div>
        </div>
      </template>

      <div v-else-if="loadError" class="buttons">
        <SettingsPillButton data-testid="editor-cancel" @click="emit('cancel')">
          Close
        </SettingsPillButton>
      </div>
    </SettingsCard>

    <SettingsConfirmDialog
      v-if="confirmRemove"
      title="Remove this calendar?"
      :message="`${saved?.name ?? props.calendarId} will be removed, and its events leave the wall.`"
      confirm-label="Remove"
      tone="danger"
      :busy="write.saving.value"
      @confirm="remove"
      @cancel="confirmRemove = false"
    />
  </form>
</template>

<style scoped>
.editor {
  min-width: 0;
}

.top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
}

.heading {
  margin: 0;
  overflow-wrap: anywhere;
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: 400;
  line-height: 1.1;
}

.loading {
  margin: 0;
  color: var(--muted);
  font-size: 17px;
  font-weight: 600;
}

.form {
  display: flex;
  flex-direction: column;
  gap: 28px;
  min-width: 0;
}

.group {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.subhead {
  margin: 0;
  font-family: var(--font-display);
  font-size: 24px;
  font-weight: 400;
}

.optional {
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
}

.row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px 20px;
}

.person-pick {
  display: flex;
  align-items: center;
  gap: 12px;
}

.person-pick .sd-select {
  flex: 1;
}

.host {
  margin: -6px 0 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
}

.poll {
  max-width: 360px;
}

.poll-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  gap: 12px;
}

.rules {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin: 0;
  padding: 0;
}

.foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

@media (max-width: 640px) {
  .row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
