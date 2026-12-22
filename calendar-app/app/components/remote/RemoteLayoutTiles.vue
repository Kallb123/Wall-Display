<script setup lang="ts">
import type { Component } from 'vue'
import { CalendarDays, CalendarRange, Images, LayoutGrid, ListTodo, Moon, PanelTop, Pencil, Rows3 } from 'lucide-vue-next'
import type { View } from '../../../shared/display'
import type { LayoutChoice } from '../../../shared/premade-layouts'

// The "On the wall" section: a tile for each layout, the pre-made ones and then
// the user's own, and the way into editing them. A tap is only a request
// (`show`); the page sends it and shows the state that comes back.

defineProps<{
  /** The layouts to offer, each marked with whether it is the one on the wall. */
  tiles: { choice: LayoutChoice, active: boolean }[]
}>()

const emit = defineEmits<{
  show: [id: string]
  edit: []
}>()

const ICONS: Record<View, Component> = {
  month: CalendarDays,
  agenda: ListTodo,
  week: CalendarRange,
  week_parts: Rows3,
  week_photo: PanelTop,
  photo: Images,
  night: Moon,
  custom: LayoutGrid,
}
</script>

<template>
  <section aria-labelledby="wall-title">
    <h2 id="wall-title" class="label">
      On the wall
    </h2>
    <div class="tiles" role="group" aria-labelledby="wall-title" data-testid="layout-tiles">
      <button
        v-for="{ choice, active } in tiles"
        :key="choice.id"
        type="button"
        class="tile"
        :class="{ active }"
        :aria-pressed="active"
        :data-testid="choice.layout === null ? `tile-${choice.view}` : `layout-tile-${choice.layout}`"
        @click="emit('show', choice.id)"
      >
        <AppIcon :icon="ICONS[choice.view]" :size="26" />
        <span class="layout-name">{{ choice.name }}</span>
      </button>
      <button type="button" class="button edit-layouts" data-testid="layouts-edit" @click="emit('edit')">
        <AppIcon :icon="Pencil" :size="22" />
        Edit layouts
      </button>
    </div>
  </section>
</template>

<style scoped src="../../assets/remote-base.css"></style>

<style scoped>
.tiles {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.tile {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 72px;
  padding: 0 18px;
  border-radius: var(--card-radius);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  font-size: 17px;
  font-weight: 700;
  text-align: left;
  transition: background 0.2s ease, color 0.2s ease;
}

.tile.active {
  background: var(--accent);
  color: var(--on-accent);
}

.tile > svg {
  flex: none;
}

/* A name may be long. */
.layout-name {
  display: -webkit-box;
  min-width: 0;
  overflow: hidden;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.edit-layouts {
  display: flex;
  grid-column: 1 / -1;
  align-items: center;
  justify-content: center;
  gap: 10px;
}
</style>
