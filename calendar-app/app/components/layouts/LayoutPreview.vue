<script setup lang="ts">
import type { Component } from 'vue'
import { CalendarDays, CalendarRange, Gauge, Images, LayoutGrid, ListTodo, Moon, Rows3, Star, Sun } from 'lucide-vue-next'
import { LAYER_COLUMNS, LAYER_ROWS } from '../../../shared/layouts'
import type { DayGrid, LayoutArrangement, LayoutComponent, LayoutPane, LayoutTile } from '../../../shared/layouts'
import { COMPONENT_LABELS } from '~/utils/layoutEditor'

// A small picture of one arrangement, in the proportions of the wall (16:9, or
// 9:16 turned upright): the rows and panes in their weights, each pane named
// and marked with the icon of the view it holds. It is only a sketch, not the
// views themselves. In the editor a pane can be tapped to select it; in the
// list it is a thumbnail, with the names left out because they would not fit.
// A layer's tiles (issue 184) are drawn over the rows on the layer's grid of
// cells, raised with a shadow, the higher layers over the lower.

const props = withDefaults(defineProps<{
  arrangement: LayoutArrangement
  orientation?: 'landscape' | 'portrait'
  /** The component whose pane is picked out. */
  selected?: LayoutComponent | null
  /** Panes are buttons that select themselves. */
  interactive?: boolean
  /** Write each pane's name in it. */
  labels?: boolean
}>(), { orientation: 'landscape', selected: null, interactive: false, labels: true })

const emit = defineEmits<{
  select: [component: LayoutComponent]
}>()

const ICONS: Record<LayoutComponent, Component> = {
  month: CalendarDays,
  week: CalendarRange,
  week_parts: Rows3,
  agenda: ListTodo,
  days: LayoutGrid,
  today: Sun,
  stars: Star,
  tiles: Gauge,
  tiles_2: Gauge,
  tiles_3: Gauge,
  tiles_4: Gauge,
  photo: Images,
  night: Moon,
}

/** The rows and columns of tiles a pane's sketch draws faintly: the day grid's (five weeks for a full month, as most have), or the star chart's cards. */
const shapeOf = (pane: LayoutPane | LayoutTile): { rows: number, columns: number } | undefined => pane.grid?.start === 'month' ? { rows: 5, columns: 7 } : pane.grid ?? pane.star_grid

const gridCaption = (grid: DayGrid): string => grid.start === 'month' ? 'Full month' : `${grid.rows}×${grid.columns}`

/** Every layer's tiles, with the layer they are on (1 for the lowest). */
const tiles = computed(() => (props.arrangement.layers ?? []).flatMap((layer, index) => layer.tiles.map(tile => ({ tile, layer: index + 1 }))))

const summary = computed(() => {
  const rows = props.arrangement.rows
    .map(row => row.panes.map(pane => COMPONENT_LABELS[pane.component]).join(' and '))
    .join(', then ')
  const layers = (props.arrangement.layers ?? [])
    .map((layer, index) => `layer ${index + 1}: ${layer.tiles.map(tile => COMPONENT_LABELS[tile.component]).join(' and ')}`)
  return [rows, ...layers].join('; with ')
})
</script>

<template>
  <div
    class="preview"
    :class="[orientation, { thumb: !labels }]"
    :role="interactive ? 'group' : 'img'"
    :aria-label="`${orientation} arrangement: ${summary}`"
    data-testid="layout-preview"
  >
    <div v-for="(row, r) in arrangement.rows" :key="r" class="row" :style="{ flexGrow: row.size }">
      <component
        :is="interactive ? 'button' : 'div'"
        v-for="pane in row.panes"
        :key="pane.component"
        class="pane"
        :class="{ selected: selected === pane.component, photo: pane.component === 'photo' }"
        :style="{ flexGrow: pane.size }"
        :type="interactive ? 'button' : undefined"
        :aria-pressed="interactive ? selected === pane.component : undefined"
        :aria-label="interactive ? `${COMPONENT_LABELS[pane.component]} pane` : undefined"
        :data-component="pane.component"
        data-testid="preview-pane"
        @click="interactive && emit('select', pane.component)"
      >
        <span
          v-if="shapeOf(pane)"
          class="tiles"
          aria-hidden="true"
          :data-testid="pane.star_grid ? 'preview-star-grid' : 'preview-grid'"
          :style="{ gridTemplateRows: `repeat(${shapeOf(pane)!.rows}, 1fr)`, gridTemplateColumns: `repeat(${shapeOf(pane)!.columns}, 1fr)` }"
        >
          <i v-for="n in shapeOf(pane)!.rows * shapeOf(pane)!.columns" :key="n" />
        </span>
        <AppIcon :icon="ICONS[pane.component]" :size="labels ? 20 : 12" />
        <span v-if="labels" class="name">{{ COMPONENT_LABELS[pane.component] }}</span>
        <span v-if="labels && pane.grid" class="caption">{{ gridCaption(pane.grid) }}</span>
        <span v-else-if="labels && pane.star_grid" class="caption">{{ pane.star_grid.rows }} × {{ pane.star_grid.columns }} people</span>
      </component>
    </div>
    <div
      v-if="tiles.length > 0"
      class="layers"
      :style="{ gridTemplateColumns: `repeat(${LAYER_COLUMNS}, 1fr)`, gridTemplateRows: `repeat(${LAYER_ROWS}, 1fr)` }"
    >
      <component
        :is="interactive ? 'button' : 'div'"
        v-for="{ tile, layer } in tiles"
        :key="tile.component"
        class="pane tile"
        :class="{ selected: selected === tile.component, photo: tile.component === 'photo' }"
        :style="{ gridColumn: `${tile.x + 1} / span ${tile.width}`, gridRow: `${tile.y + 1} / span ${tile.height}`, zIndex: layer }"
        :type="interactive ? 'button' : undefined"
        :aria-pressed="interactive ? selected === tile.component : undefined"
        :aria-label="interactive ? `${COMPONENT_LABELS[tile.component]} tile on layer ${layer}` : undefined"
        :data-component="tile.component"
        :data-layer="layer"
        data-testid="preview-tile"
        @click="interactive && emit('select', tile.component)"
      >
        <span
          v-if="shapeOf(tile)"
          class="tiles"
          aria-hidden="true"
          :style="{ gridTemplateRows: `repeat(${shapeOf(tile)!.rows}, 1fr)`, gridTemplateColumns: `repeat(${shapeOf(tile)!.columns}, 1fr)` }"
        >
          <i v-for="n in shapeOf(tile)!.rows * shapeOf(tile)!.columns" :key="n" />
        </span>
        <AppIcon :icon="ICONS[tile.component]" :size="labels ? 20 : 12" />
        <span v-if="labels" class="name">{{ COMPONENT_LABELS[tile.component] }}</span>
      </component>
    </div>
  </div>
</template>

<style scoped>
.preview {
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 4px;
  border-radius: 16px;
  background: var(--bg);
  box-shadow: inset 0 0 0 2px var(--line);
}

.preview.landscape {
  aspect-ratio: 16 / 9;
}

/* Upright, but no taller than the landscape picture beside it would be. */
.preview.portrait {
  width: 40%;
  min-width: 140px;
  margin: 0 auto;
  aspect-ratio: 9 / 16;
}

.preview.thumb {
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
}

.row {
  display: flex;
  flex: 1 1 0;
  gap: 4px;
  min-height: 0;
}

.thumb .row {
  gap: 2px;
}

.pane {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  box-sizing: border-box;
  min-width: 0;
  min-height: 0;
  padding: 4px;
  overflow: hidden;
  border: 2px solid transparent;
  border-radius: 10px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  font-weight: 700;
}

.thumb .pane {
  padding: 0;
  border-width: 0;
  border-radius: 4px;
  color: var(--muted);
}

.pane {
  position: relative;
}

/* The day grid's tiles, faint, under the icon and the name. */
.tiles {
  position: absolute;
  inset: 3px;
  display: grid;
  gap: 2px;
  pointer-events: none;
}

.tiles i {
  border-radius: 2px;
  background: color-mix(in oklch, var(--muted) 16%, transparent);
}

.pane > :not(.tiles) {
  position: relative;
}

.caption {
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.pane.photo {
  background: color-mix(in oklch, var(--accent-2) 30%, var(--surface));
}

button.pane {
  cursor: pointer;
  touch-action: manipulation;
}

.pane.selected {
  border-color: var(--accent);
  background: color-mix(in oklch, var(--accent) 18%, var(--surface));
}

.pane:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

/* The layers' cells, over the rows; only the tiles take taps, so the rows show and work through the gaps. */
.layers {
  position: absolute;
  inset: 4px;
  display: grid;
  gap: 4px;
  pointer-events: none;
}

.thumb .layers {
  inset: 2px;
  gap: 2px;
}

.pane.tile {
  pointer-events: auto;
  border-color: var(--line);
  box-shadow: 0 4px 14px rgb(0 0 0 / 30%);
}

.thumb .pane.tile {
  box-shadow: 0 2px 6px rgb(0 0 0 / 30%);
}

.pane.tile.selected {
  border-color: var(--accent);
  background: color-mix(in oklch, var(--accent) 18%, var(--surface));
}

.name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
