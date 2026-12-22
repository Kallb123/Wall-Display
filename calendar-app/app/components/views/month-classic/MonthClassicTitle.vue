<script setup lang="ts">
import { monthNameOf } from '~/utils/monthSoft'

// The Classic month's heading, "October 2026" (mock 1a): the month in the
// heading font at 84px (76px on the portrait stage) and the year smaller and
// muted at 48px (40px). The name comes from the month itself, as the shown
// month is not always the one `now` is in.
const props = defineProps<{
  /** The month shown, `2026-10`. */
  month: string
}>()

const monthName = computed(() => monthNameOf(props.month))
const year = computed(() => props.month.slice(0, 4))
</script>

<template>
  <h1 class="title" data-motion="text" data-testid="month-title">
    <!-- The space is for the text ("October 2026"); between flex items it takes no room. -->
    <span class="month">{{ monthName }}</span>{{ ' ' }}<span class="year">{{ year }}</span>
  </h1>
</template>

<style scoped>
.title {
  display: flex;
  flex: none;
  align-items: baseline;
  gap: 20px;
  margin: 0;
  padding-left: 8px;
  font-family: var(--font-display);
  font-weight: 400;
  line-height: 1;
}

.month {
  font-size: 84px;
  letter-spacing: -0.02em;
}

.year {
  color: var(--muted);
  font-size: 48px;
}

/* The portrait stage's title is a little smaller, and in from the margin as far as the grid's heads are. */
.portrait .title {
  padding-left: 12px;
}

.portrait .month {
  font-size: 76px;
}

.portrait .year {
  font-size: 40px;
}
</style>
