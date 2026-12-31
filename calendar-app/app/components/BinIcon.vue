<script setup lang="ts">
// A bin in its own colour. The outline is the text's colour, so a bin as dark or
// as pale as what it is on still shows.
defineProps<{ colour: string }>()
</script>

<template>
  <svg class="bin-icon" viewBox="3 0 18 24" :fill="colour" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">
    <path d="M9 4.5V2.6A1.1 1.1 0 0 1 10.1 1.5h3.8A1.1 1.1 0 0 1 15 2.6v1.9" fill="none" />
    <path d="M5.6 8.5 6.7 21a1.6 1.6 0 0 0 1.6 1.5h7.4a1.6 1.6 0 0 0 1.6-1.5L18.4 8.5z" />
    <rect x="4" y="4.5" width="16" height="4" rx="1.4" />
  </svg>
</template>

<style scoped>
.bin-icon {
  display: block;
  flex: none;
  width: 0.75em;
  height: 1em;
}
</style>
