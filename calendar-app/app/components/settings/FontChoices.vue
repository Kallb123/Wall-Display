<script setup lang="ts" generic="T extends string | null">
import { wallFontLabel } from '~/utils/layoutFonts'
import type { WallFont } from '../../../shared/fonts'

// A choice of font, each a button with a sample drawn in it (the slot, which
// is given the font to draw in) over its name, so it is a preview as well as a
// choice. Null, where it is offered, is the theme's font.
defineProps<{
  choices: readonly (T & (WallFont | null))[]
  value: WallFont | null
  /** The id of the text that names the group. */
  labelledby: string
  describedby?: string
  /** What each button's test id starts with. */
  testid: string
}>()

const emit = defineEmits<{ pick: [font: T & (WallFont | null)] }>()
</script>

<template>
  <div class="choices" role="group" :aria-labelledby="labelledby" :aria-describedby="describedby">
    <button
      v-for="font in choices"
      :key="font ?? 'theme'"
      type="button"
      class="choice"
      :aria-pressed="value === font"
      :data-testid="`${testid}-${font ?? 'theme'}`"
      @click="emit('pick', font)"
    >
      <slot :font="font" />
      <span class="name">{{ wallFontLabel(font) }}</span>
    </button>
  </div>
</template>

<style scoped>
.choices {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(124px, 1fr));
  gap: 8px;
}

.choice {
  display: grid;
  gap: 6px;
  justify-items: center;
  min-width: 0;
  padding: 12px 6px 10px;
  border: 2px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--bg);
  color: var(--text);
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
}

.choice[aria-pressed='true'] {
  border-color: var(--accent);
  background: color-mix(in oklch, var(--accent) 18%, var(--bg));
}

.choice:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.name {
  max-width: 100%;
  overflow: hidden;
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.choice[aria-pressed='true'] .name {
  color: var(--text);
}
</style>
