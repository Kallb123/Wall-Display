<script setup lang="ts">
// The top of a card of settings: its name, and under it (the slot) the config
// key it writes and anything worth knowing first.
// Its class names are its own: a page's scoped styles reach a child's root, and the pages have a `.head`.
defineProps<{ title: string }>()
</script>

<template>
  <header class="card-head">
    <h2 class="card-name">
      {{ title }}
    </h2>
    <p v-if="$slots.default" class="card-where">
      <slot />
    </p>
  </header>
</template>

<style scoped>
.card-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.card-name {
  margin: 0;
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: 400;
  line-height: 1.1;
}

.card-where {
  margin: 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

.card-where :slotted(code) {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.9em;
}
</style>
