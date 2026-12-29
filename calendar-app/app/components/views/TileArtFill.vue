<script setup lang="ts">
import { specialDayArtUrl } from '../../../shared/special-days'

// A special day's tile art grown to fill the part of a day tile that its events
// leave free, in place of the small drawing beside the date. It fills whatever
// box it is put in (the rest of the tile's body, or a month cell's free lanes), the art side by side when the
// date has several, each kept to its own shape.
defineProps<{
  art: readonly string[]
}>()
</script>

<template>
  <div class="tile-art-fill" data-testid="tile-art-fill">
    <span class="row">
      <img
        v-for="(name, index) in art"
        :key="`${name}-${index}`"
        :src="specialDayArtUrl(name)"
        alt=""
        draggable="false"
        data-testid="tile-art"
      >
    </span>
  </div>
</template>

<style scoped>
.tile-art-fill {
  position: relative;
  min-width: 0;
  min-height: 0;
  pointer-events: none;
}

.row {
  position: absolute;
  inset: var(--tile-art-inset, 0);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
}

img {
  display: block;
  flex: 1 1 0;
  min-width: 0;
  height: 100%;
  object-fit: contain;
}
</style>
