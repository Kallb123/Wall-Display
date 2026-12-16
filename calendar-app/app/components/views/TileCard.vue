<script setup lang="ts">
import { History } from 'lucide-vue-next'
import type { ShownTile } from '../../utils/tiles'

// One Home Assistant tile (issue 73), as the `tiles` pane draws it and the
// settings page's tile editor previews it. The tile's icon (a named icon or an
// emoji) is on the left, and on the right its label over its value and unit.
// The tile's colour tints the icon and the value; without one they are the
// theme's text colour. A tile's size scales the whole card, on the photo
// frame's overlay scale (`OVERLAY_SIZE_SCALES`). A reading the server has not
// been able to refresh for a while is still shown, faded and with a small clock
// by the label, so it reads as old. A tile with no value (not read yet, or
// unavailable) shows a dash. Sizes are px on the wall's stage, at the middle size.
defineProps<{ tile: ShownTile }>()
</script>

<template>
  <article
    class="tile"
    :class="{ stale: tile.value.stale, unknown: !tile.value.known }"
    :style="{ ...(tile.colour && { '--tint': tile.colour }), ...(tile.scale !== 1 && { zoom: tile.scale }) }"
    :data-testid="`tile-${tile.id}`"
  >
    <span v-if="tile.icon" class="icon" aria-hidden="true">
      <span v-if="typeof tile.icon === 'string'" class="emoji">{{ tile.icon }}</span>
      <component :is="tile.icon" v-else :size="88" :stroke-width="2.25" />
    </span>
    <div class="text">
      <span class="label">
        {{ tile.label }}
        <History v-if="tile.value.stale" class="old" :size="34" :stroke-width="2.5" aria-label="Last known value" data-testid="tile-stale" />
      </span>
      <span class="value" data-testid="tile-value">{{ tile.value.text }}<span v-if="tile.value.unit" class="unit">{{ tile.value.unit }}</span></span>
    </div>
  </article>
</template>

<style scoped>
.tile {
  --tint: var(--text);

  display: flex;
  align-items: center;
  gap: 32px;
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  padding: 32px 48px 32px 36px;
  border-radius: 36px;
  background: var(--tile);
}

.icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 112px;
  height: 112px;
  color: var(--tint);
}

.emoji {
  font-size: 88px;
  line-height: 1;
}

.text {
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
  color: var(--muted);
  font-size: 40px;
  font-weight: 700;
  line-height: 1.2;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.value {
  overflow: hidden;
  color: var(--tint);
  font-family: var(--font-display);
  font-size: 88px;
  line-height: 1.1;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.unit {
  margin-left: 0.15em;
  font-size: 0.55em;
}

.tile.unknown .value {
  color: var(--muted);
}

/* The last known value, not refreshed for a while: faded, with a clock by the label. */
.tile.stale .value,
.tile.stale .icon {
  opacity: 0.5;
}

.old {
  flex: none;
}
</style>
