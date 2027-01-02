<script setup lang="ts">
import { DEFAULT_PANE_OPTIONS } from '../../../shared/layouts'
import { NO_TILES } from '../../../shared/tiles'
import { chosenTiles, largestFit, shownTiles, tileLookOf } from '../../utils/tiles'
import type { ViewProps } from '../../utils/views'
import TileCard from './TileCard.vue'

// Home Assistant entity tiles (issue 73): a layout component, drawn in a pane
// of a custom layout or on the whole stage. Small cards, one for each tile that
// shows now (every one of its conditions holds, against the readings and the
// wall's clock), in the order of the tile list, wrapping onto as many lines as they need and
// centred in the pane, or kept to the wall's edges when the pane is in a corner
// or against an edge (`anchor`, from `tilesAnchor`). A tile that does not show takes no room, so the others
// close up; with none to show the pane is empty.
//
// Each card is a TileCard, which the settings page's tile editor also draws as
// its preview. The layout sets how the cards are drawn (`tileLookOf`): the size
// of every tile and of each one, and how opaque each card's background and
// content are; how opaque everything on the pane is (`foreground_opacity`); and
// whether the cards are the theme's or glass (`card_style`).
// The pane's own background is the layout view's (CustomLayoutView).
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

// The pane may have chosen some of the tiles (its `tile_ids` option), or leave out those that the layout's other Tiles panes chose; a full-screen view draws them all.
const wall = computed(() => chosenTiles(props.tiles ?? NO_TILES, props.paneOptions?.tile_ids ?? null, props.tilesElsewhere))
/** Nothing to draw, now or later, and worth saying so. A pane whose tiles were all chosen by the layout's other Tiles panes is just empty. */
const noTiles = computed(() => wall.value.tiles.length === 0 && (!props.tilesElsewhere?.length || !props.tiles?.tiles.length))
const options = computed(() => props.paneOptions ?? DEFAULT_PANE_OPTIONS)
/** How opaque everything the pane draws is, from 0 to 1. */
const foreground = computed(() => options.value.foreground_opacity / 100)
/**
 * Glass cards blur what is behind the pane, which an ancestor with an opacity
 * cuts off. So on glass the pane's fade goes into each card's own (its
 * background, with its blur and shadow, and its content) and not on the list.
 */
const fadesCards = computed(() => options.value.card_style === 'glass' && foreground.value !== 1)
const tiles = computed(() => shownTiles(wall.value, props.now, props.timezone).map((tile) => {
  const look = tileLookOf(options.value, tile.id)
  return { tile, look: fadesCards.value ? { ...look, background: look.background * foreground.value, foreground: look.foreground * foreground.value } : look }
}))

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
  const signature = JSON.stringify([width, height, tiles.value.map(({ tile, look }) => [tile.id, tile.value, look.scale])])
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
  <section ref="root" class="view" :class="[`x-${anchor?.x ?? 'center'}`, `y-${anchor?.y ?? 'center'}`]" data-testid="tiles-view" :data-orientation="stage.orientation">
    <p v-if="noTiles" class="none" data-testid="tiles-none">
      No tiles set up
    </p>
    <div
      v-else
      ref="list"
      class="tiles"
      :style="{ ...(fit.width !== null && { width: `${fit.width}px`, transform: `scale(${fit.scale})`, transformOrigin: `${anchor?.x ?? 'center'} ${anchor?.y ?? 'center'}` }), ...(foreground !== 1 && !fadesCards && { opacity: foreground }) }"
      :data-fit="fit.scale"
    >
      <TileCard v-for="{ tile, look } in tiles" :key="tile.id" :tile="tile" :look="look" />
    </div>
  </section>
</template>

<style scoped>
/* Sizes are px on the stage the view is laid out on, at the middle size; the size the layout sets zooms each card. */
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

/* As wide as the pane, or wider by the fit's factor and scaled down by it about the point the tiles keep to. Never narrower, so the tiles wrap where the pane's edge is. */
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
}

/* A pane against the wall's edges keeps its tiles, and each line of them, to those edges. */
.x-left,
.x-left .tiles {
  justify-content: flex-start;
}

.x-right,
.x-right .tiles {
  justify-content: flex-end;
}

.y-top,
.y-top .tiles {
  align-items: flex-start;
}

.y-bottom,
.y-bottom .tiles {
  align-items: flex-end;
}

.none {
  margin: 0;
  color: var(--muted);
  font-family: var(--font-display);
  font-size: 64px;
}
</style>
