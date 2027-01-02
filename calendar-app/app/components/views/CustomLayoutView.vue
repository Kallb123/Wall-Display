<script setup lang="ts">
import type { Component } from 'vue'
import { todayIn } from '../../../shared/dates'
import { dayGridShape } from '../../../shared/day-grid-layout'
import type { View } from '../../../shared/display'
import { isTilesComponent, paneOptions, tilesChosenElsewhere } from '../../../shared/layouts'
import type { LayoutComponent, ResolvedPaneOptions } from '../../../shared/layouts'
import { bleeds, edgeBleed, NO_BLEED, PANE_RADIUS, paneClipPath } from '../../utils/bleed'
import type { Bleed } from '../../utils/bleed'
import { layoutFontStyle } from '../../utils/layoutFonts'
import { layoutPanes, paneFit } from '../../utils/layouts'
import type { PaneBox, RoundedCorners } from '../../utils/layouts'
import { ALL_SOFT, isStyledComponent, paneStyle } from '../../../shared/styles'
import type { Style } from '../../../shared/styles'
import { styleOf } from '../../utils/views'
import type { ViewProps } from '../../utils/views'
import AgendaClassicView from './AgendaClassicView.vue'
import AgendaView from './AgendaView.vue'
import DayGridView from './DayGridView.vue'
import MonthClassicView from './MonthClassicView.vue'
import MonthSoftView from './MonthSoftView.vue'
import NightView from './NightView.vue'
import PhotoView from './PhotoView.vue'
import StarChartView from './StarChartView.vue'
import TilesView from './TilesView.vue'
import TodayView from './TodayView.vue'
import WeekPartsView from './WeekPartsView.vue'
import WeekView from './WeekView.vue'

// The layout on the wall (PR 5.17, architecture §4.8), whether one of the
// pre-made ones (shared/premade-layouts.ts) or a user's own: an arrangement of
// the view components, each in a pane of the stage. Everything the wall shows
// is drawn here. It cuts the stage into panes (`layoutPanes`, the arrangement
// for the stage's orientation) and gives each to the view that draws it,
// telling each it is a pane unless the layout is that view alone.
//
// A pane smaller than its view was designed for (`paneFit`) is not squeezed:
// the view is laid out on a virtual stage at its minimum size, and that is
// scaled down to the pane with a transform, so nothing overflows or clips. The
// photo frame needs no minimum and draws to any box. The photo pane has its
// inner corners rounded (all square when its
// `rounded_corners` option is off), and the tile colour until
// the first photo has loaded. A takeover's palette is the stage's and reaches
// every calendar pane; the photo covers its own.
//
// While burn-in shifting is on, a photo pane on the stage's edge draws its photo
// past the edge (`edgeBleed`, utils/bleed.ts), so the strip the shift uncovers
// beside it is photo and not the ground. The pane is then clipped to an outline
// (`paneClipPath`) rather than by its own box, which takes in the bleed and keeps
// the rounded corners where they are, and the view does not clip to the stage.
//
// A layer's tiles (issue 184) float over the rows: each is a pane like any
// other, but stacked above the rows by its layer, with every corner rounded that
// is not the stage's, the ground under it so it is opaque, and a soft shadow so
// it reads as lifted. The rows under a tile do not move. A Tiles pane on a layer
// can be see-through: its layout's `background_opacity` fades its ground and
// its shadow, down to none at 0, so only its cards float over the rows.
//
// The layout's own fonts for the clock and the day numbers are CSS variables on
// the root, so they reach every pane (utils/layoutFonts.ts).
// A boolean prop that is left out is false to Vue, but a clip plays when `mediaPlays` is left out (utils/views.ts), so it is given no default instead.
const props = withDefaults(defineProps<ViewProps>(), { mediaPlays: undefined })

const components: Record<LayoutComponent, Component> = {
  month: MonthSoftView,
  week: WeekView,
  week_parts: WeekPartsView,
  agenda: AgendaView,
  photo: PhotoView,
  days: DayGridView,
  today: TodayView,
  stars: StarChartView,
  tiles: TilesView,
  tiles_2: TilesView,
  tiles_3: TilesView,
  tiles_4: TilesView,
  night: NightView,
}

/** The month and the agenda are a component for each style; the others draw both styles themselves, from the `styles` their pane is given. */
const componentFor = (component: LayoutComponent, style: Style): Component => {
  if (style === 'classic' && component === 'month') return MonthClassicView
  if (style === 'classic' && component === 'agenda') return AgendaClassicView
  return components[component]
}

const arrangement = computed(() => {
  const layout = props.layout
  if (!layout) return null
  return props.stage.orientation === 'portrait' ? layout.portrait : layout.landscape
})

const panes = computed(() => {
  if (!arrangement.value) return []
  return layoutPanes(arrangement.value, props.stage).map((box) => {
    const options = paneOptions(props.layout, box.component)
    const bleed = box.component === 'photo' ? edgeBleed(box, props.stage, props.burnIn ?? false) : NO_BLEED
    // The pane's `style` option decides for its own component: `display` follows the wall, and the other components keep the wall's styles.
    const style = isStyledComponent(box.component) ? paneStyle(styleOf(props, box.component), options.style) : 'soft'
    const styles = isStyledComponent(box.component) ? { ...(props.styles ?? ALL_SOFT), [box.component]: style } : props.styles
    return { box, options, bleed, styles, view: componentFor(box.component, style), fit: paneFit(box.component, box, box.grid && dayGridShape(box.grid, props.daysFrom ?? todayIn(props.now, props.timezone), props.weekStart), options, box.starGrid) }
  })
})

/** Whether any pane draws past the stage's edge, when the view must not clip to it. */
const anyBleed = computed(() => panes.value.some(({ bleed }) => bleeds(bleed)))

/** A layout of one pane fills the stage, so its view is the full view and not a pane of one. */
const single = computed(() => panes.value.length === 1)

/** The view a pane tells its component it is: its own, or `custom` for a component that is not a view (the day grid, the Today panel, the star chart and the tiles). */
const viewOf = (component: LayoutComponent): View => (component === 'days' || component === 'today' || component === 'stars' || isTilesComponent(component) ? 'custom' : component)

/** What only a Tiles pane is told: where its cards keep to, and which tiles the other Tiles panes chose. */
const tilesPropsOf = (box: PaneBox): Pick<ViewProps, 'anchor' | 'tilesElsewhere'> =>
  isTilesComponent(box.component) ? { anchor: tilesAnchor(box, props.stage), tilesElsewhere: tilesChosenElsewhere(props.layout, box.component) } : {}

const SQUARE: RoundedCorners = { topLeft: false, topRight: false, bottomRight: false, bottomLeft: false }

/** How opaque a pane on a layer draws its ground, from 0 to 1: only a Tiles pane's can be faded. */
const groundOf = (box: PaneBox, options: ResolvedPaneOptions): number => box.layer > 0 && isTilesComponent(box.component) ? options.background_opacity / 100 : 1

const boxStyle = (box: PaneBox, bleed: Bleed, roundedCorners: boolean, ground: number) => {
  const rounded = roundedCorners ? box.rounded : SQUARE
  return {
    ...(ground !== 1 && { '--ground-alpha': ground }),
    left: `${box.x}px`,
    top: `${box.y}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    ...(box.layer > 0 && { zIndex: box.layer }),
    ...((box.component === 'photo' || box.layer > 0) && (bleeds(bleed)
      ? { clipPath: paneClipPath(box.width, box.height, rounded, bleed), '--bleed': `${Math.max(bleed.top, bleed.right, bleed.bottom, bleed.left)}px` }
      : { borderRadius: [rounded.topLeft, rounded.topRight, rounded.bottomRight, rounded.bottomLeft].map(round => round ? `${PANE_RADIUS}px` : '0').join(' ') })),
  }
}
</script>

<template>
  <section v-if="panes.length" class="view" :class="{ bleeding: anyBleed }" :style="layoutFontStyle(layout?.fonts)" data-testid="custom-layout-view">
    <div
      v-for="{ box, fit, options, bleed, styles, view } in panes"
      :key="box.component"
      class="layout-pane"
      :class="{ 'photo': box.component === 'photo', 'bleeding': bleeds(bleed), 'tile': box.layer > 0, 'see-through': groundOf(box, options) !== 1 }"
      :style="boxStyle(box, bleed, options.rounded_corners, groundOf(box, options))"
      :data-testid="`layout-pane-${box.component}`"
      :data-layer="box.layer > 0 ? box.layer : undefined"
    >
      <div
        class="virtual-stage"
        :style="{ width: `${fit.stage.width}px`, height: `${fit.stage.height}px`, transform: fit.scale === 1 ? undefined : `scale(${fit.scale})` }"
        :data-scale="fit.scale"
      >
        <component :is="view" v-bind="{ ...props, ...tilesPropsOf(box) }" :styles="styles" :view="viewOf(box.component)" :stage="fit.stage" :pane="!single" :day-grid="box.grid" :star-grid="box.starGrid" :pane-options="options" :bleed="bleeds(bleed) ? bleed : undefined" />
      </div>
    </div>
  </section>
  <div v-else class="empty" data-testid="custom-layout-empty">
    No layout
  </div>
</template>

<style scoped>
.view {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

/* The pane's box on the stage, which clips whatever the view draws beyond it. Not called `pane`: the views use that class for themselves in a shared stage (`.pane .title` is a smaller heading), and scoped rules match an ancestor's class in another component. */
.layout-pane {
  position: absolute;
  overflow: hidden;
  isolation: isolate;
}

.layout-pane.photo {
  background: var(--tile);
}

/* A layer's tile, over the rows: opaque, and lifted off them a little. */
.layout-pane.tile {
  background: var(--bg);
  box-shadow: 0 12px 40px rgb(0 0 0 / 28%);
}

/* A Tiles pane on a layer whose layout fades its ground: the ground and the shadow fade together. */
.layout-pane.tile.see-through {
  background: color-mix(in srgb, var(--bg) calc(var(--ground-alpha) * 100%), transparent);
  box-shadow: 0 12px 40px rgb(0 0 0 / calc(var(--ground-alpha) * 28%));
}

.layout-pane.tile.photo {
  background: var(--tile);
}

/* Clipped by its outline (`paneClipPath`), which takes in the bleed; the shadow is the tile colour under it until the first photo has loaded. */
.layout-pane.bleeding {
  overflow: visible;
  box-shadow: 0 0 0 var(--bleed) var(--tile);
}

/* A pane draws past the stage's edge, and the stage clips it. */
.view.bleeding {
  overflow: visible;
}

/* The view is laid out at this size, which is the pane's or, for a pane that is too small, the view's minimum; the transform shrinks it to the pane. */
.virtual-stage {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: top left;
}

.empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted, currentColor);
  font-family: var(--font-display);
  font-size: 96px;
}
</style>
