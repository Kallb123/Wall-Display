<script setup lang="ts">
import { ChevronDown, Plus, RefreshCw, Trash2 } from 'lucide-vue-next'
import { OVERLAY_SIZES } from '../../../shared/sizes'
import { WEEKDAYS } from '../../../shared/schedule-windows'
import { MAX_COUNTDOWN_MINUTES, MAX_TILE_CONDITIONS, MAX_TILE_LABEL, TILE_ICONS, TILE_TEXT_PARTS, tileBodySchema } from '../../../shared/tiles'
import type { SavedTile, TileBody, TileBodyInput, TileCheck } from '../../../shared/tiles'
import {
  CONDITION_TYPE_LABELS,
  TEXT_PART_LABELS,
  TEXT_WEIGHT_LABELS,
  TILE_ICON_LABELS,
  WEEKDAY_LABELS,
  detailReadOf,
  emptyTileDraft,
  newConditionDraft,
  previewShowsNow,
  previewTile,
  readingsOfChecks,
  tileDraftErrors,
  tileDraftOf,
  tileInputOf,
  underlineEntityOf,
} from '~/utils/tileEditor'
import type { ConditionDraft, TileConditionType, TileDraft } from '~/utils/tileEditor'
import { OVERLAY_SIZE_LABELS } from '~/utils/layoutEditor'
import { TILE_ICON_COMPONENTS } from '~/utils/tiles'
import TileCard from '../views/TileCard.vue'
import '~/assets/special-days-form.css'

// The form for one Home Assistant tile (Settings › Tiles, issue 73): what it
// reads, how it looks, when it shows and where. Beside the form is the card as
// the wall would draw it, with the entity's value once "Read now" has asked
// Home Assistant for it, and whether its conditions hold right now. What is
// wrong with the form is found with the server's own schema and shown by the
// field once Save has been tried. The page owns the requests: this hands the
// input up, and asks the page to read an entity.

const props = defineProps<{
  /** The tile being changed, or null for a new one. */
  tile: SavedTile | null
  /** The displays a tile can show on. */
  displays: { id: string, name: string }[]
  /** Whether Home Assistant is set up, so "Read now" can work. */
  homeassistant: boolean
  /** Reads an entity now, for the preview. Resolves with what Home Assistant said, a refusal in words, or null while a PIN is asked for. */
  check: (entityId: string, attribute: string | undefined) => Promise<{ check: TileCheck } | { error: string } | null>
  /** A save is under way. */
  busy?: boolean
  /** Why the server refused the last save. */
  serverError?: string | null
  /** The display's time zone, for the time conditions in the preview. The browser's when left out. */
  timeZone?: string
}>()

const emit = defineEmits<{
  save: [input: TileBodyInput]
  cancel: []
}>()

const id = useId()
const draft = ref<TileDraft>(props.tile ? tileDraftOf(props.tile) : emptyTileDraft())
const submitted = ref(false)

const errors = computed(() => tileDraftErrors(draft.value))
const visible = computed<Record<string, string>>(() => submitted.value ? errors.value : {})

// Reading the entity

/** The last reading of an entity the form names, and how to ask for another. */
function useEntityCheck() {
  const checked = ref<TileCheck | null>(null)
  const error = ref<string | null>(null)
  const checking = ref(false)

  async function read(entityId: string, attribute: string) {
    if (!entityId || checking.value) return
    checking.value = true
    error.value = null
    try {
      const answer = await props.check(entityId, attribute.trim() || undefined)
      if (!answer) return
      checked.value = 'check' in answer ? answer.check : null
      error.value = 'error' in answer ? answer.error : null
    } finally {
      checking.value = false
    }
  }
  return { checked, error, checking, read }
}

const { checked, error: checkError, checking, read: readEntity } = useEntityCheck()
const { checked: detailChecked, error: detailError, read: readDetailEntity } = useEntityCheck()
const { checked: underlineChecked, error: underlineError, checking: underlineChecking, read: readUnderlineEntity } = useEntityCheck()

/** The reading is for the entity the form names now, so a reading of another doesn't show. */
const reading = computed(() => checked.value && checked.value.entity_id === draft.value.entityId.trim() ? checked.value.reading : null)

/** Reads the tile's entity and, when it has one, its second line. */
async function readNow() {
  const detail = detailReadOf(draft.value)
  await Promise.all([
    readEntity(draft.value.entityId.trim(), draft.value.attribute),
    detail && readDetailEntity(detail.entityId, detail.attribute),
  ])
  if (reading.value && !draft.value.label.trim() && checked.value?.name) draft.value.label = checked.value.name.slice(0, MAX_TILE_LABEL)
}

const underlineEntity = computed(() => underlineEntityOf(draft.value))
/** The underline's own reading, while it is for the entity the form names now. */
const underlineReading = computed(() => underlineChecked.value?.entity_id === underlineEntity.value ? underlineChecked.value : null)
const readUnderline = () => readUnderlineEntity(underlineEntity.value, draft.value.underlineAttribute)

// The preview

const now = useNow(30_000)
const preview = computed(() => previewTile(draft.value, readingsOfChecks([checked.value, detailChecked.value, underlineChecked.value]), now.value))
const zone = computed(() => props.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
const showsNow = computed(() => previewShowsNow(draft.value, checked.value, now.value, zone.value))

// The icon

/** What the emoji box holds: the icon when it is not a named one. */
const emoji = computed({
  get: () => (TILE_ICONS as readonly string[]).includes(draft.value.icon) ? '' : draft.value.icon,
  set: (value: string) => { draft.value.icon = value.trim() },
})

// The friendly words for states

let stateKey = 0
function addStateWord() {
  draft.value.states.push({ key: --stateKey, from: '', to: '' })
}

// Conditions

const newConditionType = ref<TileConditionType>('state')

function addCondition() {
  if (draft.value.conditions.length >= MAX_TILE_CONDITIONS) return
  draft.value.conditions.push(newConditionDraft(newConditionType.value))
}

function changeType(condition: ConditionDraft, type: TileConditionType) {
  Object.assign(condition, { ...newConditionDraft(type), key: condition.key })
}

function toggleWeekday(condition: ConditionDraft, day: string) {
  condition.weekdays = condition.weekdays.includes(day) ? condition.weekdays.filter(other => other !== day) : [...condition.weekdays, day]
}

/** A condition's error, by its field, or the condition's own (one that misses both bounds, say). */
const conditionError = (index: number, field?: string) => field ? visible.value[`conditions.${index}.${field}`] : visible.value[`conditions.${index}`]

// Displays

function toggleDisplay(displayId: string) {
  draft.value.displays = draft.value.displays.includes(displayId)
    ? draft.value.displays.filter(other => other !== displayId)
    : props.displays.map(display => display.id).filter(other => other === displayId || draft.value.displays.includes(other))
}

// The code (issue 202): the body the form sends, as YAML or JSON. Once what is typed passes, it is the draft.

const { mode } = useEditorMode()
const codeInvalid = ref(false)
const input = computed(() => tileInputOf(draft.value))
/** The form's own checks, beyond the schema's, for the code to show. */
const codeProblems = computed(() => Object.entries(errors.value).map(([path, message]) => `${path}: ${message}`))

function applyCode(body: unknown) {
  draft.value = tileDraftOf({ ...(body as TileBody), id: props.tile?.id ?? '' } as SavedTile)
}

function save() {
  submitted.value = true
  if (Object.keys(errors.value).length > 0 || (mode.value === 'code' && codeInvalid.value)) return
  emit('save', input.value)
}

/** The attributes the last check found, for the attribute boxes to offer. */
const attributeChoices = computed(() => checked.value?.attributes ?? [])
</script>

<template>
  <form class="editor" novalidate data-testid="tile-editor" @submit.prevent="save">
    <SettingsCard>
      <div class="mode">
        <SettingsModeSwitch v-model="mode" />
      </div>
      <div class="layout">
        <SettingsCodeView
          v-if="mode === 'code'"
          kind="tile"
          label="The tile"
          :value="input"
          :schema="tileBodySchema"
          :checks="codeProblems"
          @update="applyCode"
          @invalid="codeInvalid = $event"
        />
        <div v-else class="form">
          <section class="group" :aria-labelledby="`${id}-what`">
            <h3 :id="`${id}-what`" class="subhead">
              What it shows
            </h3>

            <div class="row two">
              <div class="sd-field">
                <label :for="`${id}-entity`" class="sd-label">Entity</label>
                <input
                  :id="`${id}-entity`"
                  v-model="draft.entityId"
                  class="sd-input"
                  type="text"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  placeholder="sensor.outside_temperature"
                  :aria-invalid="visible.entity_id ? 'true' : undefined"
                  :aria-describedby="visible.entity_id ? `${id}-entity-error` : undefined"
                  data-testid="tile-entity"
                >
                <p v-if="visible.entity_id" :id="`${id}-entity-error`" class="sd-error" data-testid="tile-entity-error">
                  Entity {{ visible.entity_id }}
                </p>
              </div>
              <div class="sd-field">
                <label :for="`${id}-attribute`" class="sd-label">Attribute <span class="optional">optional</span></label>
                <input
                  :id="`${id}-attribute`"
                  v-model="draft.attribute"
                  class="sd-input"
                  type="text"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  placeholder="The state"
                  :list="`${id}-attributes`"
                  :aria-invalid="visible.attribute ? 'true' : undefined"
                  data-testid="tile-attribute"
                >
                <p v-if="visible.attribute" class="sd-error" data-testid="tile-attribute-error">
                  Attribute {{ visible.attribute }}
                </p>
                <p v-else class="sd-hint">
                  Show an attribute, such as a media player's <code>media_title</code>, in place of the state.
                </p>
              </div>
            </div>
            <datalist :id="`${id}-attributes`">
              <option v-for="name in attributeChoices" :key="name" :value="name" />
            </datalist>

            <div class="row two">
              <div class="sd-field">
                <label :for="`${id}-detail-attribute`" class="sd-label">Second line <span class="optional">optional</span></label>
                <input
                  :id="`${id}-detail-attribute`"
                  v-model="draft.detailAttribute"
                  class="sd-input"
                  type="text"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  :placeholder="draft.detailEntityId.trim() ? 'The state' : 'None'"
                  :list="draft.detailEntityId.trim() ? undefined : `${id}-attributes`"
                  :aria-invalid="visible['detail.attribute'] ? 'true' : undefined"
                  data-testid="tile-detail-attribute"
                >
                <p v-if="visible['detail.attribute']" class="sd-error" data-testid="tile-detail-error">
                  Second line {{ visible['detail.attribute'] }}
                </p>
                <p v-else class="sd-hint">
                  An attribute to show smaller under the value, such as <code>media_artist</code> under a song.
                </p>
              </div>
              <div class="sd-field">
                <label :for="`${id}-detail-entity`" class="sd-label">Second line's entity <span class="optional">optional</span></label>
                <input
                  :id="`${id}-detail-entity`"
                  v-model="draft.detailEntityId"
                  class="sd-input"
                  type="text"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  :placeholder="draft.entityId.trim() || 'The tile\'s own'"
                  :aria-invalid="visible['detail.entity_id'] ? 'true' : undefined"
                  data-testid="tile-detail-entity"
                >
                <p v-if="visible['detail.entity_id']" class="sd-error" data-testid="tile-detail-error">
                  Entity {{ visible['detail.entity_id'] }}
                </p>
                <p v-else-if="detailError" class="sd-error" data-testid="tile-detail-read-error">
                  {{ detailError }}
                </p>
              </div>
            </div>

            <div class="read">
              <SettingsPillButton :disabled="!homeassistant || !draft.entityId.trim() || checking" data-testid="tile-read" @click="readNow">
                <AppIcon :icon="RefreshCw" :size="20" />
                {{ checking ? 'Reading…' : 'Read now' }}
              </SettingsPillButton>
              <p v-if="!homeassistant" class="sd-hint" data-testid="tile-no-ha">
                Home Assistant isn't set up, so the tile can be saved but nothing reads it yet. Add a <code>homeassistant</code> block to the config.
              </p>
              <p v-else-if="checkError" class="sd-error" data-testid="tile-read-error">
                {{ checkError }}
              </p>
              <p v-else-if="checked" class="sd-hint" data-testid="tile-read-result">
                <template v-if="checked.name">
                  {{ checked.name }}:
                </template>
                <code>{{ checked.reading.state }}</code><template v-if="checked.reading.unit">
                  {{ checked.reading.unit }}
                </template>
              </p>
              <p v-else class="sd-hint">
                Ask Home Assistant for the entity's value, to see it on the card and to check the name.
              </p>
            </div>

            <div class="sd-field">
              <label :for="`${id}-label`" class="sd-label">Label</label>
              <input
                :id="`${id}-label`"
                v-model="draft.label"
                class="sd-input"
                type="text"
                autocomplete="off"
                :maxlength="MAX_TILE_LABEL"
                placeholder="Outside"
                :aria-invalid="visible.label ? 'true' : undefined"
                :aria-describedby="visible.label ? `${id}-label-error` : undefined"
                data-testid="tile-label"
              >
              <p v-if="visible.label" :id="`${id}-label-error`" class="sd-error" data-testid="tile-label-error">
                Label {{ visible.label }}
              </p>
              <p v-else-if="tile" class="sd-hint" data-testid="tile-id">
                Its id is <code>{{ tile.id }}</code>. It stays the same if you change the label.
              </p>
            </div>

            <div class="sd-field">
              <span class="sd-label">Time left</span>
              <button type="button" class="sd-switch" role="switch" :aria-checked="draft.countdown" data-testid="tile-countdown" @click="draft.countdown = !draft.countdown">
                <span class="track"><span class="knob" /></span>
                Count down to when it finishes
              </button>
              <p class="sd-hint">
                For a <code>timer</code> helper, or an entity whose value is a time, such as when the washing machine finishes or started. The tile shows only while there is time left.
              </p>
            </div>
            <div v-if="draft.countdown" class="sd-field">
              <label :for="`${id}-countdown-minutes`" class="sd-label">Minutes it runs for <span class="optional">optional</span></label>
              <input
                :id="`${id}-countdown-minutes`"
                v-model="draft.countdownMinutes"
                class="sd-input"
                type="number"
                inputmode="numeric"
                min="1"
                :max="MAX_COUNTDOWN_MINUTES"
                step="1"
                placeholder="The time is when it finishes"
                :aria-invalid="visible['countdown.minutes'] ? 'true' : undefined"
                data-testid="tile-countdown-minutes"
              >
              <p v-if="visible['countdown.minutes']" class="sd-error" data-testid="tile-countdown-minutes-error">
                Minutes {{ visible['countdown.minutes'] }}
              </p>
              <p v-else class="sd-hint">
                Fill this in only when the entity's time is when it started, such as 90 for a 90 minute wash.
              </p>
            </div>

            <div v-if="!draft.countdown" class="row three">
              <div class="sd-field">
                <label :for="`${id}-decimals`" class="sd-label">Decimal places <span class="optional">optional</span></label>
                <input
                  :id="`${id}-decimals`"
                  v-model="draft.decimals"
                  class="sd-input"
                  type="number"
                  inputmode="numeric"
                  min="0"
                  max="4"
                  step="1"
                  placeholder="As it comes"
                  :aria-invalid="visible.decimals ? 'true' : undefined"
                  data-testid="tile-decimals"
                >
                <p v-if="visible.decimals" class="sd-error" data-testid="tile-decimals-error">
                  Decimal places {{ visible.decimals }}
                </p>
              </div>
              <div class="sd-field unit">
                <span class="sd-label">Unit</span>
                <button type="button" class="sd-switch" role="switch" :aria-checked="draft.ownUnit" data-testid="tile-own-unit" @click="draft.ownUnit = !draft.ownUnit">
                  <span class="track"><span class="knob" /></span>
                  {{ draft.ownUnit ? 'Its own' : 'The entity\'s' }}
                </button>
                <input
                  v-if="draft.ownUnit"
                  v-model="draft.unit"
                  class="sd-input"
                  type="text"
                  autocomplete="off"
                  maxlength="12"
                  placeholder="None"
                  aria-label="Unit"
                  :aria-invalid="visible.unit ? 'true' : undefined"
                  data-testid="tile-unit"
                >
                <p v-if="visible.unit" class="sd-error" data-testid="tile-unit-error">
                  Unit {{ visible.unit }}
                </p>
              </div>
            </div>

            <div v-if="!draft.countdown" class="sd-field">
              <span class="sd-label">Words for states <span class="optional">optional</span></span>
              <p class="sd-hint">
                Show friendly words in place of raw states, such as "Running" for <code>on</code>. A state not listed is shown as it is.
              </p>
              <ul v-if="draft.states.length > 0" class="words">
                <li v-for="(word, index) in draft.states" :key="word.key" class="word" data-testid="tile-state-word">
                  <input v-model="word.from" class="sd-input" type="text" autocomplete="off" autocapitalize="off" placeholder="on" :aria-label="`State ${index + 1}`" data-testid="tile-state-from">
                  <span class="arrow" aria-hidden="true">→</span>
                  <input v-model="word.to" class="sd-input" type="text" autocomplete="off" :maxlength="MAX_TILE_LABEL" placeholder="Running" :aria-label="`Words for state ${index + 1}`" data-testid="tile-state-to">
                  <button type="button" class="tool" :aria-label="`Remove state ${index + 1}`" data-testid="tile-state-remove" @click="draft.states.splice(index, 1)">
                    <AppIcon :icon="Trash2" :size="20" />
                  </button>
                </li>
              </ul>
              <p v-if="visible.states || Object.keys(visible).some(path => path.startsWith('states.'))" class="sd-error" data-testid="tile-states-error">
                Words for states {{ visible.states ?? Object.entries(visible).find(([path]) => path.startsWith('states.'))?.[1] }}
              </p>
              <div>
                <SettingsPillButton data-testid="tile-add-state" @click="addStateWord">
                  <AppIcon :icon="Plus" :size="20" />
                  Add words
                </SettingsPillButton>
              </div>
            </div>
          </section>

          <section class="group" :aria-labelledby="`${id}-look`">
            <h3 :id="`${id}-look`" class="subhead">
              How it looks
            </h3>

            <div class="sd-field">
              <span :id="`${id}-icon-label`" class="sd-label">Icon</span>
              <div class="icons" role="radiogroup" :aria-labelledby="`${id}-icon-label`" data-testid="tile-icons">
                <label class="icon-choice">
                  <input v-model="draft.icon" type="radio" :name="`${id}-icon`" value="" data-testid="tile-icon-none">
                  <span class="face none">None</span>
                </label>
                <label v-for="name in TILE_ICONS" :key="name" class="icon-choice" :title="TILE_ICON_LABELS[name]">
                  <input v-model="draft.icon" type="radio" :name="`${id}-icon`" :value="name" :aria-label="TILE_ICON_LABELS[name]" :data-testid="`tile-icon-${name}`">
                  <span class="face"><component :is="TILE_ICON_COMPONENTS[name]" :size="24" :stroke-width="2.25" /></span>
                </label>
              </div>
              <div class="emoji-row">
                <label :for="`${id}-emoji`" class="emoji-label">Or an emoji</label>
                <input
                  :id="`${id}-emoji`"
                  v-model="emoji"
                  class="sd-input emoji-input"
                  type="text"
                  autocomplete="off"
                  maxlength="16"
                  placeholder="None"
                  :aria-invalid="visible.icon ? 'true' : undefined"
                  data-testid="tile-emoji"
                >
              </div>
              <p v-if="visible.icon" class="sd-error" data-testid="tile-icon-error">
                The icon must be a single emoji or one of the icons above.
              </p>
            </div>

            <div class="row two">
              <div class="sd-field">
                <span class="sd-label">Colour</span>
                <div class="colour">
                  <button type="button" class="sd-switch" role="switch" :aria-checked="draft.tinted" data-testid="tile-tinted" @click="draft.tinted = !draft.tinted">
                    <span class="track"><span class="knob" /></span>
                    {{ draft.tinted ? 'Tinted' : 'The theme\'s' }}
                  </button>
                  <input v-if="draft.tinted" v-model="draft.colour" class="swatch" type="color" aria-label="Tint" data-testid="tile-colour">
                </div>
                <p class="sd-hint">
                  Tints the icon, the value and the underline.
                </p>
              </div>
            </div>

            <div class="sd-field">
              <span class="sd-label">Text</span>
              <ul class="text-styles" data-testid="tile-text-styles">
                <li v-for="part in TILE_TEXT_PARTS" :key="part" class="text-style">
                  <span class="part">{{ TEXT_PART_LABELS[part] }}</span>
                  <span class="sd-select">
                    <select v-model="draft.textStyles[part].size" class="sd-input" :aria-label="`${TEXT_PART_LABELS[part]} size`" :data-testid="`tile-text-${part}-size`">
                      <option v-for="size in OVERLAY_SIZES" :key="size" :value="size">
                        {{ OVERLAY_SIZE_LABELS[size] }}
                      </option>
                    </select>
                    <AppIcon :icon="ChevronDown" :size="22" />
                  </span>
                  <span class="sd-select">
                    <select v-model="draft.textStyles[part].weight" class="sd-input" :aria-label="`${TEXT_PART_LABELS[part]} weight`" :data-testid="`tile-text-${part}-weight`">
                      <option v-for="(label, weight) in TEXT_WEIGHT_LABELS" :key="weight" :value="weight">
                        {{ label }}
                      </option>
                    </select>
                    <AppIcon :icon="ChevronDown" :size="22" />
                  </span>
                  <button type="button" class="sd-switch" role="switch" :aria-checked="draft.textStyles[part].dimmed" :aria-label="`Dim the ${TEXT_PART_LABELS[part].toLowerCase()}`" :data-testid="`tile-text-${part}-dimmed`" @click="draft.textStyles[part].dimmed = !draft.textStyles[part].dimmed">
                    <span class="track"><span class="knob" /></span>
                    Dimmed
                  </button>
                </li>
              </ul>
              <p class="sd-hint">
                M is each part's usual size, and the unit grows and shrinks with the value. This goes with the tile into every layout, where the size of the whole tile is set.
              </p>
            </div>

            <div class="sd-field">
              <span class="sd-label">Underline</span>
              <button type="button" class="sd-switch" role="switch" :aria-checked="draft.underline" data-testid="tile-underline-switch" @click="draft.underline = !draft.underline">
                <span class="track"><span class="knob" /></span>
                Draw a bar that fills up
              </button>
              <p class="sd-hint">
                A thin bar along the bottom of the tile for a second number, such as the solar power now under the energy made today.
              </p>
            </div>
            <template v-if="draft.underline">
              <div class="row two">
                <div class="sd-field">
                  <label :for="`${id}-underline-entity`" class="sd-label">Entity it follows <span class="optional">optional</span></label>
                  <input
                    :id="`${id}-underline-entity`"
                    v-model="draft.underlineEntityId"
                    class="sd-input"
                    type="text"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    :placeholder="draft.entityId.trim() || 'The tile\'s own'"
                    :aria-invalid="visible['underline.entity_id'] ? 'true' : undefined"
                    data-testid="tile-underline-entity"
                  >
                  <p v-if="visible['underline.entity_id']" class="sd-error" data-testid="tile-underline-error">
                    Entity {{ visible['underline.entity_id'] }}
                  </p>
                </div>
                <div class="sd-field">
                  <label :for="`${id}-underline-attribute`" class="sd-label">Attribute <span class="optional">optional</span></label>
                  <input
                    :id="`${id}-underline-attribute`"
                    v-model="draft.underlineAttribute"
                    class="sd-input"
                    type="text"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder="The state"
                    :list="`${id}-underline-attributes`"
                    :aria-invalid="visible['underline.attribute'] ? 'true' : undefined"
                    data-testid="tile-underline-attribute"
                  >
                  <p v-if="visible['underline.attribute']" class="sd-error" data-testid="tile-underline-error">
                    Attribute {{ visible['underline.attribute'] }}
                  </p>
                </div>
                <div class="sd-field">
                  <label :for="`${id}-underline-min`" class="sd-label">Minimum</label>
                  <input :id="`${id}-underline-min`" v-model="draft.underlineMin" class="sd-input" type="number" inputmode="decimal" step="any" placeholder="0" :aria-invalid="visible['underline.min'] ? 'true' : undefined" data-testid="tile-underline-min">
                  <p v-if="visible['underline.min']" class="sd-error" data-testid="tile-underline-error">
                    Minimum {{ visible['underline.min'] }}
                  </p>
                </div>
                <div class="sd-field">
                  <label :for="`${id}-underline-max`" class="sd-label">Maximum</label>
                  <input :id="`${id}-underline-max`" v-model="draft.underlineMax" class="sd-input" type="number" inputmode="decimal" step="any" placeholder="4000" :aria-invalid="visible['underline.max'] ? 'true' : undefined" data-testid="tile-underline-max">
                  <p v-if="visible['underline.max']" class="sd-error" data-testid="tile-underline-error">
                    Maximum {{ visible['underline.max'] }}
                  </p>
                </div>
                <p class="sd-hint wide">
                  The bar is empty at the minimum and full at the maximum, both in the entity's own unit.
                </p>
              </div>
              <datalist :id="`${id}-underline-attributes`">
                <option v-for="name in underlineReading?.attributes ?? []" :key="name" :value="name" />
              </datalist>
              <div class="read">
                <SettingsPillButton :disabled="!homeassistant || !underlineEntity || underlineChecking" data-testid="tile-underline-read" @click="readUnderline">
                  <AppIcon :icon="RefreshCw" :size="20" />
                  {{ underlineChecking ? 'Reading…' : 'Read now' }}
                </SettingsPillButton>
                <p v-if="underlineError" class="sd-error" data-testid="tile-underline-read-error">
                  {{ underlineError }}
                </p>
                <p v-else-if="underlineReading" class="sd-hint" data-testid="tile-underline-read-result">
                  <template v-if="underlineReading.name">
                    {{ underlineReading.name }}:
                  </template>
                  <code>{{ draft.underlineAttribute.trim() ? underlineReading.reading.attributes[draft.underlineAttribute.trim()] ?? 'not read' : underlineReading.reading.state }}</code><template v-if="underlineReading.reading.unit && !draft.underlineAttribute.trim()">
                    {{ underlineReading.reading.unit }}
                  </template>
                </p>
                <p v-else class="sd-hint">
                  Read its value now, to see the bar on the card and to check the unit.
                </p>
              </div>
            </template>
          </section>

          <section class="group" :aria-labelledby="`${id}-when`" data-testid="tile-conditions">
            <h3 :id="`${id}-when`" class="subhead">
              When it shows
            </h3>
            <p class="sd-hint">
              {{ draft.conditions.length === 0 ? (draft.countdown ? 'With no conditions the tile shows whenever there is time left.' : 'With no conditions the tile always shows.') : 'The tile shows only while every condition holds.' }}
            </p>

            <ol v-if="draft.conditions.length > 0" class="conditions">
              <li v-for="(condition, index) in draft.conditions" :key="condition.key" class="condition" :data-type="condition.type" data-testid="tile-condition">
                <div class="condition-head">
                  <span class="sd-select type">
                    <select :value="condition.type" class="sd-input" :aria-label="`Condition ${index + 1}`" data-testid="condition-type" @change="changeType(condition, ($event.target as HTMLSelectElement).value as TileConditionType)">
                      <option v-for="(label, type) in CONDITION_TYPE_LABELS" :key="type" :value="type">
                        {{ label }}
                      </option>
                    </select>
                    <AppIcon :icon="ChevronDown" :size="22" />
                  </span>
                  <button type="button" class="tool" :aria-label="`Remove condition ${index + 1}`" data-testid="condition-remove" @click="draft.conditions.splice(index, 1)">
                    <AppIcon :icon="Trash2" :size="20" />
                  </button>
                </div>

                <div v-if="condition.type !== 'time'" class="row two">
                  <div class="sd-field">
                    <label :for="`${id}-${condition.key}-entity`" class="sd-label">Entity <span class="optional">optional</span></label>
                    <input
                      :id="`${id}-${condition.key}-entity`"
                      v-model="condition.entityId"
                      class="sd-input"
                      type="text"
                      autocomplete="off"
                      autocapitalize="off"
                      spellcheck="false"
                      :placeholder="draft.entityId.trim() || 'The tile\'s own'"
                      :aria-invalid="conditionError(index, 'entity_id') ? 'true' : undefined"
                      data-testid="condition-entity"
                    >
                    <p v-if="conditionError(index, 'entity_id')" class="sd-error" data-testid="condition-error">
                      Entity {{ conditionError(index, 'entity_id') }}
                    </p>
                  </div>
                  <div class="sd-field">
                    <label :for="`${id}-${condition.key}-attribute`" class="sd-label">Attribute <span class="optional">optional</span></label>
                    <input
                      :id="`${id}-${condition.key}-attribute`"
                      v-model="condition.attribute"
                      class="sd-input"
                      type="text"
                      autocomplete="off"
                      autocapitalize="off"
                      spellcheck="false"
                      placeholder="The state"
                      :list="condition.entityId.trim() ? undefined : `${id}-attributes`"
                      :aria-invalid="conditionError(index, 'attribute') ? 'true' : undefined"
                      data-testid="condition-attribute"
                    >
                    <p v-if="conditionError(index, 'attribute')" class="sd-error" data-testid="condition-error">
                      Attribute {{ conditionError(index, 'attribute') }}
                    </p>
                  </div>
                </div>

                <div v-if="condition.type === 'state'" class="row two">
                  <div class="sd-field">
                    <label :for="`${id}-${condition.key}-is`" class="sd-label">Is one of</label>
                    <input :id="`${id}-${condition.key}-is`" v-model="condition.is" class="sd-input" type="text" autocomplete="off" autocapitalize="off" placeholder="on, open" data-testid="condition-is">
                  </div>
                  <div class="sd-field">
                    <label :for="`${id}-${condition.key}-not`" class="sd-label">Is none of</label>
                    <input :id="`${id}-${condition.key}-not`" v-model="condition.not" class="sd-input" type="text" autocomplete="off" autocapitalize="off" placeholder="unavailable" data-testid="condition-not">
                  </div>
                  <p class="sd-hint wide">
                    States as Home Assistant writes them, separated by commas: <code>off</code> is not <code>Off</code>.
                  </p>
                </div>

                <div v-else-if="condition.type === 'numeric'" class="row two">
                  <div class="sd-field">
                    <label :for="`${id}-${condition.key}-above`" class="sd-label">Above</label>
                    <input :id="`${id}-${condition.key}-above`" v-model="condition.above" class="sd-input" type="number" inputmode="decimal" step="any" placeholder="No lower bound" :aria-invalid="conditionError(index, 'above') ? 'true' : undefined" data-testid="condition-above">
                    <p v-if="conditionError(index, 'above')" class="sd-error" data-testid="condition-error">
                      Above {{ conditionError(index, 'above') }}
                    </p>
                  </div>
                  <div class="sd-field">
                    <label :for="`${id}-${condition.key}-below`" class="sd-label">Below</label>
                    <input :id="`${id}-${condition.key}-below`" v-model="condition.below" class="sd-input" type="number" inputmode="decimal" step="any" placeholder="No upper bound" :aria-invalid="conditionError(index, 'below') ? 'true' : undefined" data-testid="condition-below">
                    <p v-if="conditionError(index, 'below')" class="sd-error" data-testid="condition-error">
                      Below {{ conditionError(index, 'below') }}
                    </p>
                  </div>
                  <p class="sd-hint wide">
                    Both are strict. A state that isn't a number, such as <code>unavailable</code>, hides the tile.
                  </p>
                </div>

                <template v-else>
                  <div class="row two">
                    <div class="sd-field">
                      <label :for="`${id}-${condition.key}-after`" class="sd-label">From</label>
                      <input :id="`${id}-${condition.key}-after`" v-model="condition.after" class="sd-input" type="time" :aria-invalid="conditionError(index, 'after') ? 'true' : undefined" data-testid="condition-after">
                    </div>
                    <div class="sd-field">
                      <label :for="`${id}-${condition.key}-before`" class="sd-label">Until</label>
                      <input :id="`${id}-${condition.key}-before`" v-model="condition.before" class="sd-input" type="time" :aria-invalid="conditionError(index, 'before') ? 'true' : undefined" data-testid="condition-before">
                      <p v-if="conditionError(index, 'before')" class="sd-error" data-testid="condition-error">
                        Until {{ conditionError(index, 'before') }}
                      </p>
                    </div>
                  </div>
                  <div class="sd-field">
                    <span class="sd-label">On</span>
                    <div class="sd-pills" role="group" :aria-label="`Weekdays of condition ${index + 1}`">
                      <label v-for="day in WEEKDAYS" :key="day" class="sd-pill">
                        <input type="checkbox" :checked="condition.weekdays.includes(day)" :data-testid="`condition-day-${day}`" @change="toggleWeekday(condition, day)">
                        <span class="face">{{ WEEKDAY_LABELS[day] }}</span>
                      </label>
                    </div>
                    <p class="sd-hint">
                      Leave the times empty for all day, and the days unticked for every day. A range that ends earlier than it starts runs over midnight.
                    </p>
                  </div>
                </template>

                <p v-if="conditionError(index)" class="sd-error" data-testid="condition-error">
                  This condition {{ conditionError(index) }}
                </p>
              </li>
            </ol>

            <div v-if="draft.conditions.length < MAX_TILE_CONDITIONS" class="add">
              <span class="sd-select">
                <select v-model="newConditionType" class="sd-input" aria-label="Kind of condition to add" data-testid="condition-add-type">
                  <option v-for="(label, type) in CONDITION_TYPE_LABELS" :key="type" :value="type">
                    {{ label }}
                  </option>
                </select>
                <AppIcon :icon="ChevronDown" :size="22" />
              </span>
              <SettingsPillButton data-testid="condition-add" @click="addCondition">
                <AppIcon :icon="Plus" :size="20" />
                Add condition
              </SettingsPillButton>
            </div>
            <p v-else class="sd-hint" data-testid="conditions-full">
              A tile can have at most {{ MAX_TILE_CONDITIONS }} conditions.
            </p>
          </section>

          <section class="group" :aria-labelledby="`${id}-where`">
            <h3 :id="`${id}-where`" class="subhead">
              Where it shows
            </h3>
            <button type="button" class="sd-switch" role="switch" :aria-checked="draft.allDisplays" data-testid="tile-all-displays" @click="draft.allDisplays = !draft.allDisplays">
              <span class="track"><span class="knob" /></span>
              Every display
            </button>
            <div v-if="!draft.allDisplays" class="sd-pills" role="group" aria-label="Displays" data-testid="tile-displays">
              <label v-for="display in displays" :key="display.id" class="sd-pill">
                <input type="checkbox" :checked="draft.displays.includes(display.id)" :data-testid="`tile-display-${display.id}`" @change="toggleDisplay(display.id)">
                <span class="face">{{ display.name }}</span>
              </label>
            </div>
            <p v-if="visible.displays" class="sd-error" data-testid="tile-displays-error">
              Choose at least one display, or switch on Every display.
            </p>
            <p class="sd-hint">
              A tile shows in the Tiles pane of a custom layout, on the displays chosen here.
            </p>
          </section>
        </div>

        <aside class="preview" aria-label="Preview" data-testid="tile-editor-preview">
          <p class="preview-title">
            Preview
          </p>
          <div class="stage">
            <div class="scaled">
              <TileCard :tile="preview" />
            </div>
          </div>
          <p v-if="showsNow && !showsNow.shows" class="sd-hint" data-testid="tile-preview-hidden">
            Hidden right now: {{ showsNow.failing === null ? 'there is no time left to count.' : `condition ${showsNow.failing + 1} doesn't hold.` }}
          </p>
          <p v-else-if="showsNow && draft.conditions.length > 0" class="sd-hint" data-testid="tile-preview-shows">
            Its conditions hold right now{{ reading ? '' : ', as far as the time goes' }}.
          </p>
          <p class="sd-hint">
            Shrunk to fit here. On the wall the Tiles pane shrinks its tiles only when they don't fit.
          </p>
        </aside>
      </div>

      <SettingsNotice v-if="serverError" tone="error" data-testid="tile-server-error">
        {{ serverError }}
      </SettingsNotice>

      <div class="actions">
        <SettingsPillButton variant="primary" type="submit" :disabled="busy" data-testid="tile-save">
          {{ busy ? 'Saving…' : 'Save tile' }}
        </SettingsPillButton>
        <SettingsPillButton :disabled="busy" data-testid="tile-cancel" @click="emit('cancel')">
          Cancel
        </SettingsPillButton>
      </div>
    </SettingsCard>
  </form>
</template>

<style scoped>
/* One line for each part of the text: its name, its size, its weight and the switch that dims it. */
.text-styles {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.text-style {
  display: grid;
  grid-template-columns: 6.5em 6em minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
}

.text-style .part {
  font-weight: 600;
}

/* On a phone the name and the switch share a line over the two choices. */
@media (max-width: 640px) {
  .text-style {
    grid-template-columns: 5.5em minmax(0, 1fr);
  }

  .text-style .part {
    grid-row: 1;
    grid-column: 1 / -1;
  }

  .text-style .sd-switch {
    grid-row: 1;
    grid-column: 2;
    justify-self: end;
  }
}

.editor {
  min-width: 0;
}

.mode {
  display: flex;
  justify-content: flex-end;
  margin-bottom: -8px;
}

.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(240px, 320px);
  gap: 28px;
  align-items: start;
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
  gap: 12px;
}

.row.two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.row.three {
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
}

.wide {
  grid-column: 1 / -1;
}

.read {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
}

.read p {
  flex: 1;
  min-width: 200px;
  overflow-wrap: anywhere;
}

.unit .sd-switch {
  align-self: flex-start;
}

.words {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.word {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}

.arrow {
  color: var(--muted);
  font-weight: 700;
}

.tool {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 50%;
  background: none;
  color: var(--text);
  cursor: pointer;
  touch-action: manipulation;
}

.tool:hover:not(:disabled) {
  background: var(--surface);
}

.tool:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.icons {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(48px, 1fr));
  gap: 6px;
}

.icon-choice {
  position: relative;
  display: grid;
}

.icon-choice input {
  position: absolute;
  inset: 0;
  z-index: 1;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

.icon-choice .face {
  display: grid;
  place-items: center;
  height: 48px;
  border: 2px solid var(--line);
  border-radius: 14px;
  background: var(--bg);
  color: var(--text);
}

.icon-choice .face.none {
  font-size: 13px;
  font-weight: 700;
}

.icon-choice:first-child {
  grid-column: span 2;
}

.icon-choice input:checked + .face {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}

.icon-choice input:focus-visible + .face {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.emoji-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.emoji-label {
  font-size: 15px;
  font-weight: 700;
  white-space: nowrap;
}

.emoji-input {
  max-width: 140px;
}

.colour {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.swatch {
  width: 64px;
  height: 44px;
  padding: 2px;
  border: 2px solid var(--line);
  border-radius: 12px;
  background: var(--bg);
  cursor: pointer;
}

.conditions {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.condition {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  border-radius: 24px;
  background: var(--bg);
}

.condition .sd-input {
  background: var(--surface);
}

.condition .sd-pill .face {
  background: var(--surface);
}

.condition .sd-pill input:checked + .face {
  background: var(--accent);
}

.condition-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.condition-head .type {
  flex: 1;
  max-width: 280px;
}

.add {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.add .sd-select {
  flex: 1;
  min-width: 200px;
  max-width: 320px;
}

.preview {
  position: sticky;
  top: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.preview-title {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

/* The card is drawn at the wall's own pixel sizes, and shrunk to fit. */
.stage {
  display: flex;
  justify-content: center;
  overflow: hidden;
  padding: 20px 12px;
  border-radius: 24px;
  background: var(--bg);
}

.scaled {
  display: flex;
  justify-content: center;
  max-width: 250%;
  zoom: 0.4;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 8px;
}

@media (max-width: 860px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .preview {
    position: static;
    order: -1;
  }
}

@media (max-width: 560px) {
  .row.two,
  .row.three {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
