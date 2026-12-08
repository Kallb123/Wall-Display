<script setup lang="ts">
import SpecialPerson from './SpecialPerson.vue'
import { Check, Star } from 'lucide-vue-next'
import {
  CLASSIC_STAR_SECTION_PADDING, STAR_GRID_GAP, STAR_GRID_PADDING, STAR_HEAD_HEIGHT, STAR_EXTRA_WIDTH, STAR_PROGRESS_GAP, STAR_PROGRESS_HEIGHT, STAR_SECTION_GAP, STAR_TILE_PADDING, STAR_WEEK_HEIGHT,
  classicStarPadding, starHeaderHeight, starIconRow, starProgressArea, starTileHeight, starTileWidth, starWeekFits, starsAsIcons,
} from '../../utils/starChart'
import type { StarIconRow } from '../../utils/starChart'
import { greetingSize } from '../../utils/specialDays'
import { styleOf } from '../../utils/views'
import type { ViewProps } from '../../utils/views'
import { DEFAULT_PANE_OPTIONS, DEFAULT_STAR_GRID } from '../../../shared/layouts'
import { starChartLayout } from '../../../shared/star-chart-layout'
import type { StarCard } from '../../../shared/star-chart-layout'

// The star chart (PR 5.20): a layout component, drawn in a pane of a custom
// layout or on the whole stage. A grid of person cards, `rows` by `columns`,
// one for each person with a chart in config order, left to right and then top
// to bottom. People beyond the grid are not shown, and tiles beyond the people
// are left blank: a card is never stretched to fill a tile it does not have.
//
// A card has a head (the person's initial in a circle of their colour, as the
// event badges are, their name, and at the right their total for the period,
// "7" or "7 / 10" with a star, and a caption "today" or "this week"), then the
// progress, then, when the card is tall enough, the week strip.
//
// The progress fills the card under the head (and above the week strip). It is
// star icons for a goal of ten or fewer and for no goal (the earned ones filled
// in the person's colour, the rest outlined; with no goal only the earned ones,
// as many as fit), and a bar for a bigger goal. The icons scale to fill the
// area: they wrap into the rows and columns that make them biggest, centred,
// and with no goal are sized for ten so a new star does not resize them. Stars
// beyond what the area can show, or past the goal, are "+N". The week
// strip has the seven days of the week today is in (the display's week start):
// the weekday's initial over the day's count, today picked out, the days to come
// faint, and, for a person whose period is a day and who has a goal, a day that
// met it is filled with a tick.
//
// What each card shows is the layout engine's (`starChartLayout`); the view only
// decides how much fits, from the card's size (`app/utils/starChart.ts`). Every
// size that capacity depends on is a constant there, set on the root as CSS
// variables, so the capacity and the drawing cannot drift. A card clips what
// does not fit. Colours are the theme's tokens plus each person's own colour.
//
// A goal reached for the period gives the card a ring and a faint wash of the
// person's colour. It is still, with no animation, so a wall that is left on
// does not burn it in or flicker.
//
// Classic (architecture §4.6a, mocks 6g to 6k and 6q) is this same component with
// other CSS and a little other markup, chosen by `data-style` on the root. There
// are no cards: each person has a ruled section (a 2px line above it and beside
// it, no gap), headed by a 28px dot in their colour in place of the initial
// circle, their name, and at the right the total in the heading font over
// "TODAY" or "THIS WEEK". The earned stars are filled and the rest of the goal
// are outlines in `faint`, sized and arranged by the same `starIconRow`; a goal
// over ten is a 24px bar. A goal reached is a 16% band of the person's colour
// behind the section, with no ring, and a tick disc beside the name so it is not
// told by colour alone. The week strip tints today. The title is taller (112px
// in landscape, 100px in portrait) and a takeover's greeting goes under it. In a
// pane the sections are flush, with the margin only on a full stage, so a section
// at `MIN_STAR_TILE` is exactly that size.
//
// Pane option: `show_title` (on unless the layout turns it off) is a header
// above the grid with "Stars" and the week it is for.
const props = defineProps<ViewProps>()

const options = computed(() => props.paneOptions ?? DEFAULT_PANE_OPTIONS)
const style = computed(() => styleOf(props, 'stars'))
const classic = computed(() => style.value === 'classic')
/** Classic only: the takeover's greeting, which goes under the title (Soft's chart has none), so it needs the title. */
/** The person the takeover's day is linked to, if any (Classic is the style that shows the greeting). */
const person = computed(() => props.specialDays.takeover?.person ?? null)
const greeting = computed(() => classic.value && options.value.show_title ? props.specialDays.takeover?.greeting ?? null : null)
const grid = computed(() => props.starGrid ?? DEFAULT_STAR_GRID)

const layout = computed(() => starChartLayout({
  now: props.now,
  timeZone: props.timezone,
  weekStart: props.weekStart,
  grid: grid.value,
  chart: props.stars ?? null,
}))

const headerHeight = computed(() => starHeaderHeight(options.value.show_title, style.value, props.stage.orientation, greeting.value !== null))
const tileWidth = computed(() => starTileWidth(props.stage.width, grid.value.columns, style.value, props.pane))
const tileHeight = computed(() => starTileHeight(props.stage.height, grid.value.rows, headerHeight.value, style.value, props.pane))
const showWeek = computed(() => starWeekFits(tileHeight.value, style.value))
/** The box the progress area gives its icons. */
const area = computed(() => starProgressArea(tileWidth.value, tileHeight.value, showWeek.value, style.value))

/** Classic: the 2px rules above a section (every row but the first) and beside it (every column but the first). */
const ruled = (index: number) => ({ 'rule-top': index >= grid.value.columns, 'rule-left': index % grid.value.columns > 0 })

/** Classic: the outline of a star is as thick as the mock's, a 14th of its size between 3px and 8px, in the icon's own units. */
const strokeOf = (size: number): string => `${24 * Math.min(8, Math.max(3, size * 0.07)) / size}`

/** The icons of a card's progress row, or null when it is a bar. */
function iconsOf(card: StarCard): StarIconRow | null {
  return starsAsIcons(card.goal) ? starIconRow(card.total, card.goal, area.value) : null
}

/** The bar's fill, 0 to 100. */
const barPercent = (card: StarCard): number => card.goal ? Math.min(100, Math.round(100 * card.total / card.goal)) : 0

const periodText = (card: StarCard): string => card.period === 'day' ? 'today' : 'this week'

const cssVars = computed(() => ({
  '--grid-padding': `${classic.value ? classicStarPadding(props.pane ?? false) : STAR_GRID_PADDING}px`,
  '--grid-gap': classic.value ? '0px' : `${STAR_GRID_GAP}px`,
  '--tile-padding': `${classic.value ? CLASSIC_STAR_SECTION_PADDING : STAR_TILE_PADDING}px`,
  '--title-height': `${headerHeight.value}px`,
  '--title-size': props.stage.orientation === 'portrait' ? '76px' : '84px',
  '--range-size': props.stage.orientation === 'portrait' ? '40px' : '48px',
  '--head-height': `${STAR_HEAD_HEIGHT}px`,
  '--section-gap': `${STAR_SECTION_GAP}px`,
  '--progress-height': `${STAR_PROGRESS_HEIGHT}px`,
  '--progress-gap': `${STAR_PROGRESS_GAP}px`,
  '--extra-width': `${STAR_EXTRA_WIDTH - STAR_PROGRESS_GAP}px`,
  '--week-height': `${STAR_WEEK_HEIGHT}px`,
  '--rows': grid.value.rows,
  '--columns': grid.value.columns,
}))
</script>

<template>
  <section class="view" :style="cssVars" data-testid="star-chart-view" :data-style="styleOf(props, 'stars')">
    <header v-if="options.show_title" class="title" data-testid="star-title">
      <h2>{{ layout.title }}</h2>
      <span class="range">{{ classic ? '' : 'This week · ' }}{{ layout.weekRange }}</span>
      <div v-if="greeting" class="greeting" data-testid="greeting" :style="{ fontSize: `${greetingSize(greeting)}px` }">
        {{ greeting }}
        <SpecialPerson v-if="person" :person="person" variant='dot' size="0.28em" inline />
      </div>
    </header>

    <div v-if="layout.cards.length" class="grid">
      <article
        v-for="(card, position) in layout.cards"
        :key="card.person.id"
        class="card"
        :class="[{ reached: card.reached }, classic ? ruled(position) : undefined]"
        :style="{ '--person': card.person.colour }"
        data-testid="star-card"
        :data-person="card.person.id"
        :data-reached="card.reached"
      >
        <div class="head">
          <span v-if="classic" class="dot" data-testid="star-initial" />
          <span v-else class="badge" data-testid="star-initial">{{ card.person.initial }}</span>
          <span class="name" data-testid="star-name">{{ card.person.name }}</span>
          <span v-if="classic && card.reached" class="tick-disc" data-testid="star-reached">
            <AppIcon :icon="Check" :size="26" />
          </span>
          <span class="total">
            <span class="figure" data-testid="star-total">
              <span class="number">{{ card.total }}</span>
              <span v-if="card.goal !== null" class="goal" data-testid="star-goal">/ {{ card.goal }}</span>
              <AppIcon :icon="Star" :size="40" class="mark" />
            </span>
            <span class="period" data-testid="star-period">{{ periodText(card) }}</span>
          </span>
        </div>

        <div class="progress" data-testid="star-progress">
          <template v-if="iconsOf(card)">
            <span
              class="icons"
              :style="{ '--icon-gap': `${iconsOf(card)!.gap}px`, width: `${iconsOf(card)!.perRow * iconsOf(card)!.size + (iconsOf(card)!.perRow - 1) * iconsOf(card)!.gap}px` }"
              data-testid="star-icons"
            >
              <AppIcon
                v-for="index in iconsOf(card)!.icons"
                :key="index"
                :icon="Star"
                :size="iconsOf(card)!.size"
                class="star"
                :class="index <= iconsOf(card)!.filled ? 'filled' : 'empty'"
                :style="classic ? { strokeWidth: strokeOf(iconsOf(card)!.size) } : undefined"
                data-testid="star-icon"
              />
            </span>
          </template>
          <span v-else class="bar" role="progressbar" :aria-valuenow="card.total" :aria-valuemax="card.goal ?? undefined" data-testid="star-bar">
            <span class="fill" :style="{ width: `${barPercent(card)}%` }" />
          </span>
          <span v-if="iconsOf(card) ? iconsOf(card)!.extra : card.extra" class="extra" data-testid="star-extra">+{{ iconsOf(card) ? iconsOf(card)!.extra : card.extra }}</span>
        </div>

        <div v-if="showWeek" class="week" data-testid="star-week">
          <div
            v-for="day in card.week"
            :key="day.date"
            class="day"
            :class="{ today: day.today, future: day.future, met: day.metGoal }"
            data-testid="star-day"
            :data-date="day.date"
            :data-today="day.today"
            :data-future="day.future"
            :data-met="day.metGoal"
          >
            <span class="weekday">{{ day.weekday.slice(0, 1) }}</span>
            <span class="count">
              <AppIcon v-if="day.metGoal" :icon="Check" :size="22" class="tick" data-testid="star-tick" />
              <template v-else>{{ day.count }}</template>
            </span>
          </div>
        </div>
      </article>
    </div>

    <div v-else class="empty" data-testid="star-empty">
      <AppIcon :icon="Star" :size="pane ? 96 : 140" />
      <p class="calm">
        No star charts yet
      </p>
    </div>
  </section>
</template>

<style scoped>
/* Sizes are px on the stage the view is laid out on; the ones the capacity depends on come from app/utils/starChart.ts as variables. */
.view {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  padding: var(--grid-padding);
  overflow: hidden;
  color: var(--text);
}

.title {
  display: flex;
  flex: none;
  align-items: baseline;
  justify-content: space-between;
  gap: 24px;
  box-sizing: border-box;
  height: var(--title-height);
  padding: 0 12px 20px;
}

.title h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 52px;
  font-weight: 400;
  line-height: 1;
}

.range {
  color: var(--muted);
  font-size: 28px;
  font-weight: 700;
  white-space: nowrap;
}

.grid {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
  grid-template-rows: repeat(var(--rows), minmax(0, 1fr));
  gap: var(--grid-gap);
  min-height: 0;
}

.card {
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: var(--section-gap);
  min-width: 0;
  min-height: 0;
  padding: var(--tile-padding);
  overflow: hidden;
  border-radius: 36px;
  background: var(--tile);
  color: var(--text);
}

/* A goal met: a ring and a faint wash of the person's colour. Still, so nothing on the wall flickers or burns in. */
.card.reached {
  background: color-mix(in oklch, var(--person) 14%, var(--tile));
  box-shadow: inset 0 0 0 4px var(--person);
}

.head {
  display: flex;
  flex: none;
  align-items: center;
  gap: 16px;
  height: var(--head-height);
  min-width: 0;
}

.badge {
  display: grid;
  flex: none;
  place-items: center;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  background: var(--person);
  color: var(--color-neutral-900);
  font-size: 34px;
  font-weight: 700;
}

.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 34px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.total {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}

.figure {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-display);
  line-height: 1;
}

.number {
  font-size: 56px;
  font-variant-numeric: tabular-nums;
}

.goal {
  color: var(--muted);
  font-size: 34px;
}

.mark {
  flex: none;
  color: var(--person);
  fill: var(--person);
}

.period {
  color: var(--muted);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 0.06em;
  line-height: 24px;
  text-transform: uppercase;
}

/* Fills what the card has left; the icons wrap into the grid the capacity worked out, at the size it worked out. */
.progress {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: var(--progress-gap);
  min-width: 0;
  min-height: var(--progress-height);
}

.icons {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--icon-gap);
}

.star {
  flex: none;
}

.star.filled {
  color: var(--person);
  fill: var(--person);
}

.star.empty {
  color: var(--muted);
  fill: none;
  opacity: 0.5;
}

.bar {
  flex: 1;
  align-self: center;
  height: 24px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in oklch, var(--text) 12%, transparent);
}

.fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--person);
}

.extra {
  flex: none;
  width: var(--extra-width);
  white-space: nowrap;
  color: var(--accent-ink);
  font-size: 34px;
  font-weight: 700;
}

.week {
  display: grid;
  flex: none;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
  height: var(--week-height);
}

.day {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  padding: 8px 0;
  border-radius: 18px;
}

.day.today {
  background: color-mix(in oklch, var(--text) 12%, transparent);
}

.day.future {
  opacity: 0.4;
}

.weekday {
  color: var(--muted);
  font-size: 22px;
  font-weight: 700;
  line-height: 26px;
}

.count {
  display: grid;
  place-items: center;
  min-width: 40px;
  height: 40px;
  box-sizing: border-box;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 30px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  line-height: 1;
}

/* A day that met the goal: filled in the person's colour, with a tick for the number. */
.day.met .count {
  background: var(--person);
  color: var(--color-neutral-900);
}

.empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 32px;
  color: var(--muted);
}

.calm {
  margin: 0;
  font-family: var(--font-display);
  font-size: 96px;
}

/* ---- Classic (architecture §4.6a, mocks 6g to 6k and 6q) ----
   Ruled sections in place of cards. Sizes the capacity depends on are the variables set from app/utils/starChart.ts. */
.view[data-style='classic'] .title {
  display: block;
  padding: 0 16px;
  overflow: hidden;
}

.view[data-style='classic'] .title h2 {
  display: inline;
  font-size: var(--title-size);
  letter-spacing: -0.02em;
}

.view[data-style='classic'] .range {
  margin-left: 20px;
  font-family: var(--font-display);
  font-size: var(--range-size);
  font-weight: 400;
}

/* A takeover's greeting, under the title in the palette's accent. */
.greeting {
  margin-top: 8px;
  color: var(--accent);
  font-family: var(--font-display);
  line-height: 1;
}

.view[data-style='classic'] .card {
  border-radius: 0;
  background: none;
}

.view[data-style='classic'] .card.rule-top {
  border-top: var(--classic-rule-major) solid var(--line);
}

.view[data-style='classic'] .card.rule-left {
  border-left: var(--classic-rule-major) solid var(--line);
}

/* A goal met: a 16% band of the person's colour, the same shape as today's tint elsewhere, and no ring (the tick beside the name says it too). */
.view[data-style='classic'] .card.reached {
  background: none;
  box-shadow: none;
}

.view[data-style='classic'] .card.reached::before {
  content: '';
  position: absolute;
  inset: var(--classic-today-inset);
  border-radius: var(--classic-today-radius);
  background: color-mix(in oklch, var(--person) 16%, var(--bg));
  pointer-events: none;
}

.view[data-style='classic'] .head,
.view[data-style='classic'] .progress,
.view[data-style='classic'] .week {
  position: relative;
}

.view[data-style='classic'] .dot {
  flex: none;
  width: 28px;
  height: 28px;
  margin: 0 4px;
  border-radius: 50%;
  background: var(--person);
}

.view[data-style='classic'] .name {
  flex: 0 1 auto;
}

.view[data-style='classic'] .tick-disc {
  display: grid;
  flex: none;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--person);
  color: var(--color-neutral-900);
}

.view[data-style='classic'] .tick-disc svg,
.view[data-style='classic'] .tick {
  stroke-width: 3.2;
}

.view[data-style='classic'] .total {
  margin-left: auto;
}

.view[data-style='classic'] .period {
  letter-spacing: var(--classic-heading-spacing);
}

/* `.empty` is also the "No star charts yet" box (a growing flex column), which an outlined star's class would otherwise pick up and be squeezed by. */
.view[data-style='classic'] .star.empty {
  flex: none;
  color: var(--faint);
  opacity: 1;
}

.view[data-style='classic'] .bar {
  background: var(--line);
}

.view[data-style='classic'] .day {
  border-radius: var(--classic-today-radius);
}

.view[data-style='classic'] .day.today {
  background: var(--today-cell);
}

.view[data-style='classic'] .tick {
  width: 24px;
  height: 24px;
}
</style>
