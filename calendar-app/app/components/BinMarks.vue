<script setup lang="ts">
// The bins that go on a day, beside its number: one icon each, in the bin's
// colour, side by side when there are several. Draws nothing on any
// other day. `size` is the icon's, in stage px.
const props = withDefaults(defineProps<{
  /** `YYYY-MM-DD`. */
  date: string
  size?: number
}>(), { size: 28 })

const { days } = useBins()
const bins = computed(() => days.value.get(props.date) ?? [])
/** Three or more are drawn smaller, to keep to the room of two. */
const iconSize = computed(() => bins.value.length > 2 ? props.size * 0.8 : props.size)
</script>

<template>
  <span v-if="bins.length" class="bins" role="img" :aria-label="bins.map(bin => bin.name).join(', ')" :style="{ fontSize: `${iconSize}px` }" data-testid="bins">
    <BinIcon v-for="bin in bins" :key="bin.name" :colour="bin.colour" :initial="bin.initial" :title="bin.name" :data-bin="bin.name" />
  </span>
</template>

<style scoped>
.bins {
  display: inline-flex;
  flex: none;
  align-items: center;
  color: var(--text);
}

/* Apart, as two lids that touch look like one thing. */
.bin-icon + .bin-icon {
  margin-left: 0.14em;
}
</style>
