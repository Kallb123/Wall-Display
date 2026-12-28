<script setup lang="ts">
import { Ban, Check, Pipette } from 'lucide-vue-next'
import { TRANSPARENT } from '../../../shared/event-colour'
import { PERSON_PALETTE, normaliseHex } from '~/utils/personColour'

// Picks the background of whole events, for an event style and for a calendar:
// none set (the events keep the colour they have), transparent, a colour of the
// palette, or any other.

defineProps<{
  /** The id of the element that names the picker. */
  labelledby: string
  /** What leaving the colour unset is called. */
  noneLabel: string
}>()

/** `#RRGGBB`, `transparent`, or empty for none set. */
const colour = defineModel<string>({ required: true })

/** A colour that is not in the palette: the "any colour" swatch shows it. */
const custom = computed(() => colour.value !== '' && colour.value !== TRANSPARENT && !PERSON_PALETTE.some(swatch => swatch.colour === colour.value))
/** What the browser's colour box opens on, which takes only `#rrggbb`. */
const boxValue = computed(() => (normaliseHex(colour.value) ?? '#6BA368').toLowerCase())

function onInput(event: Event) {
  colour.value = normaliseHex((event.target as HTMLInputElement).value) ?? colour.value
}
</script>

<template>
  <div class="palette" role="radiogroup" :aria-labelledby="labelledby">
    <button type="button" role="radio" class="swatch none" :aria-checked="colour === ''" :aria-label="noneLabel" :title="noneLabel" data-testid="colour-none" @click="colour = ''">
      <AppIcon :icon="Ban" :size="20" />
    </button>
    <button type="button" role="radio" class="swatch transparent" :aria-checked="colour === TRANSPARENT" aria-label="Transparent" title="Transparent" data-testid="colour-transparent" @click="colour = TRANSPARENT">
      <AppIcon v-if="colour === TRANSPARENT" :icon="Check" :size="22" />
    </button>
    <button
      v-for="swatch in PERSON_PALETTE"
      :key="swatch.colour"
      type="button"
      role="radio"
      class="swatch"
      :aria-checked="colour === swatch.colour"
      :aria-label="swatch.label"
      :title="swatch.label"
      :style="{ background: swatch.colour }"
      :data-colour="swatch.colour"
      data-testid="colour-swatch"
      @click="colour = swatch.colour"
    >
      <AppIcon v-if="colour === swatch.colour" :icon="Check" :size="22" />
    </button>
    <label class="swatch picker" :class="{ chosen: custom }" :style="custom ? { background: colour, color: 'var(--color-neutral-900)' } : undefined" title="Any colour">
      <AppIcon :icon="Pipette" :size="20" />
      <input type="color" class="native" :value="boxValue" aria-label="Any colour" data-testid="colour-input" @input="onInput">
    </label>
  </div>
</template>

<style scoped>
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

/* The chequerboard that stands for "nothing here" in drawing apps. The same in both themes, as the palette is. */
.swatch.transparent {
  border: 2px solid var(--line);
  background: repeating-conic-gradient(#c9c9c9 0% 25%, #fff 0% 50%) center / 14px 14px;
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
</style>
