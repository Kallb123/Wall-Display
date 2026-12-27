<script setup lang="ts">
import { ArrowDown, ArrowUp, Ban, Check, Pipette, Plus, Trash2 } from 'lucide-vue-next'
import type { EventStyleSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { eventStyleErrors, eventStyleSample, eventStylesBody, newEventStyleDraft } from '~/utils/eventStyles'
import { PERSON_PALETTE, normaliseHex } from '~/utils/personColour'
import { THEMES, personFill, themeStyle } from '~/utils/themes'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// The styles for events of every calendar, on the Calendars tab: each matches
// text and gives the events that have it a colour, an emoji, or both. They are
// tried in order, so each can be moved up and down, and saved as one list. A
// save applies at once: the walls read their events again.

const props = defineProps<{
  settings: EventStyleSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: EventStyleSettings] }>()

const id = useId()
const write = useSettingsWrite<EventStyleSettings>(props.pin)
const draftsOf = (settings: EventStyleSettings) => settings.styles.map(style => newEventStyleDraft(style))
const drafts = ref(draftsOf(props.settings))
const submitted = ref(false)
watch(() => props.settings, (next) => {
  drafts.value = draftsOf(next)
})

const body = computed(() => eventStylesBody(drafts.value))
const dirty = computed(() => !sameJson(body.value, eventStylesBody(draftsOf(props.settings))))
const errors = computed<Record<string, string>>(() => ({ ...(submitted.value ? eventStyleErrors(drafts.value) : {}), ...write.fieldErrors.value }))

/** The problems of one style: the server's paths carry its place in the list, so an edit to the list clears them. */
const errorOf = (index: number, key?: string) => errors.value[key ? `styles[${index}].${key}` : `styles[${index}]`]

function add() {
  write.clear()
  submitted.value = false
  drafts.value.push(newEventStyleDraft())
}

function remove(index: number) {
  write.clear()
  drafts.value.splice(index, 1)
}

function move(index: number, by: -1 | 1) {
  write.clear()
  const [moved] = drafts.value.splice(index, 1)
  drafts.value.splice(index + by, 0, moved!)
}

function toggleWhere(index: number, where: 'title' | 'description') {
  const draft = drafts.value[index]!
  draft.matchIn = draft.matchIn.includes(where) ? draft.matchIn.filter(other => other !== where) : [...draft.matchIn, where]
}

const inPalette = (colour: string) => PERSON_PALETTE.some(swatch => swatch.colour === colour)

async function save() {
  submitted.value = true
  if (Object.keys(eventStyleErrors(drafts.value)).length > 0) return
  const saved = await write.run(
    headers => $fetch<EventStyleSettings>('/api/settings/event-styles', { method: 'PUT', body: body.value, headers }),
    answer => emit('saved', answer),
    'Saved. The wall is showing the change.',
  )
  if (saved) submitted.value = false
}

function discard() {
  drafts.value = draftsOf(props.settings)
  submitted.value = false
  write.clear()
}

const PREVIEWS = ['light', 'dark'] as const
const previewStyle = (theme: 'light' | 'dark') => ({ ...themeStyle(THEMES[theme]), 'background': 'var(--bg)', 'color-scheme': theme })
</script>

<template>
  <form class="se-form" aria-label="Event styles" novalidate data-testid="event-styles-form" @submit.prevent="save">
    <p v-if="drafts.length === 0" class="se-none" data-testid="no-event-styles">
      No styles yet. For example, give every event with "food" in its title a green background and a 🍔.
    </p>
    <ol v-else class="styles">
      <li v-for="(draft, index) in drafts" :key="draft.key" class="style" data-testid="event-style">
        <div class="head">
          <div class="sd-field text">
            <label :for="`${id}-${draft.key}-match`" class="sd-label">Events that include</label>
            <input
              :id="`${id}-${draft.key}-match`"
              v-model="draft.match"
              class="sd-input"
              type="text"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder="food"
              :aria-invalid="errorOf(index, 'match') ? 'true' : undefined"
              data-testid="style-match"
            >
          </div>
          <div class="sd-field emoji">
            <label :for="`${id}-${draft.key}-icon`" class="sd-label">Emoji</label>
            <input
              :id="`${id}-${draft.key}-icon`"
              v-model="draft.icon"
              class="sd-input"
              type="text"
              autocomplete="off"
              placeholder="🍔"
              :aria-invalid="errorOf(index, 'icon') ? 'true' : undefined"
              data-testid="style-icon"
            >
          </div>
          <div class="tools">
            <button type="button" class="se-icon-button" :disabled="write.saving.value || index === 0" :aria-label="`Move style ${index + 1} up`" data-testid="style-up" @click="move(index, -1)">
              <AppIcon :icon="ArrowUp" :size="20" />
            </button>
            <button type="button" class="se-icon-button" :disabled="write.saving.value || index === drafts.length - 1" :aria-label="`Move style ${index + 1} down`" data-testid="style-down" @click="move(index, 1)">
              <AppIcon :icon="ArrowDown" :size="20" />
            </button>
            <button type="button" class="se-icon-button" :disabled="write.saving.value" :aria-label="`Remove style ${index + 1}`" data-testid="style-remove" @click="remove(index)">
              <AppIcon :icon="Trash2" :size="20" />
            </button>
          </div>
        </div>
        <p v-if="errorOf(index, 'match')" class="sd-error" data-testid="style-error">
          Text {{ errorOf(index, 'match') }}
        </p>
        <p v-if="errorOf(index, 'icon')" class="sd-error" data-testid="style-error">
          Emoji {{ errorOf(index, 'icon') }}
        </p>

        <div class="sd-field">
          <span :id="`${id}-${draft.key}-where`" class="sd-label">Look in</span>
          <div class="sd-pills" role="group" :aria-labelledby="`${id}-${draft.key}-where`">
            <label v-for="where in (['title', 'description'] as const)" :key="where" class="sd-pill">
              <input type="checkbox" :checked="draft.matchIn.includes(where)" :data-testid="`style-in-${where}`" @change="toggleWhere(index, where)">
              <span class="face">{{ where === 'title' ? 'Title' : 'Description' }}</span>
            </label>
          </div>
          <p v-if="errorOf(index, 'match_in')" class="sd-error" data-testid="style-error">
            Where to look {{ errorOf(index, 'match_in') }}
          </p>
        </div>

        <div class="sd-field">
          <span :id="`${id}-${draft.key}-colour`" class="sd-label">Colour</span>
          <div class="palette" role="radiogroup" :aria-labelledby="`${id}-${draft.key}-colour`">
            <button type="button" role="radio" class="swatch none" :aria-checked="draft.colour === ''" aria-label="No colour" title="No colour" data-testid="style-no-colour" @click="draft.colour = ''">
              <AppIcon :icon="Ban" :size="20" />
            </button>
            <button
              v-for="swatch in PERSON_PALETTE"
              :key="swatch.colour"
              type="button"
              role="radio"
              class="swatch"
              :aria-checked="draft.colour === swatch.colour"
              :aria-label="swatch.label"
              :title="swatch.label"
              :style="{ background: swatch.colour }"
              :data-colour="swatch.colour"
              data-testid="style-swatch"
              @click="draft.colour = swatch.colour"
            >
              <AppIcon v-if="draft.colour === swatch.colour" :icon="Check" :size="22" />
            </button>
            <label class="swatch picker" :class="{ chosen: draft.colour !== '' && !inPalette(draft.colour) }" :style="draft.colour !== '' && !inPalette(draft.colour) ? { background: draft.colour, color: 'var(--color-neutral-900)' } : undefined" title="Any colour">
              <AppIcon :icon="Pipette" :size="20" />
              <input type="color" class="native" :value="(draft.colour || '#6BA368').toLowerCase()" aria-label="Any colour" data-testid="style-colour-input" @input="draft.colour = normaliseHex(($event.target as HTMLInputElement).value) ?? draft.colour">
            </label>
          </div>
          <p v-if="errorOf(index, 'colour')" class="sd-error" data-testid="style-error">
            Colour {{ errorOf(index, 'colour') }}
          </p>
        </div>

        <div class="previews" aria-hidden="true">
          <div v-for="theme in PREVIEWS" :key="theme" class="preview" :style="previewStyle(theme)">
            <span class="bar" :style="{ background: draft.colour ? personFill(draft.colour) : 'var(--surface)' }" data-testid="style-preview">{{ draft.icon.trim() }} {{ eventStyleSample(draft.match) }}</span>
          </div>
        </div>
        <p v-if="errorOf(index)" class="sd-error" data-testid="style-error">
          Style {{ index + 1 }} {{ errorOf(index) }}
        </p>
      </li>
    </ol>
    <p v-if="drafts.length > 0" class="sd-hint">
      Capitals don't matter. Use | between words to match any of them, such as food|dinner|lunch (it is a regular expression). When several styles match an event, the first with a colour and the first with an emoji are used. A title that already starts with an emoji keeps its own.
    </p>
    <div>
      <SettingsPillButton :disabled="write.saving.value" data-testid="add-event-style" @click="add">
        <AppIcon :icon="Plus" :size="20" />
        Add style
      </SettingsPillButton>
    </div>
    <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="event-styles-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions v-if="dirty || drafts.length > 0" :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
  </form>
</template>

<style scoped>
.styles {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.style {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border: 2px solid var(--line);
  border-radius: 24px;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 14px;
}

.text {
  flex: 1;
  min-width: 200px;
}

.emoji {
  width: 90px;
}

.emoji .sd-input {
  text-align: center;
}

.tools {
  display: flex;
  gap: 6px;
}

.palette {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.swatch {
  display: grid;
  box-sizing: border-box;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  color: var(--color-neutral-900);
  cursor: pointer;
  touch-action: manipulation;
}

.swatch.none,
.swatch.picker {
  position: relative;
  border: 2px solid var(--line);
  background: var(--bg);
  color: var(--text);
}

.swatch[aria-checked='true'],
.swatch.chosen {
  box-shadow: 0 0 0 3px var(--surface), 0 0 0 6px var(--text);
}

.swatch:focus-visible,
.swatch:focus-within {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.native {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}

.previews {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.preview {
  min-width: 0;
  padding: 12px;
  border: 2px solid var(--line);
  border-radius: 16px;
}

.bar {
  display: block;
  overflow: hidden;
  padding: 6px 16px;
  border-radius: 999px;
  color: var(--bar-text);
  font-size: 17px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
