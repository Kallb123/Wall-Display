<script setup lang="ts">
import { History } from 'lucide-vue-next'
import { NO_TILES } from '../../../shared/tiles'
import { largestFit, shownTiles } from '../../utils/tiles'
import type { ViewProps } from '../../utils/views'

// Home Assistant entity tiles (issue 73): a layout component, drawn in a pane
// of a custom layout or on the whole stage. Small cards, one for each tile that
// shows now (every one of its conditions holds, against the readings and the
// wall's clock), in config order, wrapping onto as many lines as they need and
// centred in the pane. A tile that does not show takes no room, so the others
// close up; with none to show the pane is empty.
//
// A card has the tile's icon (a named icon or an emoji) on the left, and on the
// right its label over its value and unit. The tile's colour tints the icon and
// the value; without one they are the theme's text colour. A tile's size scales
// the whole card, on the photo frame's overlay scale (`OVERLAY_SIZE_SCALES`). A
// reading the server has not been able to refresh for a while is still shown,
// faded and with a small clock by the label, so it reads as old. A tile with no
// value (not read yet, or unavailable) shows a dash.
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

const wall = computed(() => props.tiles ?? NO_TILES)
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
      <article
        v-for="tile in tiles"
        :key="tile.id"
        class="tile"
        :class="{ stale: tile.value.stale, unknown: !tile.value.known }"
        :style="{ ...(tile.colour && { '--tint': tile.colour }), ...(tile.scale !== 1 && { zoom: tile.scale }) }"
        :data-testid="`tile-${tile.id}`"
      >
        <span v-if="tile.icon" class="icon" aria-hidden="true">
          <span v-if="typeof tile.icon === 'string'" class="emoji">{{ tile.icon }}</span>
          <component :is="tile.icon" v-else :size="88" :stroke-width="2.25" />
        </span>
        <div class="text">
          <span class="label">
            {{ tile.label }}
            <History v-if="tile.value.stale" class="old" :size="34" :stroke-width="2.5" aria-label="Last known value" data-testid="tile-stale" />
          </span>
          <span class="value" data-testid="tile-value">{{ tile.value.text }}<span v-if="tile.value.unit" class="unit">{{ tile.value.unit }}</span></span>
        </div>
      </article>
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

.tile {
  --tint: var(--text);

  display: flex;
  align-items: center;
  gap: 32px;
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  padding: 32px 48px 32px 36px;
  border-radius: 36px;
  background: var(--tile);
}

.icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 112px;
  height: 112px;
  color: var(--tint);
}

.emoji {
  font-size: 88px;
  line-height: 1;
}

.text {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.label {
  display: flex;
  align-items: center;
  gap: 12px;
  overflow: hidden;
  color: var(--muted);
  font-size: 40px;
  font-weight: 700;
  line-height: 1.2;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.value {
  overflow: hidden;
  color: var(--tint);
  font-family: var(--font-display);
  font-size: 88px;
  line-height: 1.1;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.unit {
  margin-left: 0.15em;
  font-size: 0.55em;
}

.tile.unknown .value {
  color: var(--muted);
}

/* The last known value, not refreshed for a while: faded, with a clock by the label. */
.tile.stale .value,
.tile.stale .icon {
  opacity: 0.5;
}

.old {
  flex: none;
}

.none {
  margin: 0;
  color: var(--muted);
  font-family: var(--font-display);
  font-size: 64px;
}
</style>
