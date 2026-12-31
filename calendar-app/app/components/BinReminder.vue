<script setup lang="ts">
// "Recycling out tonight", with the bins, the evening before a bin day. The
// place it is in sets its size and colour. `pill` is for the layouts with no
// place for it: at the foot of the wall, over whatever is showing.
defineProps<{ pill?: 'large' | 'small' }>()

const { reminder } = useBins()
</script>

<template>
  <div v-if="reminder" class="reminder" :class="pill && ['pill', pill]" data-testid="bin-reminder">
    <span class="icons">
      <BinIcon v-for="bin in reminder.bins" :key="bin.name" :colour="bin.colour" :initial="bin.initial" />
    </span>
    <span class="words">{{ reminder.text }}</span>
  </div>
</template>

<style scoped>
.reminder {
  display: flex;
  align-items: center;
  gap: 0.4em;
  min-width: 0;
  font-weight: 700;
  line-height: 1.15;
}

.icons {
  display: flex;
  flex: none;
  font-size: 1.25em;
}

/* Apart, as two lids that touch look like one thing. */
.bin-icon + .bin-icon {
  margin-left: 0.14em;
}

/* Two lines at most, then an ellipsis. */
.words {
  display: -webkit-box;
  min-width: 0;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

/* Bottom centre, in the strip under the calendars' content, like the preview badge above it. */
.pill {
  position: absolute;
  bottom: 4px;
  left: 50%;
  box-sizing: border-box;
  width: max-content;
  max-width: calc(100% - 128px);
  padding: 4px 26px 4px 20px;
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-soft);
  font-size: 30px;
  transform: translateX(-50%);
  pointer-events: none;
}

.pill.large {
  bottom: 48px;
  padding: 18px 48px 18px 40px;
  font-size: 48px;
}
</style>
