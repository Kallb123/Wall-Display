<script setup lang="ts">
import { Check, Pipette } from 'lucide-vue-next'
import { PERSON_PALETTE, badgeReadable, isOneCharacter, lookalikeOf, normaliseHex } from '~/utils/personColour'
import { initialFromName } from '~/utils/people'
import { THEMES, personFill, themeStyle } from '~/utils/themes'
import '~/assets/special-days-form.css'

// A person's colour and letter, for the People tab's person editor and its Add
// person form: a palette to pick from (or any colour), and a live preview of
// how their events and circle look on the wall in the light and dark themes,
// beside everyone else's.

interface Look {
  colour: string
  /** Empty is the name's first letter, when `optionalInitial` is set. */
  initial: string
}

interface Someone {
  id: string
  name: string
  colour: string
  initial: string
}

const props = withDefaults(defineProps<{
  /** The person's name, for the warnings and the letter when none is typed. */
  name: string
  /** Everyone else, for the palette's "taken" marks and the look-alike warning. */
  others: readonly Someone[]
  /** Prefixes the field ids. */
  idPrefix: string
  /** The server's problems with the colour and the letter. */
  errors?: { colour?: string, initial?: string }
  /** The letter may be left empty (a new person gets their name's first). */
  optionalInitial?: boolean
}>(), { errors: () => ({}), optionalInitial: false })

const look = defineModel<Look>({ required: true })
/** False while the colour box or the letter holds something that is not one. */
const valid = defineModel<boolean>('valid', { default: true })

/** The colour box as typed, which may not be a colour yet. */
const hexText = ref(look.value.colour)

// The colour changed from outside (a discard, a save): the box shows it.
watch(() => look.value.colour, (colour) => {
  if (normaliseHex(hexText.value) !== colour) hexText.value = colour
})

function pick(colour: string) {
  look.value = { ...look.value, colour }
  hexText.value = colour
}

function onColourInput(event: Event) {
  const colour = normaliseHex((event.target as HTMLInputElement).value)
  if (colour) pick(colour)
}

function onHexInput() {
  const colour = normaliseHex(hexText.value)
  if (colour) look.value = { ...look.value, colour }
}

const hexInvalid = computed(() => normaliseHex(hexText.value) === null)
const initialInvalid = computed(() => look.value.initial.trim() === '' ? !props.optionalInitial : !isOneCharacter(look.value.initial.trim()))
watchEffect(() => {
  valid.value = !hexInvalid.value && !initialInvalid.value
})

const shownInitial = computed(() => look.value.initial.trim() === '' ? initialFromName(props.name) : look.value.initial.trim())
const everyone = computed(() => [...props.others, { id: '', name: props.name, colour: look.value.colour, initial: shownInitial.value }])
const lookalike = computed(() => lookalikeOf(look.value.colour, props.others))
const unreadable = computed(() => !badgeReadable(look.value.colour))
const whose = computed(() => props.name.trim() ? `${props.name.trim()}'s` : 'their')

/** Who already has a palette colour, so the swatch can say so. */
function takenBy(colour: string) {
  return props.others.find(person => person.colour.toUpperCase() === colour)
}

const PREVIEWS = [
  { theme: 'light', label: 'Light' },
  { theme: 'dark', label: 'Dark' },
] as const

const previewStyle = (theme: 'light' | 'dark') => ({ ...themeStyle(THEMES[theme]), 'background': 'var(--bg)', 'color-scheme': theme })
</script>

<template>
  <div class="look">
    <div class="controls">
      <div class="sd-field">
        <span :id="`${idPrefix}-palette`" class="sd-label">Colour</span>
        <div class="palette" role="radiogroup" :aria-labelledby="`${idPrefix}-palette`" data-testid="palette">
          <button
            v-for="swatch in PERSON_PALETTE"
            :key="swatch.colour"
            type="button"
            role="radio"
            class="swatch"
            :aria-checked="look.colour === swatch.colour"
            :aria-label="takenBy(swatch.colour) ? `${swatch.label} (${takenBy(swatch.colour)!.name}'s)` : swatch.label"
            :title="takenBy(swatch.colour) ? `${swatch.label}, ${takenBy(swatch.colour)!.name}'s` : swatch.label"
            :style="{ background: swatch.colour }"
            :data-colour="swatch.colour"
            data-testid="swatch"
            @click="pick(swatch.colour)"
          >
            <AppIcon v-if="look.colour === swatch.colour" :icon="Check" :size="22" />
            <span v-else-if="takenBy(swatch.colour)" class="taken" aria-hidden="true">{{ takenBy(swatch.colour)!.initial }}</span>
          </button>
        </div>
      </div>

      <div class="row-fields">
        <div class="sd-field custom">
          <label :for="`${idPrefix}-hex`" class="sd-label">Any colour</label>
          <div class="custom-row">
            <label class="picker" :style="{ background: look.colour }" :title="'Pick any colour'">
              <AppIcon :icon="Pipette" :size="20" />
              <input type="color" class="native" :value="look.colour.toLowerCase()" aria-label="Pick any colour" data-testid="colour-input" @input="onColourInput">
            </label>
            <input
              :id="`${idPrefix}-hex`"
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
          <p v-else-if="errors.colour" class="sd-error" data-testid="field-error">
            Colour {{ errors.colour }}
          </p>
        </div>

        <div class="sd-field initial">
          <label :for="`${idPrefix}-initial`" class="sd-label">Letter</label>
          <input
            :id="`${idPrefix}-initial`"
            :value="look.initial"
            class="sd-input"
            autocomplete="off"
            maxlength="2"
            :placeholder="optionalInitial ? initialFromName(name) : undefined"
            :aria-invalid="initialInvalid"
            data-testid="initial-input"
            @input="look = { ...look, initial: ($event.target as HTMLInputElement).value }"
          >
          <p v-if="initialInvalid" class="sd-error" data-testid="field-error">
            One character
          </p>
          <p v-else-if="errors.initial" class="sd-error" data-testid="field-error">
            Letter {{ errors.initial }}
          </p>
        </div>
      </div>

      <SettingsNotice v-if="!hexInvalid && unreadable" data-testid="warn-unreadable">
        The letter in {{ whose }} circle is hard to read on a colour this dark. A lighter one works better on the wall.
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
          <div class="bar" :style="{ background: personFill(look.colour) }" data-testid="preview-bar">
            <span class="bar-badge" :style="{ background: look.colour }">{{ shownInitial }}</span>
            <span class="bar-text">Swimming</span>
            <span class="bar-time">4:30</span>
          </div>
          <div class="line">
            <span class="dot" :style="{ background: look.colour }" />
            <span>Dentist</span>
          </div>
        </div>
        <div class="all" :aria-label="`Everyone's circles in the ${preview.label.toLowerCase()} theme`">
          <span
            v-for="someone in everyone"
            :key="someone.id"
            class="all-badge"
            :class="{ current: someone.id === '' }"
            :style="{ background: someone.colour }"
            :title="someone.name"
          >{{ someone.initial }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.look {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 20px 24px;
}

.swatch:focus-visible,
.picker:focus-within {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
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

@media (max-width: 900px) {
  .look {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 520px) {
  .palette {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .previews,
  .row-fields {
    grid-template-columns: 1fr;
  }
}
</style>
