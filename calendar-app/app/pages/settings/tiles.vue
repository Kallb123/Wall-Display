<script setup lang="ts">
import TilesManager from '~/components/tiles/TilesManager.vue'

// The Tiles tab (issue 73): the Home Assistant tiles that a custom layout's
// Tiles pane draws, to add, edit, reorder and delete. All of that is the manager's.

useHead({ title: 'Tiles · Settings' })
</script>

<template>
  <div class="tiles-page" data-testid="tiles-page">
    <p class="intro">
      Tiles show Home Assistant values on the wall, such as the temperature outside, with an icon and a colour. Each can show only at certain times, or only while a value is above or below a threshold.
    </p>
    <TilesManager />
  </div>
</template>

<style scoped>
.tiles-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.intro {
  margin: 0;
  color: var(--muted);
  font-size: 17px;
  font-weight: 500;
}
</style>
