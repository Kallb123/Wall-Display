<script setup lang="ts">
import { NO_TILES } from '../../../shared/tiles'
import { chosenTiles, largestFit, shownTiles } from '../../utils/tiles'
import type { ViewProps } from '../../utils/views'
import TileCard from './TileCard.vue'

// Home Assistant entity tiles (issue 73): a layout component, drawn in a pane
// of a custom layout or on the whole stage. Small cards, one for each tile that
// shows now (every one of its conditions holds, against the readings and the
// wall's clock), in the order of the Tiles tab, wrapping onto as many lines as they need and
// centred in the pane. A tile that does not show takes no room, so the others
// close up; with none to show the pane is empty.
//
// Each card is a TileCard, which the settings page's tile editor also draws as
// its preview.
//
// When the tiles do not fit the pane they are all shrunk together, by the
// largest factor at which they do (`largestFit`): they are laid out across the
// pane's width divided by the factor, so they wrap as they would on a bigger
// pane, and then scaled down to it. The fit is measured in the browser, after
// mount, when the tiles or what they say change, when the pane changes size
// and when the fonts have loaded. With no layout engine (happy-dom) everything
// measures 0, and the tiles are drawn as they are.
//
// Nothing moves or blinks: a wall that is left on must not burn in or flicker.
const props = defineProps<ViewProps>()

// The pane may have chosen some of the tiles (its `tile_ids` option); a full-screen view draws them all.
const wall = computed(() => chosenTiles(props.tiles ?? NO_TILES, props.paneOptions?.tile_ids ?? null))
const tiles = computed(() => shownTiles(wall.value, props.now, props.timezone))

const root = ref<HTMLElement | null>(null)
const list = ref<HTMLElement | null>(null)
/** The factor the tiles are drawn at to fit the pane, and the width they are laid out across (null for the pane's own). */
const fit = ref<{ scale: number, width: number | null }>({ scale: 1, width: null })

/** What the tiles looked like when they were last fitted: the fit runs again only when this changes, not at every tick of the clock. */
let fitted = ''
let frame = 0

function measure() {
  frame = 0
  const box = root.value
  const inner = list.value
  if (!box || !inner) return
  const style = getComputedStyle(box)
  const width = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  const height = box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
  const signature = JSON.stringify([width, height, tiles.value.map(({ id, value, scale }) => [id, value, scale])])
  if (signature === fitted) return
  fitted = signature
  if (width <= 0 || height <= 0) return
  const fits = (scale: number) => {
    inner.style.width = `${width / scale}px`
    return inner.offsetHeight * scale <= height && inner.scrollWidth <= Math.ceil(width / scale)
  }
  const scale = largestFit(fits)
  const fitWidth = scale === 1 ? null : width / scale
  // Put back what the template sets, as Vue does not set a style again that it thinks is already there.
  inner.style.width = fitWidth === null ? '' : `${fitWidth}px`
  if (fit.value.scale !== scale || fit.value.width !== fitWidth) fit.value = { scale, width: fitWidth }
}

function schedule() {
  if (frame === 0 && typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(measure)
}

let observer: ResizeObserver | null = null
onMounted(() => {
  schedule()
  if (typeof ResizeObserver === 'function' && root.value) {
    observer = new ResizeObserver(schedule)
    observer.observe(root.value)
  }
  void document.fonts?.ready.then(() => {
    fitted = ''
    schedule()
  })
})
onUpdated(schedule)
onBeforeUnmount(() => {
  observer?.disconnect()
  if (frame !== 0) cancelAnimationFrame(frame)
})
</script>

<template>
  <section ref="root" class="view" data-testid="tiles-view" :data-orientation="stage.orientation">
    <p v-if="wall.tiles.length === 0" class="none" data-testid="tiles-none">
      No tiles set up
    </p>
    <div
      v-else
      ref="list"
      class="tiles"
      :style="fit.width === null ? undefined : { width: `${fit.width}px`, transform: `scale(${fit.scale})` }"
      :data-fit="fit.scale"
    >
      <TileCard v-for="tile in tiles" :key="tile.id" :tile="tile" />
    </div>
  </section>
</template>

<style scoped>
/* Sizes are px on the stage the view is laid out on, at the middle size; a tile's own size zooms its card. */
.view {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px;
  overflow: hidden;
  color: var(--text);
}

/* As wide as the pane, or wider by the fit's factor and scaled down by it about the centre. Never narrower, so the tiles wrap where the pane's edge is. */
.tiles {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-content: center;
  align-items: center;
  justify-content: center;
  gap: 32px;
  box-sizing: border-box;
  width: 100%;
  transform-origin: center;
}

.none {
  margin: 0;
  color: var(--muted);
  font-family: var(--font-display);
  font-size: 64px;
}
</style>
