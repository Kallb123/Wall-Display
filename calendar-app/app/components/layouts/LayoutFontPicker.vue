<script setup lang="ts">
import { LAYOUT_FONTS } from '../../../shared/layouts'
import type { LayoutComponent, LayoutFont, LayoutFontKey, LayoutFonts } from '../../../shared/layouts'
import { fontKeysFor, LAYOUT_FONT_KEY_LABELS, layoutFontFamily, layoutFontLabel } from '~/utils/layoutFonts'

// The layout's own fonts for its clock and its day numbers. Each choice is a
// button drawn in its font, a time or a pair of days (the second as today is
// marked), so it is a preview as well as a choice. Only what the layout shows
// is offered: a layout with no clock has no clock font to choose.
const props = defineProps<{
  fonts: LayoutFonts | undefined
  components: readonly LayoutComponent[]
}>()

const emit = defineEmits<{
  pick: [key: LayoutFontKey, font: LayoutFont | null]
}>()

const id = useId()
const keys = computed(() => fontKeysFor(props.components))
const CHOICES: readonly (LayoutFont | null)[] = [null, ...LAYOUT_FONTS]

/** The font a sample is drawn in. The theme's day numbers are its text font, except on the day grid's tiles, which are in its display font. */
function sampleFamily(key: LayoutFontKey, font: LayoutFont | null): string {
  if (font) return layoutFontFamily(font)
  const displayFace = key === 'clock' || !props.components.some(component => component === 'month' || component === 'week' || component === 'week_parts')
  return displayFace ? 'var(--font-display)' : 'var(--font-body)'
}
</script>

<template>
  <div class="fonts" data-testid="layout-fonts">
    <div v-for="key in keys" :key="key" class="sd-field">
      <span :id="`${id}-${key}`" class="sd-label">{{ LAYOUT_FONT_KEY_LABELS[key] }} font</span>
      <div class="choices" role="group" :aria-labelledby="`${id}-${key}`">
        <button
          v-for="font in CHOICES"
          :key="font ?? 'theme'"
          type="button"
          class="choice"
          :aria-pressed="(fonts?.[key] ?? null) === font"
          :data-testid="`font-${key}-${font ?? 'theme'}`"
          @click="emit('pick', key, font)"
        >
          <span class="sample" :class="key" :style="{ fontFamily: sampleFamily(key, font) }" aria-hidden="true">
            <template v-if="key === 'clock'">09:41</template>
            <template v-else><span class="day">17</span><span class="day today">18</span></template>
          </span>
          <span class="name">{{ layoutFontLabel(font) }}</span>
        </button>
      </div>
    </div>
    <p class="sd-hint">
      These apply to every pane of the layout, in both orientations. Theme is the wall's usual font.
    </p>
  </div>
</template>

<style scoped>
.fonts {
  display: grid;
  gap: 20px;
}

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

.sample {
  display: flex;
  align-items: center;
  height: 40px;
  font-size: 36px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.sample.day_numbers {
  gap: 4px;
  font-size: 26px;
  font-weight: 700;
}

.day {
  display: grid;
  place-items: center;
  min-width: 40px;
  height: 40px;
  border-radius: 999px;
}

.day.today {
  background: var(--accent);
  color: var(--on-accent);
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
