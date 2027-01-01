<script setup lang="ts">
import { binLook } from '~/utils/bins'

// A bin in its own colour, softened, with its letter if it has one. The faint
// edge is the text's colour, so a bin as dark or as pale as what it is on still
// shows.
const props = defineProps<{ colour: string, initial?: string | undefined }>()
const look = computed(() => binLook(props.colour))
</script>

<template>
  <svg class="bin-icon" viewBox="0 0 18 24" :fill="look.face" aria-hidden="true">
    <g class="shape">
      <path d="M6.4 3.4V2.6A1.8 1.8 0 0 1 8.2.8h1.6a1.8 1.8 0 0 1 1.8 1.8v.8z" />
      <rect x=".6" y="2.8" width="16.8" height="4.2" rx="2.1" />
      <path d="M2.9 8.4h12.2a1.2 1.2 0 0 1 1.2 1.3l-.9 10.7a3 3 0 0 1-3 2.8H5.6a3 3 0 0 1-3-2.8L1.7 9.7a1.2 1.2 0 0 1 1.2-1.3z" />
    </g>
    <text v-if="initial" x="9" y="20.7" :fill="look.letter">{{ initial }}</text>
  </svg>
</template>

<style scoped>
.bin-icon {
  display: block;
  flex: none;
  overflow: visible;
  width: 0.75em;
  height: 1em;
}

/* Behind the fill, so only its outer half shows. */
.shape {
  paint-order: stroke;
  stroke: color-mix(in srgb, currentColor 25%, transparent);
  stroke-width: 1;
}

text {
  font: 800 14px var(--font-body);
  text-anchor: middle;
}
</style>
