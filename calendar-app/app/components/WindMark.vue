<script setup lang="ts">
import { Wind as WindIcon } from 'lucide-vue-next'
import { formatWind } from '../../shared/weather'
import type { Wind } from '../../shared/weather'

// A forecast's wind, beside its temperatures: an icon and the speed. `short`
// leaves the unit out, for the places with no room for it. The icon is sized
// by the text it sits in.
defineProps<{
  wind: Wind
  short?: boolean
}>()
</script>

<template>
  <span class="wind" :title="`Wind ${formatWind(wind)}`" data-testid="wind">
    <AppIcon class="wind-icon" :icon="WindIcon" />
    <span>{{ wind.speed }}<span v-if="!short && wind.unit" class="unit">&nbsp;{{ wind.unit }}</span></span>
  </span>
</template>

<style scoped>
.wind {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.25em;
  white-space: nowrap;
}

.wind-icon {
  flex: none;
  width: 1em;
  height: 1em;
}
</style>
