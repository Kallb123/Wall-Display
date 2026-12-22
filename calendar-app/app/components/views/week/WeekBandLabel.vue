<script setup lang="ts">
// A folded band's label in the gutter, "00–07". It is apart from the band's cells
// (`WeekBand`) as those go with the days when the week changes, and the gutter stays.
defineProps<{
  label: string
  edge: 'early' | 'late'
}>()
</script>

<template>
  <div class="band-label" data-motion="event" :style="{ gridRow: edge === 'early' ? 3 : 5 }">
    {{ label }}
  </div>
</template>

<style scoped>
/* `.portrait` is a class of the week's root. */
.band-label {
  display: flex;
  grid-column: 1;
  align-items: center;
  justify-content: flex-end;
  padding-right: 8px;
  color: var(--faint);
  font-size: 18px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  letter-spacing: 0.04em;
}

/* The gutter is 64 px wide: the label ("00–07") stays on one line. */
.portrait .band-label {
  padding-right: 4px;
  font-size: 16px;
  letter-spacing: 0;
  white-space: nowrap;
}

/* Classic. */
[data-style='classic'] .band-label {
  font-size: 19px;
}

.portrait[data-style='classic'] .band-label {
  font-size: 16px;
}
</style>
