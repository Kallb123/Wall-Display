<script setup lang="ts">
import { Leaf } from 'lucide-vue-next'
import type { CalendarEvent } from '../../../../shared/types/events'
import { eventLocation } from '../../../../shared/location'
import { agendaDotsIn, agendaRows, agendaTimeColumn, AGENDA_MAX_DOTS } from '~/utils/agendaClassic'
import type { AgendaDateWeather, AgendaRow } from '~/utils/agendaClassic'
import type { AgendaDay } from '~/utils/agenda'
import { eventFill, isFilled } from '~/utils/eventFill'
import { eventLabel } from '~/utils/eventLabel'

// One list of the Classic agenda (mocks 5s to 5x): the day's name, its date and
// forecast, a 2px rule, then rows of dot, time and title. Today's list sits on
// one rounded tint. A "Now" pill and an accent line are among today's timed rows,
// and a row that is over is dimmed. The rows are the Soft agenda's, from the same
// engine; only the drawing differs (architecture §4.6a).
//
// `fill` turns a timed row into a flat strip in the person's fill (`eventFill`),
// with `initials: false` leaving the dots out of the whole list so the times
// still line up. The list's rows are a `data-wrap-box` of fixed size, and each
// event a `data-wrap-item`, for `useWrapFit` in the view to give a title more
// lines and an event its location where there is room.
const props = defineProps<{
  day: AgendaDay
  /** The first of the two lists, today's unless another day is pinned: the one on the tint. */
  first: boolean
  /** Stacked on the portrait stage: the list's padding and name are a step smaller. */
  portrait: boolean
  /** The icon and high beside the date, or null for none. */
  weather: AgendaDateWeather | null
  fill: boolean
  /** Whether a filled row keeps its dots. Plain rows always have them. */
  initials: boolean
  /** Whether a row shows its location under its title where there is room. */
  locations: boolean
}>()

const rows = computed(() => agendaRows(props.day))
const isEmpty = computed(() => props.day.allDay.length + props.day.timed.length === 0 && props.day.more === 0)

/** A filled row has no dots when the pane asks for none; the whole list drops them, so the times stay in line. */
const dots = computed(() => !props.fill || props.initials)
const dotCount = computed(() => agendaDotsIn(rows.value))

/** The list's own sizes: the room for its dots and its time column. */
const listStyle = computed(() => ({
  '--dot-count': dotCount.value,
  '--time-column': `${agendaTimeColumn(rows.value)}px`,
}))

/** Whether a timed row is a strip: the pane fills events, or an event style gives this one a colour. */
const fillsRow = (event: CalendarEvent): boolean => isFilled(event, props.fill)
/** With any strip in the list, every row has the strips' inset, so the dots line up. */
const padded = computed(() => rows.value.some(row => row.kind !== 'now' && fillsRow(row.item.event)) || props.fill)

/** A row's strip. An all-day row has one only for a style's colour. The ring is what overlapping dots are cut out of: a solid colour. */
const isStrip = (row: { kind: 'all-day' | 'timed', item: { event: CalendarEvent } }): boolean => row.kind === 'timed' ? fillsRow(row.item.event) : isFilled(row.item.event)

function rowStyle(row: { kind: 'all-day' | 'timed', item: { event: CalendarEvent } }) {
  if (!isStrip(row)) return undefined
  const { background, ring } = eventFill(row.item.event.people, row.item.event.style_colour)
  return { background, '--ring': ring }
}

const locationOf = (event: CalendarEvent): string | null => props.locations ? eventLocation(event.location) : null

const dotsOf = (row: Exclude<AgendaRow, { kind: 'now' }>) => row.item.event.people.slice(0, AGENDA_MAX_DOTS)
</script>

<template>
  <article
    class="day"
    :class="[first ? 'today' : 'tomorrow', { portrait }]"
    :data-testid="first ? 'day-today' : 'day-tomorrow'"
    :data-date="day.date"
  >
    <div class="tint" />

    <div class="inner" :style="listStyle">
      <header class="head">
        <div class="top">
          <h2 class="name">
            {{ day.label }}
          </h2>
          <BinMarks :date="day.date" :size="56" />
          <BinReminder v-if="first && day.isToday" class="bin-reminder" />
        </div>
        <p class="date">
          <span>{{ day.longDate }}</span>
          <span v-if="weather" class="weather" data-testid="agenda-weather">
            <AppIcon v-if="weather.icon" :icon="weather.icon" :size="34" />
            <span v-if="weather.high">{{ weather.high }}</span>
            <WindMark v-if="weather.wind" :wind="weather.wind" />
          </span>
        </p>
      </header>

      <div class="rule" />

      <div v-if="isEmpty" class="empty" data-motion="event" data-testid="empty-day">
        <AppIcon :icon="Leaf" :size="96" />
        <p class="calm">
          Nothing planned
        </p>
      </div>

      <ul v-else class="rows" :class="{ plain: !dots }" data-wrap-box>
        <template v-for="row in rows" :key="row.kind === 'now' ? 'now' : row.item.event.id">
          <li v-if="row.kind === 'now'" class="now" data-motion="event" data-testid="now-marker">
            <span class="now-label">Now</span>
          </li>

          <li
            v-else
            class="event"
            :class="[row.kind, { past: row.item.past, ongoing: row.item.ongoing, filled: isStrip(row), padded }]"
            :style="rowStyle(row)"
            data-wrap-item
            data-motion="event"
            data-testid="event"
          >
            <span v-if="dots" class="dots" :class="{ nobody: !row.item.event.people.length }">
              <span
                v-for="person in dotsOf(row)"
                :key="person.id"
                class="dot"
                :style="{ background: person.colour }"
              />
              <span v-if="!row.item.event.people.length" class="dot" />
            </span>
            <span class="time" :data-testid="row.item.time === null ? 'all-day-label' : 'event-time'">{{ row.item.time ?? 'All day' }}</span>
            <span class="text">
              <span class="title" data-testid="event-title">{{ eventLabel(row.item.event) }}</span>
              <span v-if="locationOf(row.item.event)" class="location" data-location-line data-testid="event-location">{{ locationOf(row.item.event) }}</span>
            </span>
          </li>
        </template>

        <li v-if="day.more" class="more" :class="{ padded }" data-motion="event" data-testid="more">
          +{{ day.more }} more
        </li>
      </ul>
    </div>
  </article>
</template>

<style scoped>
.day {
  position: relative;
  box-sizing: border-box;
  min-width: 0;
  min-height: 0;
  /* The ring dots are cut out of: the list's own ground. */
  --ring: var(--bg);
}

/* The 2px rule between the lists, on the second one's near edge: drawn here and not as a border, which would make the lists unequal. */
.tomorrow::before {
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--classic-rule-major);
  background: var(--line);
  content: '';
}

.tomorrow.portrait::before {
  inset: 0 0 auto;
  width: auto;
  height: var(--classic-rule-major);
}

/* Today's tint, inset from the rules, behind the whole list. */
.today {
  --ring: var(--today-cell);
}

.tint {
  position: absolute;
  inset: var(--classic-today-inset);
  border-radius: var(--classic-today-radius);
}

.today .tint {
  background: var(--today-cell);
}

.inner {
  /* The room for the most dots a row has, each overlapping the one before. */
  --dots-column: calc(var(--classic-dot-agenda) + (var(--dot-count) - 1) * (var(--classic-dot-agenda) - var(--classic-dot-overlap)));
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 28px 36px;
  overflow: hidden;
}

.portrait .inner {
  padding: 24px 32px;
}

.head {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 10px;
}

.top {
  display: flex;
  align-items: center;
  gap: 24px;
}

.bin-reminder {
  margin-left: auto;
  font-size: 32px;
}

.name {
  margin: 0;
  font-family: var(--font-display);
  font-size: 84px;
  font-weight: 400;
  letter-spacing: -0.02em;
  line-height: 1;
}

.portrait .name {
  font-size: 76px;
}

.date {
  display: flex;
  align-items: center;
  gap: 14px;
  margin: 0;
  color: var(--muted);
  font-size: 40px;
  font-weight: 600;
}

.weather {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: 10px;
  font-weight: 700;
}

.weather svg {
  flex: none;
}

.rule {
  flex: none;
  height: var(--classic-rule-major);
  margin: 22px 0 18px;
  background: var(--line);
}

.rows {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow: hidden;
  list-style: none;
}

/* Dot, time, title. The dot column holds the most dots any row of the list has, overlapping, so the times line up. */
.event {
  display: grid;
  flex: none;
  grid-template-columns: var(--dots-column) var(--time-column) minmax(0, 1fr);
  align-items: center;
  gap: 22px;
  box-sizing: border-box;
  height: 76px;
  font-size: 44px;
}

.plain .event {
  grid-template-columns: var(--time-column) minmax(0, 1fr);
}

/* With filled events the plain rows (the all-day ones) keep the strips' inset, so the dots line up down the list. */
.event.padded {
  padding: 0 16px;
  border-radius: var(--classic-strip-radius);
}

.event.filled {
  color: var(--bar-text);
}

.event.past {
  opacity: 0.45;
}

.dots {
  display: flex;
}

.dot {
  flex: none;
  width: var(--classic-dot-agenda);
  height: var(--classic-dot-agenda);
  border-radius: 50%;
  box-shadow: 0 0 0 3px var(--ring);
}

.dot + .dot {
  margin-left: calc(-1 * var(--classic-dot-overlap));
}

/* An event nobody is on: a dot, so the rows still line up, in the dimmest text colour. */
.nobody .dot {
  background: var(--faint);
}

.time {
  color: var(--muted);
  font-size: 38px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.filled .time {
  color: var(--bar-text);
}

.text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* One line, cut with an ellipsis, so a long title never pushes the time out. */
.title {
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ongoing .title {
  font-weight: 700;
}

/* The location: one line, quieter than the title, and hidden unless useWrapFit found room for it (data-location). */
.location {
  display: none;
  overflow: hidden;
  color: var(--muted);
  font-size: 28px;
  font-weight: 600;
  line-height: 36px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-location='on'] .location {
  display: block;
}

.filled .location {
  color: inherit;
  opacity: 0.7;
}

/*
 * A title that may wrap (useWrapFit sets data-wrap) or a location under it
 * (data-location). The row grows from its fixed 76px and keeps the first line
 * where it was: every part has the 64px line box of the single-line row (the row
 * less 6px above and below), aligned to the top, so a one-line title looks as
 * before.
 */
[data-wrap='on'].event,
[data-location='on'].event {
  align-items: start;
  height: auto;
  min-height: 76px;
  padding-block: 6px;
}

[data-location='on'] .title {
  line-height: 64px;
}

[data-wrap='on'] .title {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  /* Tighter than the 64px line box, so wrapped lines read as one title; the margins keep a single line where it was. */
  margin-block: 6px;
  line-height: 52px;
  overflow-wrap: anywhere;
  white-space: normal;
}

[data-wrap='on'] .time,
[data-location='on'] .time {
  line-height: 64px;
}

[data-wrap='on'] .dots,
[data-location='on'] .dots {
  margin-top: 22px;
}

.now {
  display: flex;
  flex: none;
  align-items: center;
  gap: 16px;
  height: 44px;
}

.now-label {
  padding: 2px 22px 4px;
  border-radius: var(--radius-pill);
  background: var(--today-num-bg);
  color: var(--today-num-fg);
  font-size: 28px;
  font-weight: 700;
  line-height: 1.2;
}

.now::after {
  flex: 1;
  height: 2px;
  border-radius: var(--radius-pill);
  background: var(--accent);
  content: '';
}

/* Under the times, as quiet as they are. */
.more {
  flex: none;
  box-sizing: border-box;
  height: 76px;
  padding-left: calc(var(--dots-column) + 22px);
  color: var(--muted);
  font-size: 38px;
  font-weight: 700;
  line-height: 76px;
}

.plain .more {
  padding-left: 0;
}

.more.padded {
  padding-left: calc(var(--dots-column) + 22px + 16px);
}

.plain .more.padded {
  padding-left: 16px;
}

.empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 24px;
  padding-bottom: 48px;
  color: var(--muted);
}

.calm {
  margin: 0;
  font-family: var(--font-display);
  font-size: 56px;
}
</style>
