<script setup lang="ts">
import { columnsWithRoom } from '~/utils/artRoom'
import { badgesOf } from '~/utils/monthPanel'
import type { LaneSpans } from '~/utils/monthPanel'
import { isFilled } from '~/utils/eventFill'
import { eventLabel } from '~/utils/eventLabel'
import { classicCellBackground, classicGround, classicTimedStyle } from '~/utils/monthClassic'
import { cellWeatherOf, monthBarStyle, numberColours } from '~/utils/monthSoft'
import type { Decorations } from '~/utils/monthSoft'
import type { DayCell, WeekRow } from '../../../../shared/month-layout'
import SpecialPerson from '../SpecialPerson.vue'
import TileArtFill from '../TileArtFill.vue'
import { specialDayArtUrl } from '../../../../shared/special-days'
import type { WeatherSnapshot } from '../../../../shared/weather'

// One ruled week of the Classic month's grid (mocks 1a and 5a). A 2px rule
// above it, then the date, the lanes for events and whatever room is left:
// everything in the week (the cells and their art and date rows, the bars across
// them, the timed rows, "+N more" and the veils over the days that are out of
// reach) is placed on this one grid, so a bar can run across cells. Which lane
// each is in is worked out by `monthLayout`, as for Soft; this draws it. There
// are no tiles: a cell has a background only for today and for a special day
// (the same rounded shape), and the past is a veil over each run of days.
//
// The portrait rules below rely on the view's `.portrait` class on an ancestor.
const props = defineProps<{
  week: WeekRow
  /** The lanes the week was laid out with. */
  lanes: number
  /** This week's lane spans for wrapping titles, or null when the option is off. */
  spans: LaneSpans | null
  decorated: Decorations
  weather: WeatherSnapshot | null
  today: string
  portrait: boolean
  /** "Colour whole events": timed rows become flat strips in the person's fill. */
  fillEvents: boolean
  /** Whether coloured events keep their dots. */
  showInitials: boolean
  /** Whether a cell shows its forecast, and whether that is the icon alone. */
  cellWeather: boolean
  compactTiles: boolean
}>()

const root = ref<HTMLElement | null>(null)
const size = useBoxSize(root)

/** The date row with what is above and below it, the same for a lane, and the space under the art (px), as in the styles below. */
const DATE_ROW = 59
const LANE_ROW = 39
const ART_INSET = 12

/** The columns with room for a special day's art under their events. Until the week is measured it is as tall as its lanes. */
const roomy = computed(() => columnsWithRoom({
  week: props.week,
  spans: props.spans,
  height: (size.height ? size.height - DATE_ROW : props.lanes * LANE_ROW) - ART_INSET,
  tileWidth: size.width / 7,
  times: !props.portrait,
}))
const fillsCell = (cell: DayCell) => roomy.value.has(cell.column) && !!props.decorated.get(cell.date)?.art.length
/** The art by the date: none when it fills the cell instead. */
const headArt = (cell: DayCell): string[] => fillsCell(cell) ? [] : props.decorated.get(cell.date)?.art ?? []

/** Whether a special day's art or its person's dot holds the top-right of a cell. */
const hasArtOn = (cell: DayCell) => !!(headArt(cell).length || props.decorated.get(cell.date)?.people.length)

const { days: binDays } = useBins()
/** Whether a day has too many bins beside its number for the wind to fit as well. */
const crowded = (cell: DayCell) => (binDays.value.get(cell.date)?.length ?? 0) > 1

const weatherOf = (cell: DayCell) => cellWeatherOf(cell.date, props.weather, props.today, {
  shown: props.cellWeather,
  compact: props.compactTiles,
  hasArt: hasArtOn(cell),
})
</script>

<template>
  <div ref="root" class="week" :style="{ '--lanes': lanes }">
    <template v-for="cell in week.cells" :key="cell.date">
      <div
        class="cell"
        :style="{ gridColumn: cell.column + 1, background: classicCellBackground(cell, decorated) }"
        data-testid="day-tile"
        :data-date="cell.date"
        :data-today="cell.today"
        :data-special="decorated.get(cell.date)?.id"
      />
      <TileArtFill v-if="fillsCell(cell)" class="art-fill" :style="{ gridColumn: cell.column + 1, gridRow: `${roomy.get(cell.column)! + 2} / -1` }" :art="decorated.get(cell.date)!.art" />
      <div v-if="hasArtOn(cell)" class="cell-art" :style="{ gridColumn: cell.column + 1 }">
        <SpecialPerson
          v-for="person in decorated.get(cell.date)!.people"
          :key="person.id"
          :person="person"
          variant="dot"
          size="16px"
        />
        <img
          v-for="(name, index) in headArt(cell)"
          :key="`${name}-${index}`"
          :src="specialDayArtUrl(name)"
          alt=""
          draggable="false"
          data-testid="tile-art"
        >
      </div>
      <div class="date" :style="{ gridColumn: cell.column + 1 }">
        <span class="number" :style="numberColours(cell)" :data-testid="cell.today ? 'today-number' : undefined">{{ cell.day }}</span>
        <BinMarks class="cell-bins" :date="cell.date" :size="26" />
        <span v-if="weatherOf(cell)" class="cell-weather" data-testid="cell-weather" :data-date="cell.date">
          <AppIcon v-if="weatherOf(cell)!.icon" :icon="weatherOf(cell)!.icon!" :size="26" />
          <span v-if="weatherOf(cell)!.text">{{ weatherOf(cell)!.text }}</span>
          <WindMark v-if="weatherOf(cell)!.wind && !crowded(cell)" :wind="weatherOf(cell)!.wind!" short />
        </span>
      </div>
    </template>

    <div
      v-for="(bar, barIndex) in week.bars"
      :key="`${bar.event.id}-${bar.column}`"
      class="bar"
      :style="monthBarStyle(bar, spans?.bars[barIndex])"
      :class="{ tall: (spans?.bars[barIndex] ?? 1) > 1 }"
      data-motion="event"
      data-testid="event"
      data-kind="bar"
    >
      <span v-if="bar.initials.length" class="dots">
        <span
          v-for="badge in badgesOf(bar)"
          :key="badge.id"
          class="dot"
          :style="{ background: badge.colour }"
        />
      </span>
      <span class="name">{{ eventLabel(bar.event) }}</span>
    </div>

    <div
      v-for="(row, rowIndex) in week.timed"
      :key="row.event.id"
      class="timed"
      :class="{ tall: (spans?.timed[rowIndex] ?? 1) > 1, filled: isFilled(row.event, fillEvents) }"
      data-kind="timed"
      :style="classicTimedStyle(row, classicGround(week.cells[row.column]!, decorated), fillEvents, spans?.timed[rowIndex])"
      data-motion="event"
      data-testid="event"
    >
      <span v-if="row.initials.length && showInitials" class="dots">
        <span
          v-for="badge in badgesOf(row)"
          :key="badge.id"
          class="dot"
          :style="{ background: badge.colour }"
        />
      </span>
      <span v-if="!portrait" class="time">{{ row.time }}</span>
      <span class="name">{{ eventLabel(row.event) }}</span>
    </div>

    <div
      v-for="more in week.more"
      :key="more.column"
      class="more"
      :style="{ gridColumn: more.column + 1, gridRow: more.lane + 2 }"
      data-motion="event"
      data-testid="more"
    >
      +{{ more.count }} more
    </div>

    <!-- Last, so it is over the cells and what is on them. -->
    <div
      v-for="veil in week.veils"
      :key="veil.column"
      class="veil"
      :style="{ gridColumn: `${veil.column + 1} / span ${veil.span}` }"
      data-testid="veil"
    />
  </div>
</template>

<style scoped>
/* A 2px rule, then the date, the lanes for events and whatever room is left. Everything in the week is placed on this one grid, so a bar can run across cells. */
.week {
  display: grid;
  flex: 1;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  grid-template-rows: 50px repeat(var(--lanes), var(--classic-lane)) 1fr;
  row-gap: 5px;
  min-height: 0;
  padding-top: 4px;
  border-top: var(--classic-rule-major) solid var(--line);
}

/* The portrait stage: six lanes, which may be a little under their 34px when the band is tall (a takeover's greeting makes it so), so that six still fit. */
.portrait .week {
  grid-template-rows: 50px repeat(var(--lanes), minmax(28px, var(--classic-lane))) 1fr;
}

/* A cell, today's tint or a special day's; the veil over a run of past days has the same shape. */
.cell,
.veil {
  grid-row: 1 / -1;
  margin: 0 var(--classic-today-inset) 6px;
  border-radius: var(--classic-today-radius);
}

/* Positioned, as the art that fills a cell is, so it dims that too. */
.veil {
  position: relative;
  background: var(--veil);
  pointer-events: none;
}

/*
 * The top-right of a cell, beside the date number, for a special day's art. It
 * sits in the date's row (50px) and the 56px art runs a few px into the first
 * lane: the bars and times come later in the grid so they paint over it, and
 * nothing is pushed. Art from several days sits side by side.
 */
.cell-art {
  display: flex;
  grid-row: 1;
  align-items: flex-start;
  align-self: start;
  justify-self: end;
  gap: 6px;
  padding: 6px 18px 0 0;
  pointer-events: none;
}

.cell-art .special-person {
  margin-top: 12px;
}

.cell-art img {
  display: block;
  width: auto;
  max-width: 88px;
  height: 56px;
  object-fit: contain;
}

.portrait .cell-art {
  padding-right: 14px;
}

.portrait .cell-art img {
  max-width: 64px;
  height: 50px;
}

/* A decorated day with room to spare: the art fills the tile from the first free lane down (its rows are set on it). */
.art-fill {
  --tile-art-inset: 0 12px 12px;
}

.date {
  display: flex;
  grid-row: 1;
  align-items: center;
  padding-left: 8px;
}

.number {
  display: grid;
  flex: none;
  place-items: center;
  min-width: var(--classic-date-circle);
  height: var(--classic-date-circle);
  border-radius: 999px;
  font-family: var(--font-day-number, inherit);
  font-size: var(--classic-date-size);
  font-weight: 700;
}

/* Beside the number. */
.cell-bins {
  margin: 0 6px 0 4px;
}

/* The forecast at the right end of the date row: it may shrink and clip itself, never the day number. */
.cell-weather {
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin-left: auto;
  padding-right: 16px;
  overflow: hidden;
  color: var(--muted);
  font-size: var(--classic-text);
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}

.cell-weather svg {
  flex: none;
}

.dots {
  display: flex;
  flex: none;
  align-items: center;
}

.dot {
  flex: none;
  width: var(--classic-dot);
  height: var(--classic-dot);
  border-radius: 999px;
}

/* A shared event's dots overlap, ringed in whatever they sit on. */
.dot + .dot {
  margin-left: calc(var(--classic-dot-overlap) * -1);
}

.dots:has(.dot + .dot) .dot {
  box-shadow: 0 0 0 2px var(--ring);
}

.bar {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 0 14px;
  overflow: hidden;
  color: var(--bar-text);
  font-size: var(--classic-text);
  font-weight: 700;
  white-space: nowrap;
}

.bar .name,
.timed .name {
  overflow: hidden;
  text-overflow: ellipsis;
}

.timed {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 0 14px 0 16px;
  overflow: hidden;
  font-size: var(--classic-text);
  white-space: nowrap;
}

.timed .time {
  flex: none;
  color: var(--muted);
  font-weight: 700;
}

.timed .name {
  font-weight: 600;
}

/* "Colour whole events": a flat strip with the 8px radius, so it reads apart from the pill-ended bars, text on the fill. The row is as tall as it was. */
.timed.filled {
  box-sizing: border-box;
  margin: 0 var(--classic-today-inset);
  padding: 0 10px 0 12px;
  border-radius: var(--classic-strip-radius);
  color: var(--bar-text);
}

.timed.filled .time {
  color: inherit;
}

/*
 * "Wrap long titles" in the grid: an item that was given the free lanes below
 * its own is as tall as its title needs, from the top of its lane, up to the
 * lanes it has (--lines of them, which --lines of 26 px lines and 4 px above and
 * below fit). Its first line is where it always was: 4 px down, in a 26 px line
 * box, centres in a 34 px lane, and a one-line title is the 34 px it was.
 */
.bar.tall,
.timed.tall {
  align-self: start;
  align-items: flex-start;
  box-sizing: border-box;
  min-height: var(--classic-lane);
  max-height: 100%;
  padding-top: 4px;
  padding-bottom: 4px;
}

.tall .dots {
  height: 26px;
}

.tall .time,
.tall .name {
  line-height: 26px;
}

/* Broken only between words: a cell is narrow enough that breaking anywhere cut "Playgroup" into "Playgr" and "oup". A word too long for the cell is clipped, as it was before wrapping. */
.tall .name {
  display: -webkit-box;
  overflow-wrap: normal;
  white-space: normal;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--lines);
  line-clamp: var(--lines);
}

.more {
  display: flex;
  align-items: center;
  padding: 0 16px;
  color: var(--accent-ink);
  font-size: var(--classic-text);
  font-weight: 700;
}
</style>
