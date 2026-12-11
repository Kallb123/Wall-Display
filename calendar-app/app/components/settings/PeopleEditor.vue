<script setup lang="ts">
import { Check, Palette, Pipette } from 'lucide-vue-next'
import type { PeopleStatus, PersonPreferences, PersonPreferencesEntry } from '../../../shared/settings'
import { PERSON_PALETTE, badgeReadable, isOneCharacter, lookalikeOf, normaliseHex, personUpdate } from '~/utils/personColour'
import { preferenceFailure } from '~/utils/preferences'
import { SERVER_UNREACHABLE } from '~/utils/settings'
import { THEMES, personFill, themeStyle } from '~/utils/themes'
import '~/assets/special-days-form.css'

// The people on the Setup tab, with their colour and initial editable: a
// palette to pick from (or any colour), and a live preview of how their events
// and circle look on the wall in the light and dark themes, beside everyone
// else's. The change is saved on top of config.yaml (which is never written)
// and the walls pick it up straight away. Name and aliases stay in the config,
// as they decide who events are for.

const props = defineProps<{
  /** Each person's aliases, by id, from the Setup status. */
  aliases: Record<string, readonly string[]>
}>()

const people = ref<PersonPreferencesEntry[] | null>(null)
const failed = ref(false)

onMounted(async () => {
  try {
    people.value = (await $fetch<PeopleStatus>('/api/settings/people')).people
  } catch {
    failed.value = true
  }
})

/** The person being edited, and what the form holds for them. */
const openId = ref<string | null>(null)
const draft = ref<PersonPreferences>({ colour: '', initial: '' })
/** The colour box as typed, which may not be a colour yet. */
const hexText = ref('')
const saving = ref(false)
const outcome = ref<{ tone: 'note' | 'error', text: string } | null>(null)
const fieldErrors = ref<Record<string, string>>({})

const pin = usePinRequest(SERVER_UNREACHABLE)

const open = computed(() => people.value?.find(person => person.id === openId.value) ?? null)

function edit(person: PersonPreferencesEntry) {
  if (openId.value === person.id) {
    openId.value = null
    return
  }
  openId.value = person.id
  draft.value = { ...person.values }
  hexText.value = person.values.colour
  outcome.value = null
  fieldErrors.value = {}
}

function pick(colour: string) {
  draft.value = { ...draft.value, colour }
  hexText.value = colour
}

function onColourInput(event: Event) {
  const colour = normaliseHex((event.target as HTMLInputElement).value)
  if (colour) pick(colour)
}

function onHexInput() {
  const colour = normaliseHex(hexText.value)
  if (colour) draft.value = { ...draft.value, colour }
}

const hexInvalid = computed(() => normaliseHex(hexText.value) === null)
const initialInvalid = computed(() => !isOneCharacter(draft.value.initial))

const update = computed(() => open.value ? personUpdate(open.value, draft.value) : null)
const dirty = computed(() => update.value !== null)

/** What each row shows: the draft for the person being edited, so the circle in the list changes as you pick. */
function shown(person: PersonPreferencesEntry): PersonPreferences {
  return person.id === openId.value ? draft.value : person.values
}

/** Everyone, with the draft in place, for the preview's row of circles. */
const everyone = computed(() => (people.value ?? []).map(person => ({ id: person.id, name: person.name, ...shown(person) })))

const others = computed(() => everyone.value.filter(person => person.id !== openId.value))
const lookalike = computed(() => lookalikeOf(draft.value.colour, others.value))
const unreadable = computed(() => !badgeReadable(draft.value.colour))

/** Who already has a palette colour, so the swatch can say so. */
function takenBy(colour: string) {
  return others.value.find(person => person.colour.toUpperCase() === colour)
}

const PREVIEWS = [
  { theme: 'light', label: 'Light' },
  { theme: 'dark', label: 'Dark' },
] as const

const previewStyle = (theme: 'light' | 'dark') => ({ ...themeStyle(THEMES[theme]), 'background': 'var(--bg)', 'color-scheme': theme })

async function save(body = update.value) {
  const person = open.value
  if (!person || !body || saving.value || hexInvalid.value || initialInvalid.value) return
  saving.value = true
  outcome.value = null
  fieldErrors.value = {}
  const url = `/api/settings/people/${encodeURIComponent(person.id)}`
  try {
    // Refused for want of a PIN: the dialog is open, and this runs again once a PIN is accepted.
    const done = await pin.guard(headers => $fetch<PeopleStatus>(url, { method: 'PUT', body, headers }), () => save(body))
    if (done) {
      people.value = done.value.people
      const saved = done.value.people.find(entry => entry.id === person.id)
      if (saved) {
        draft.value = { ...saved.values }
        hexText.value = saved.values.colour
      }
      outcome.value = { tone: 'note', text: 'Saved. The wall picks it up straight away.' }
    }
  } catch (caught) {
    const { status, message, fields } = preferenceFailure(caught)
    if (status === 400) fieldErrors.value = fields
    outcome.value = { tone: 'error', text: status === null ? SERVER_UNREACHABLE : status === 400 ? message ?? 'The server refused those values' : 'The server couldn\'t save those' }
  } finally {
    saving.value = false
  }
}

function discard() {
  if (!open.value) return
  draft.value = { ...open.value.values }
  hexText.value = open.value.values.colour
  fieldErrors.value = {}
}

/** Goes back to what config.yaml says, for both. */
function backToConfig() {
  const person = open.value
  if (!person || person.changed.length === 0) return
  void save({ reset: [...person.changed] })
}

const configText = (person: PersonPreferencesEntry) => `${person.config.colour}, ${person.config.initial}`
const aliasesOf = (id: string) => props.aliases[id] ?? []
</script>

<template>
  <div class="people-editor">
    <p v-if="failed" class="none" data-testid="people-failed">
      {{ SERVER_UNREACHABLE }}
    </p>
    <ul v-else class="list">
      <li v-for="person in people ?? []" :key="person.id" class="person" :class="{ open: openId === person.id }" :data-person="person.id" data-testid="setup-person">
        <div class="item">
          <SettingsPersonBadge :person="shown(person)" :size="36" />
          <div class="item-text">
            <span class="item-title">{{ person.name }} <code class="id">{{ person.id }}</code>
              <span v-if="person.changed.length" class="mark" data-testid="person-changed">Changed</span>
            </span>
            <span v-if="aliasesOf(person.id).length" class="sub">Also {{ aliasesOf(person.id).join(', ') }}</span>
          </div>
          <button
            type="button"
            class="edit"
            :aria-expanded="openId === person.id"
            :aria-controls="`person-editor-${person.id}`"
            data-testid="person-edit"
            @click="edit(person)"
          >
            <AppIcon :icon="Palette" :size="18" />
            {{ openId === person.id ? 'Close' : 'Colour' }}
          </button>
        </div>

        <section v-if="openId === person.id" :id="`person-editor-${person.id}`" class="editor" :aria-label="`${person.name}'s colour`" data-testid="person-editor">
          <div class="controls">
            <div class="sd-field">
              <span :id="`palette-${person.id}`" class="sd-label">Colour</span>
              <div class="palette" role="radiogroup" :aria-labelledby="`palette-${person.id}`" data-testid="palette">
                <button
                  v-for="swatch in PERSON_PALETTE"
                  :key="swatch.colour"
                  type="button"
                  role="radio"
                  class="swatch"
                  :aria-checked="draft.colour === swatch.colour"
                  :aria-label="takenBy(swatch.colour) ? `${swatch.label} (${takenBy(swatch.colour)!.name}'s)` : swatch.label"
                  :title="takenBy(swatch.colour) ? `${swatch.label}, ${takenBy(swatch.colour)!.name}'s` : swatch.label"
                  :style="{ background: swatch.colour }"
                  :data-colour="swatch.colour"
                  data-testid="swatch"
                  @click="pick(swatch.colour)"
                >
                  <AppIcon v-if="draft.colour === swatch.colour" :icon="Check" :size="22" />
                  <span v-else-if="takenBy(swatch.colour)" class="taken" aria-hidden="true">{{ takenBy(swatch.colour)!.initial }}</span>
                </button>
              </div>
            </div>

            <div class="row-fields">
              <div class="sd-field custom">
                <label :for="`hex-${person.id}`" class="sd-label">Any colour</label>
                <div class="custom-row">
                  <label class="picker" :style="{ background: draft.colour }" :title="'Pick any colour'">
                    <AppIcon :icon="Pipette" :size="20" />
                    <input type="color" class="native" :value="draft.colour.toLowerCase()" aria-label="Pick any colour" data-testid="colour-input" @input="onColourInput">
                  </label>
                  <input
                    :id="`hex-${person.id}`"
                    v-model="hexText"
                    class="sd-input hex"
                    spellcheck="false"
                    autocomplete="off"
                    maxlength="7"
                    :aria-invalid="hexInvalid"
                    data-testid="hex-input"
                    @input="onHexInput"
                  >
                </div>
                <p v-if="hexInvalid" class="sd-error" data-testid="field-error">
                  Must be a colour like #C67139
                </p>
                <p v-else-if="fieldErrors.colour" class="sd-error" data-testid="field-error">
                  Colour {{ fieldErrors.colour }}
                </p>
              </div>

              <div class="sd-field initial">
                <label :for="`initial-${person.id}`" class="sd-label">Letter</label>
                <input
                  :id="`initial-${person.id}`"
                  v-model="draft.initial"
                  class="sd-input"
                  autocomplete="off"
                  maxlength="2"
                  :aria-invalid="initialInvalid"
                  data-testid="initial-input"
                >
                <p v-if="initialInvalid" class="sd-error" data-testid="field-error">
                  One character
                </p>
                <p v-else-if="fieldErrors.initial" class="sd-error" data-testid="field-error">
                  Letter {{ fieldErrors.initial }}
                </p>
              </div>
            </div>

            <SettingsNotice v-if="!hexInvalid && unreadable" data-testid="warn-unreadable">
              The letter in {{ person.name }}'s circle is hard to read on a colour this dark. A lighter one works better on the wall.
            </SettingsNotice>
            <SettingsNotice v-if="!hexInvalid && lookalike" data-testid="warn-lookalike">
              This looks a lot like {{ lookalike.name }}'s colour, so their events may be hard to tell apart.
            </SettingsNotice>
          </div>

          <div class="previews" data-testid="preview">
            <div v-for="preview in PREVIEWS" :key="preview.theme" class="preview" :style="previewStyle(preview.theme)" :data-theme="preview.theme">
              <span class="preview-label">{{ preview.label }}</span>
              <div class="tile">
                <span class="tile-date">28</span>
                <div class="bar" :style="{ background: personFill(draft.colour) }" data-testid="preview-bar">
                  <span class="bar-badge" :style="{ background: draft.colour }">{{ draft.initial }}</span>
                  <span class="bar-text">Swimming</span>
                  <span class="bar-time">4:30</span>
                </div>
                <div class="line">
                  <span class="dot" :style="{ background: draft.colour }" />
                  <span>Dentist</span>
                </div>
              </div>
              <div class="all" :aria-label="`Everyone's circles in the ${preview.label.toLowerCase()} theme`">
                <span
                  v-for="someone in everyone"
                  :key="someone.id"
                  class="all-badge"
                  :class="{ current: someone.id === person.id }"
                  :style="{ background: someone.colour }"
                  :title="someone.name"
                >{{ someone.initial }}</span>
              </div>
            </div>
          </div>

          <SettingsNotice v-if="outcome" :tone="outcome.tone" class="outcome" data-testid="person-outcome">
            {{ outcome.text }}
          </SettingsNotice>

          <div class="foot">
            <button
              v-if="person.changed.length"
              type="button"
              class="reset"
              :disabled="saving"
              :aria-label="`Reset ${person.name} to the config's ${configText(person)}`"
              data-testid="person-reset"
              @click="backToConfig"
            >
              Back to the config's colour
            </button>
            <SettingsPreferenceActions :dirty="dirty" :saving="saving" class="actions" @save="save()" @discard="discard" />
          </div>
        </section>
      </li>
    </ul>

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
.list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.person {
  border-top: 2px solid var(--line);
}

.item {
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 52px;
  padding: 8px 0;
}

.item-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}

.item-title {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 17px;
  font-weight: 700;
}

.id {
  padding: 2px 10px;
  border-radius: var(--radius-pill);
  background: var(--bg);
  color: var(--muted);
  font-size: 13px;
  font-weight: 700;
}

.mark {
  display: inline-flex;
  align-items: center;
  min-height: 26px;
  margin-left: 4px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  background: color-mix(in oklch, var(--accent) 22%, var(--surface));
  font-size: 13px;
  font-weight: 700;
  vertical-align: middle;
}

.sub {
  display: block;
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
}

.none {
  margin: 0;
  color: var(--muted);
  font-size: 16px;
  font-weight: 600;
}

.edit {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 18px;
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

.edit[aria-expanded='true'] {
  border-color: var(--accent);
}

.edit:focus-visible,
.swatch:focus-visible,
.reset:focus-visible,
.picker:focus-within {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.editor {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 20px 24px;
  margin: 4px 0 16px;
  padding: 20px 24px;
  border-radius: 24px;
  background: var(--bg);
}

.controls {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.palette {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 8px;
}

.swatch {
  display: grid;
  place-items: center;
  aspect-ratio: 1;
  min-width: 36px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  color: var(--color-neutral-900);
  cursor: pointer;
  touch-action: manipulation;
}

.swatch[aria-checked='true'] {
  box-shadow: 0 0 0 3px var(--bg), 0 0 0 6px var(--text);
}

.taken {
  font-size: 14px;
  font-weight: 700;
  opacity: 0.75;
}

.row-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 110px;
  gap: 16px;
}

.custom-row {
  display: flex;
  gap: 10px;
}

.picker {
  position: relative;
  display: grid;
  flex: none;
  place-items: center;
  width: 48px;
  height: 48px;
  border: 2px solid var(--line);
  border-radius: 16px;
  color: var(--color-neutral-900);
  cursor: pointer;
}

.native {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}

.hex {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  text-transform: uppercase;
}

.initial .sd-input {
  text-align: center;
}

.previews {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-content: start;
}

.preview {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 14px;
  border: 2px solid var(--line);
  border-radius: 20px;
  color: var(--text);
}

.preview-label {
  color: var(--muted);
  font-size: 13px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.tile {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 16px;
  background: var(--tile);
}

.tile-date {
  font-family: var(--font-display);
  font-size: 22px;
  line-height: 1;
}

.bar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 4px 10px 4px 4px;
  border-radius: var(--radius-pill);
  color: var(--bar-text);
  font-size: 15px;
  font-weight: 700;
}

.bar-badge,
.all-badge {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  color: var(--color-neutral-900);
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
}

.bar-text {
  overflow: hidden;
  flex: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bar-time {
  font-weight: 600;
  opacity: 0.8;
}

.line {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 4px;
  font-size: 15px;
  font-weight: 600;
}

.dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
}

.all {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.all-badge.current {
  box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--text);
}

.outcome,
.foot {
  grid-column: 1 / -1;
}

.foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
}

.actions {
  flex: 1;
}

.reset {
  min-height: 44px;
  padding: 0 8px;
  border: 0;
  background: none;
  color: var(--accent-ink);
  font: inherit;
  font-size: 15px;
  font-weight: 700;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}

.reset:disabled {
  opacity: 0.6;
  cursor: default;
}

@media (max-width: 900px) {
  .editor {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 520px) {
  .editor {
    padding: 16px;
  }

  .palette {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .previews,
  .row-fields {
    grid-template-columns: 1fr;
  }
}
</style>
