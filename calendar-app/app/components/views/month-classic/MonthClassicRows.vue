<script setup lang="ts">
import { badgesOf } from '~/utils/monthPanel'
import type { FittedPanelDay } from '~/utils/monthPanel'
import { eventFill, isFilled } from '~/utils/eventFill'
import { eventLabel } from '~/utils/eventLabel'
import { eventLocation } from '../../../../shared/location'

// A day's rows in the Classic month's lists (mocks 1a, 5a and 5d): a dot for
// each person, the time (or "All day"), the title, and a "+N more" row when the
// day was trimmed. The side column, the portrait band and the portrait strip
// all list a day this way, so it lives here once; `size` is the only thing that
// differs (`column`, `today` and `strip` set the sizes through custom properties,
// and the names are not `side` or `band`, which the view's scoped styles use, so
// they do not reach this root).
//
// Every row is marked as an item for `useWrapFit`, which only does anything
// where the parent has put the list in a `[data-wrap-box]`; a row with
// `data-wrap="on"` then lets its title wrap, and `data-location="on"` shows the
// event's location (`eventLocation`, nothing for none or a link) as a second,
// quieter line under the title. The line is hidden until the fit has found room
// for it, so it never costs a title a line or changes a "+N more". A list that is
// not fitted (the portrait band) is given no locations, so none is drawn at all.
//
// Events that are over (today's only) are dimmed to 0.45, as on the grid.
//
// An event with a colour from an event style is a flat strip in it.
defineProps<{
  day: FittedPanelDay
  size: 'column' | 'today' | 'strip'
  /** Draw each event's location under its title, where the parent's fit finds room. Off when left out. */
  locations?: boolean
}>()

function fillStyle({ people, event }: FittedPanelDay['rows'][number]['item']) {
  const { background, ring } = eventFill(people, event.style_colour)
  return { background, '--ring': ring }
}
</script>

<template>
  <div class="rows" :class="size">
    <div
      v-for="row in day.rows"
      :key="row.item.event.id"
      class="row"
      :class="{ past: row.past, filled: isFilled(row.item.event) }"
      :style="isFilled(row.item.event) ? fillStyle(row.item) : undefined"
      data-kind="panel"
      data-motion="event"
      data-testid="event"
      data-wrap-item
    >
      <span class="dots">
        <span
          v-for="badge in badgesOf(row.item)"
          :key="badge.id"
          class="dot"
          :style="{ background: badge.colour }"
        />
      </span>
      <span class="time">{{ row.item.time ?? 'All day' }}</span>
      <span class="name">{{ eventLabel(row.item.event) }}</span>
      <span
        v-if="locations && eventLocation(row.item.event.location)"
        class="location"
        data-location-line
        data-testid="event-location"
      >{{ eventLocation(row.item.event.location) }}</span>
    </div>
    <div v-if="day.more" class="row more-row" data-motion="event" data-testid="panel-more">
      <span class="dots" />
      <span class="time">+{{ day.more }} more</span>
    </div>
  </div>
</template>

<style scoped>
/* The line box of a row, which the time and title share so that a wrapped title keeps the dot and time level with its first line. */
.rows {
  --lh: 36.4px;
  --dot: 16px;
  --time-width: 110px;
  --column-gap: 16px;
  --time-size: 24px;
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr);
  row-gap: 12px;
}

.rows.today {
  --time-width: 104px;
  --column-gap: 14px;
  row-gap: 10px;
}

.rows.strip {
  --lh: 34px;
  --time-width: 84px;
  --column-gap: 12px;
  --time-size: 21px;
  row-gap: 10px;
}

/* A day's rows share their columns (a subgrid), so the times line up even when an event has several dots or "Until 11:30" is wider than "09:00". */
.row {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: center;
  column-gap: var(--column-gap);
  font-size: 28px;
  line-height: var(--lh);
  --ring: var(--bg);
}

.strip .row {
  min-height: 34px;
  font-size: 24px;
}

.row.past {
  opacity: 0.45;
}

.row .time {
  min-width: var(--time-width);
  color: var(--muted);
  font-size: var(--time-size);
  font-weight: 700;
  white-space: nowrap;
}

.row .name {
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* A colour from an event style. */
.row.filled {
  padding: 0 12px 0 8px;
  border-radius: var(--classic-strip-radius);
  color: var(--bar-text);
}

.row.filled .time,
.row.filled .location {
  color: inherit;
}

/* "+N more" sits in the time column, under the times. */
.more-row .time {
  color: var(--accent-ink);
}

/* The dot column is at least one dot wide, so an event with nobody on it still lines up. */
.dots {
  display: flex;
  flex: none;
  align-items: center;
  min-width: var(--dot);
}

.dot {
  flex: none;
  width: var(--dot);
  height: var(--dot);
  border-radius: 999px;
}

/* A shared event's dots overlap, ringed in the ground they are on. */
.dot + .dot {
  margin-left: calc(var(--classic-dot-overlap) * -1);
}

.dots:has(.dot + .dot) .dot {
  box-shadow: 0 0 0 2px var(--ring);
}

/*
 * "Wrap long titles", where there is room (the parent's box was measured and
 * this row may grow): the title takes as many lines as it needs, up to three,
 * and the dot and the time stay level with its first line.
 */
.row[data-wrap='on'] {
  align-items: start;
}

.row[data-wrap='on'] .dots {
  align-self: start;
  height: var(--lh);
}

.row[data-wrap='on'] .name {
  display: -webkit-box;
  overflow-wrap: anywhere;
  white-space: normal;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
}

/* The location: a second line in the title's column (the last one), hidden until the fit finds room for it. */
.row .location {
  display: none;
  grid-column: -2 / -1;
  overflow: hidden;
  color: var(--muted);
  font-size: 0.8em;
  font-weight: 600;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row[data-location='on'] .location {
  display: block;
}
</style>
