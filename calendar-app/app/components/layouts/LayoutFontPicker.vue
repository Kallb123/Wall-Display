<script setup lang="ts">
import { WALL_FONTS } from '../../../shared/fonts'
import type { WallFont } from '../../../shared/fonts'
import type { LayoutComponent, LayoutFontKey, LayoutFonts } from '../../../shared/layouts'
import { fontKeysFor, LAYOUT_FONT_KEY_LABELS, wallFontFamily } from '~/utils/layoutFonts'

// The layout's own fonts for its clock and its day numbers. Each choice is a
// button drawn in its font, a time or a pair of days (the second as today is
// marked), so it is a preview as well as a choice. Only what the layout shows
// is offered: a layout with no clock has no clock font to choose.
const props = defineProps<{
  fonts: LayoutFonts | undefined
  components: readonly LayoutComponent[]
}>()

const emit = defineEmits<{
  pick: [key: LayoutFontKey, font: WallFont | null]
}>()

const id = useId()
const keys = computed(() => fontKeysFor(props.components))
const CHOICES: readonly (WallFont | null)[] = [null, ...WALL_FONTS]

/** The font a sample is drawn in. The theme's day numbers are its text font, except on the day grid's tiles, which are in its display font. */
function sampleFamily(key: LayoutFontKey, font: WallFont | null): string {
  if (font) return wallFontFamily(font)
  const displayFace = key === 'clock' || !props.components.some(component => component === 'month' || component === 'week' || component === 'week_parts')
  return displayFace ? 'var(--font-display)' : 'var(--font-body)'
}
</script>

<template>
  <div class="fonts" data-testid="layout-fonts">
    <div v-for="key in keys" :key="key" class="sd-field">
      <span :id="`${id}-${key}`" class="sd-label">{{ LAYOUT_FONT_KEY_LABELS[key] }} font</span>
      <SettingsFontChoices v-slot="{ font }" :choices="CHOICES" :value="fonts?.[key] ?? null" :labelledby="`${id}-${key}`" :testid="`font-${key}`" @pick="emit('pick', key, $event)">
        <span class="sample" :class="key" :style="{ fontFamily: sampleFamily(key, font) }" aria-hidden="true">
          <template v-if="key === 'clock'">09:41</template>
          <template v-else><span class="day">17</span><span class="day today">18</span></template>
        </span>
      </SettingsFontChoices>
    </div>
    <p class="sd-hint">
      These apply to every pane of the layout, in both orientations. Theme is the display's own, whose clock follows its Highlight font on the Displays tab.
    </p>
  </div>
</template>

<style scoped>
.fonts {
  display: grid;
  gap: 20px;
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
</style>
