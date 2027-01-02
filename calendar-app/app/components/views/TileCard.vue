<script setup lang="ts">
import { History } from 'lucide-vue-next'
import { PLAIN_TILE_LOOK, tileTextClasses, tileTextScales } from '../../utils/tiles'
import type { ShownTile, TileLook } from '../../utils/tiles'

// One Home Assistant tile (issue 73), as the `tiles` pane draws it and the
// settings page's tile editor previews it. The tile's icon (a named icon or an
// emoji) is on the left, and on the right its label over its value and unit.
// A tile can have a second, smaller line under the value, such as a song's artist.
// Each part of the text can have its own size and weight and be dimmed (`textStyles`).
// The tile's colour tints the icon and the value; without one they are the
// theme's text colour. A tile with an underline has a thin bar along its bottom,
// in the same tint, filled by how far its number is from its minimum to its
// maximum. It sits in the card's padding, so it takes no room. How the pane draws it (`look`, from its layout) scales
// the whole card, on the photo frame's overlay scale (`OVERLAY_SIZE_SCALES`),
// and fades the card's background and, apart from it, the icon and the text.
// The card is the theme's tile colour, or the photo frame's dark glass, which
// blurs what is behind it and has white text (its blur and shadow fade with the
// background).
// A reading the server has not
// been able to refresh for a while is still shown, faded and with a small clock
// by the label, so it reads as old. A tile with no value (not read yet, or
// unavailable) shows a dash. Sizes are px on the wall's stage, at the middle size.
const props = withDefaults(defineProps<{ tile: ShownTile, look?: TileLook }>(), { look: () => PLAIN_TILE_LOOK })

const style = computed(() => ({
  ...tileTextScales(props.tile.textStyles),
  ...(props.tile.colour && { '--tint': props.tile.colour }),
  ...(props.look.scale !== 1 && { zoom: props.look.scale }),
  ...(props.look.background !== 1 && { '--card-alpha': `${Math.round(props.look.background * 100)}%`, '--card-fade': props.look.background }),
  ...(props.look.foreground !== 1 && { '--content-alpha': props.look.foreground }),
}))
</script>

<template>
  <article
    class="tile"
    :class="{ 'detailed': tile.detail !== null, 'stale': tile.value.stale, 'unknown': !tile.value.known, 'see-through': look.background !== 1, 'glass': look.card === 'glass' }"
    :style="style"
    :data-testid="`tile-${tile.id}`"
  >
    <span v-if="tile.icon" class="icon" aria-hidden="true">
      <span v-if="typeof tile.icon === 'string'" class="emoji">{{ tile.icon }}</span>
      <component :is="tile.icon" v-else :size="88" :stroke-width="2.25" />
    </span>
    <div class="text">
      <span class="label" :class="tileTextClasses(tile.textStyles, 'label')">
        {{ tile.label }}
        <History v-if="tile.value.stale" class="old" :size="34" :stroke-width="2.5" aria-label="Last known value" data-testid="tile-stale" />
      </span>
      <span class="value" :class="tileTextClasses(tile.textStyles, 'value')" data-testid="tile-value">{{ tile.value.text }}<span v-if="tile.value.unit" class="unit" :class="tileTextClasses(tile.textStyles, 'unit')">{{ tile.value.unit }}</span></span>
      <span v-if="tile.detail" class="detail" :class="[{ stale: tile.detail.stale }, ...tileTextClasses(tile.textStyles, 'detail')]" data-testid="tile-detail">{{ tile.detail.text }}</span>
    </div>
    <span v-if="tile.underline" class="underline" :class="{ stale: tile.underline.stale }" aria-hidden="true" data-testid="tile-underline">
      <span class="fill" :style="{ width: `${Math.round(tile.underline.fill * 1000) / 10}%` }" />
    </span>
  </article>
</template>

<style scoped>
.tile {
  position: relative;
  --card: var(--tile);
  --tint: var(--text);
  --quiet: var(--muted);

  display: flex;
  align-items: center;
  gap: 32px;
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  padding: 32px 48px 32px 36px;
  border-radius: 36px;
  background: var(--card);
}

/* The photo frame's glass: dark, blurred and lifted, with white text that reads over a photo. Its blur and its shadow fade with the background. */
.tile.glass {
  --card: var(--glass);
  --tint: var(--glass-text);
  --quiet: var(--glass-quiet);

  color: var(--glass-text);
  text-shadow: var(--glass-text-shadow);
  box-shadow: 0 8px 32px rgb(0 0 0 / calc(var(--card-fade, 1) * 25%));
  -webkit-backdrop-filter: blur(calc(var(--glass-blur) * var(--card-fade, 1)));
  backdrop-filter: blur(calc(var(--glass-blur) * var(--card-fade, 1)));
}

/* The layout fades the card's background; the icon and the text keep their own opacity. */
.tile.see-through {
  background: color-mix(in srgb, var(--card) var(--card-alpha), transparent);
}

.icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 112px;
  height: 112px;
  color: var(--tint);
  opacity: var(--content-alpha, 1);
}

.emoji {
  font-size: 88px;
  line-height: 1;
}

.text {
  opacity: var(--content-alpha, 1);
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.label {
  display: flex;
  align-items: center;
  gap: 12px;
  overflow: hidden;
  color: var(--quiet);
  font-size: calc(40px * var(--label-scale, 1));
  font-weight: 700;
  line-height: 1.2;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* The padding, taken back by the margin, is room for a slanted font's letters to lean or hang past their line without being cut off. */
.value {
  overflow: hidden;
  margin: 0 -0.12em -0.12em 0;
  padding: 0 0.12em 0.12em 0;
  color: var(--tint);
  font-family: var(--font-display);
  font-size: calc(88px * var(--value-scale, 1));
  line-height: 1.1;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.detail {
  overflow: hidden;
  color: var(--quiet);
  font-size: calc(44px * var(--detail-scale, 1));
  font-weight: 600;
  line-height: 1.25;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* Two lines are mostly words of any length, such as songs, so a long one is cut off rather than pushing the other tiles about. */
.tile.detailed .text {
  max-width: calc(1100px * max(1, var(--value-scale, 1)));
}

.unit {
  margin-left: 0.15em;
  font-size: calc(0.55em * var(--unit-scale, 1));
}

.tile.unknown .value {
  color: var(--quiet);
}

/* One part's own weight. The value's font comes in one weight, so its bold is a stroke, which the unit inside it takes only for itself. */
.label.regular,
.detail.regular {
  font-weight: 400;
}

.label.bold,
.detail.bold {
  font-weight: 700;
}

.value.bold,
.unit.bold {
  -webkit-text-stroke: 0.035em currentcolor;
}

.value.bold .unit:not(.bold) {
  -webkit-text-stroke: 0;
}

/* Faded by its colour and not its opacity, so a dimmed value doesn't dim the unit inside it. */
.label.dimmed,
.detail.dimmed {
  color: color-mix(in srgb, var(--quiet) 55%, transparent);
}

.value.dimmed,
.unit.dimmed {
  color: color-mix(in srgb, var(--tint) 45%, transparent);
}

.value.dimmed .unit:not(.dimmed) {
  color: var(--tint);
}

/* A quiet bar in the padding under the icon and the text: a faint track, filled from the left. */
.underline {
  position: absolute;
  right: 40px;
  bottom: 14px;
  left: 40px;
  height: 8px;
  overflow: hidden;
  border-radius: 4px;
  background: color-mix(in srgb, var(--tint) 18%, transparent);
  opacity: var(--content-alpha, 1);
}

.fill {
  display: block;
  height: 100%;
  border-radius: 4px;
  background: var(--tint);
  opacity: 0.75;
}

.underline.stale {
  opacity: calc(var(--content-alpha, 1) * 0.5);
}

/* The last known value, not refreshed for a while: faded, with a clock by the label. */
.tile.stale .value,
.detail.stale {
  opacity: 0.5;
}

.tile.stale .icon {
  opacity: calc(var(--content-alpha, 1) * 0.5);
}

.old {
  flex: none;
}
</style>
