<script setup lang="ts">
import { Eye } from 'lucide-vue-next'
import { currentMonth, DEFAULT_DAY_PARTS, DEFAULT_WEATHER_ON_DATES, DEFAULT_WEEK_HOURS, displayStateSchema, firstDayOfWeek } from '../../shared/display'
import type { DisplaySettings, DisplayState, NextAlarm, SceneLook, WallTimer } from '../../shared/display'
import { layoutComponents, layoutHas, layoutSummary, paneOptions } from '../../shared/layouts'
import type { CustomLayout } from '../../shared/layouts'
import { premadeLayoutFor, shownLayout } from '../../shared/premade-layouts'
import type { WallLayout } from '../../shared/premade-layouts'
import type { Schedule } from '../../shared/schedules'
import type { ScheduleOverrideDays } from '~/utils/scheduleOverrideDays'
import type { StarChart } from '../../shared/stars'
import { NO_TILES } from '../../shared/tiles'
import type { WallTiles } from '../../shared/tiles'
import { ALL_SOFT } from '../../shared/styles'
import { specialDayArtUrl } from '../../shared/special-days'
import type { SpecialDaysResolution } from '../../shared/special-days'
import type { CalendarEvent, EventsResponse } from '../../shared/types/events'
import { currentWeather, withWindAbove } from '../../shared/weather'
import type { WeatherSnapshot } from '../../shared/weather'
import CustomLayoutView from '~/components/views/CustomLayoutView.vue'
import { animationFor } from '~/utils/animationScenes'
import { binReminder, binsByDate, reminderPill, withoutBins } from '~/utils/bins'
import { burnInOffset, pillCorner } from '~/utils/burnIn'
import { browserStorage, loadCache, loadLastDisplayId, saveCache, saveLastDisplayId } from '~/utils/displayCache'
import { addDays, dayGridRanges, displayEventRanges, todayIn } from '~/utils/eventRanges'
import { layoutPanes, photoPillAtTopRight, tilesAtTopRight } from '~/utils/layouts'
import { animationPlays, mediaPlays as mediaMayPlay, motionRuns } from '~/utils/motion'
import { isOverlayShowing } from '~/utils/overlay'
import { photoPills } from '~/utils/photoOverlay'
import { deviceOrientation, orientationQuery, rotationQuery, stageFit, stageTransform, turnedViewport } from '~/utils/stage'
import { highlightFontStyle } from '~/utils/layoutFonts'
import { activePreview, isEvening, sceneLookArt, takeoverArt, takeoverArtOver, takeoverInForce } from '~/utils/specialDays'
import { themeStyle, themeTokens } from '~/utils/themes'
import { NO_SPECIAL_DAYS, stageFor } from '~/utils/views'
import type { ViewProps } from '~/utils/views'

// The wall. A fixed stage scaled to fit the window, showing the layout the server
// chose, pre-made or the user's own (shared/premade-layouts.ts), always through
// `CustomLayoutView` (architecture §4.1). The page never picks a view or a month itself: it
// shows the state it is sent, and keeps the last it knew in localStorage so a
// reload with the server out of reach still shows something.
//
// There are two stages (architecture §4.2): 2560×1440 for landscape and
// 1440×2560 for portrait. The device's orientation comes from `?orientation=`,
// else the display's setting (`auto` follows the window's shape). The stage is
// portrait only when the device is and the view being shown has a portrait
// layout; any other view stays on the landscape stage, letterboxed in the
// window with black bars, exactly as on a landscape screen. The banner, badges,
// dimmer and burn-in layer all sit on whichever stage is in use.
//
// Special days (architecture §6) are the server's to work out: the page draws
// the resolution it is sent. What it does decide is what is in force right now:
// a takeover only on a calendar view and only on its own date (so it never
// outlives its midnight, even from the cache), and a preview in place of the
// real days while one runs.
//
// Against burn-in (PR 5.3, architecture §4.2), unless the display turns it off,
// everything but the dimmer sits in one `.shift` layer that the page nudges in
// a slow orbit, and the photo frame's pill is told which corner to be in.
useHead({ title: 'Display' })

const route = useRoute()
const storage = browserStorage()
const now = useNow()
const viewport = useViewport()

const requestedId = [route.query.id].flat()[0] || null
const displayId = ref<string | null>(null)
const settings = ref<DisplaySettings | null>(null)
/** The style of every view. Settings cached before styles existed lack it, and are all Soft. */
const viewStyles = computed(() => settings.value?.styles ?? ALL_SOFT)
const state = ref<DisplayState>(displayStateSchema.parse({}))
const events = ref<CalendarEvent[]>([])
const weather = ref<WeatherSnapshot | null>(null)
/** The next alarm the server last sent, or null for none (the night view's, if the display shows it). */
const alarm = ref<NextAlarm>(null)
/** The kitchen timers the server last sent for this display. Not cached: they are short-lived, and the server sends them on every connect. */
const timers = ref<WallTimer[]>([])
/** The special days the server last sent for the real today (never a preview's), or null for none. */
const specialDays = ref<SpecialDaysResolution | null>(null)
/** The library of custom layouts the server last sent (the cache's until then). */
const layouts = ref<CustomLayout[]>([])
/** The star chart the server last sent (the cache's until then), or null for none. */
const stars = ref<StarChart | null>(null)
/** This display's Home Assistant tiles and their readings, as the server last sent them (the cache's until then). */
const tiles = ref<WallTiles>(NO_TILES)
/** The schedule library the server last sent (the cache's until then), for running the schedule offline. */
const schedules = ref<Schedule[]>([])
/** The dates the server resolved for each special-day override, by schedule id (the cache's until then). */
const overrideDays = ref<ScheduleOverrideDays>({})
/** What the wall draws for each scene a schedule step shows, by scene id (the cache's until then); undefined when no server has ever sent any. */
const sceneLooks = ref<Record<string, SceneLook> | undefined>(undefined)
/** The server answered and has no such display. */
const unknown = ref(false)

/** Shows `id`, starting from what was cached for it. */
function select(id: string) {
  displayId.value = id
  const cached = loadCache(storage, id)
  settings.value = cached?.settings ?? null
  state.value = cached?.state ?? displayStateSchema.parse({})
  events.value = cached?.events ?? []
  weather.value = cached?.weather ?? null
  alarm.value = cached?.alarm ?? null
  timers.value = []
  specialDays.value = cached?.special_days ?? null
  layouts.value = cached?.layouts ?? []
  stars.value = cached?.stars ?? null
  tiles.value = cached?.tiles ?? NO_TILES
  schedules.value = cached?.schedules ?? []
  overrideDays.value = cached?.override_days ?? {}
  sceneLooks.value = cached?.scene_looks
}

async function loadSettings() {
  let displays: DisplaySettings[]
  try {
    displays = await $fetch<DisplaySettings[]>('/api/displays')
  } catch {
    return // Keep what the cache gave us.
  }
  const found = requestedId ? displays.find(display => display.id === requestedId) : displays[0]
  if (!found) {
    unknown.value = true
    return
  }
  unknown.value = false
  if (found.id !== displayId.value) select(found.id)
  settings.value = found
}

// The query is for one device and wins over the display's setting. Settings cached before PR 5.10 have no word on it, and the default is auto.
const orientation = computed(() => orientationQuery(route.query.orientation) ?? settings.value?.orientation ?? 'auto')
// `?rotate=` turns the stage for a panel on its side whose output is left unrotated (see `rotationQuery`): the page then lays out for the window turned.
const rotation = computed(() => rotationQuery(route.query.rotate))
const turnedWindow = computed(() => turnedViewport(viewport.value.width, viewport.value.height, rotation.value))
const device = computed(() => deviceOrientation(orientation.value, turnedWindow.value.width, turnedWindow.value.height))
const stage = computed(() => stageFor(state.value.view, device.value))
/** The layout on the wall, or null for none: one of the user's that was deleted, or not heard of yet. A pre-made one follows this display's settings. */
const currentLayout = computed<WallLayout | null>(() => state.value.view === 'custom'
  ? shownLayout(state.value, layouts.value)
  : premadeLayoutFor(state.value.view, settings.value ?? {}))
const fit = computed(() => stageFit(turnedWindow.value.width, turnedWindow.value.height, stage.value.orientation))

// Installable (PR 5.8): the manifest names this display, so "Install" or "Add to
// Home Screen" opens it, fullscreen where the platform allows. iOS ignores the
// manifest's `fullscreen` and reads the apple metas instead (standalone, with a
// status bar that overlays the page). The theme-color is left to the manifest.
useHead({
  meta: [
    // `viewport-fit=cover` lets the page draw under a notch; the wall is a fixed stage, so nothing needs the safe areas.
    { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
    { name: 'apple-mobile-web-app-capable', content: 'yes' },
    { name: 'mobile-web-app-capable', content: 'yes' },
    { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
    { name: 'apple-mobile-web-app-title', content: () => settings.value?.name || 'Display' },
  ],
  link: [
    { rel: 'apple-touch-icon', href: '/icons/display-apple-touch-icon.png' },
    { rel: 'manifest', href: () => displayId.value ? `/display.webmanifest?id=${encodeURIComponent(displayId.value)}` : undefined },
  ],
})

useWakeLock()

const timezone = computed(() => settings.value?.timezone ?? null)
const today = computed(() => timezone.value ? todayIn(now.value, timezone.value) : null)

// Bin days are drawn beside the day's number, not as events, wherever on the wall that is.
provide(BINS, {
  days: computed(() => timezone.value ? binsByDate(events.value, timezone.value) : new Map()),
  reminder: computed(() => timezone.value ? binReminder(events.value, now.value, timezone.value) : null),
})
/** The views' events: all but the bin days. */
const viewEvents = computed(() => withoutBins(events.value))

// Opened here, ahead of the page's own state, because the preview asks again when the socket sends special days. It loads events once it opens or is told to.
const socket = useDisplaySocket(() => unknown.value ? null : displayId.value, {
  onOpen: () => void loadEvents(),
  onEventsUpdated: () => void loadEvents(),
  // The remote's Hard reload: past the service worker's and the browser's caches, so a new version of the app shows.
  onReload: () => void hardReload(),
  // Removed on the settings page: the socket has stopped, and the page says the display is unknown.
  onRemoved: () => {
    unknown.value = true
  },
})

// A preview shows the special days of another date as if it were today. The
// state names the day or scene, and the server's answer says what that is.
const preview = computed(() => activePreview(state.value.preview, now.value))
const previewing = computed(() => preview.value !== null)
const previewDays = useSpecialDayPreview(preview, () => socket.specialDays.value).resolution

// A scene step (schedules P.10) puts a scene's takeover on the wall as a preview does, without the badge. A real preview wins over it, and so does a pause (the run is then not showing the step). The server sends the scene's look with the schedule, so it works offline; with no look (a server from before P.10, or a scene it did not send) the wall is shown as normal.
const sceneStep = computed(() => {
  const run = state.value.schedule
  if (previewing.value || !run || run.paused_by !== null || !run.scene) return null
  return sceneLooks.value?.[run.scene]?.special_days ?? null
})

/** While previewing, the special days of the preview alone: the real ones must not show through it. A scene step likewise shows its scene's. */
const activeSpecialDays = computed(() => previewing.value ? previewDays.value : (sceneStep.value ?? specialDays.value))
/** Whether the days shown are not today's: a preview's, or a scene step's, whose date is the scene's own. */
const showingAnotherDay = computed(() => previewing.value || sceneStep.value !== null)

// A preview shows the month its date is in, whatever month is pinned: the server's word for the date, not one worked out here.
const shownMonth = computed(() => {
  if (!timezone.value) return null
  const previewed = showingAnotherDay.value ? activeSpecialDays.value?.today.slice(0, 7) : null
  return previewed ?? state.value.month ?? currentMonth(now.value, timezone.value)
})

// The week view shows the previewed date's week while a preview runs, else the week the server pinned in `state.week`, else today's.
const weekOf = computed(() => (showingAnotherDay.value ? activeSpecialDays.value?.today : null) ?? state.value.week ?? today.value)

// The week's first day, which is what the events are fetched for. A pinned week can be far from the month grid, so it may need a request of its own.
const shownWeek = computed(() => settings.value && weekOf.value ? firstDayOfWeek(weekOf.value, settings.value.week_start) : null)

// The day the day grids and the agenda count from: the one the server pinned in `state.days`, else today.
const daysFrom = computed(() => state.value.days ?? today.value)

/** The takeover in force, which sets the palette, the art and the greeting. */
const takeover = computed(() => takeoverInForce({
  resolution: activeSpecialDays.value,
  view: state.value.view,
  today: today.value,
  previewing: showingAnotherDay.value,
  layout: currentLayout.value ? layoutSummary(currentLayout.value) : null,
}))

/** The takeover's art cut for this stage's shape. */
const stageArt = computed(() => takeoverArt(takeover.value, stage.value.orientation))
/** Whether the art goes over the view (the display's `takeover_art`, for this stage's shape) rather than behind it. */
const artOver = computed(() => takeoverArtOver(settings.value?.takeover_art, stage.value.orientation))
/** The art's layers that may go over the view, bottom first: the full art, then the day's extra layer over it. The backdrop is drawn apart, always behind. */
const artLayers = computed(() => [
  { file: stageArt.value.full, testid: 'takeover-full' },
  { file: stageArt.value.extra, testid: 'takeover-extra' },
].filter((layer): layer is { file: string, testid: string } => layer.file !== null))

// Burn-in shifting is on unless the display says otherwise. Settings cached before PR 5.3 have no word on it, and the default is on. Until there are settings at all nothing moves, so a display that has it off never starts out nudged and slides back.
const burnIn = computed(() => settings.value !== null && settings.value.burn_in !== false)
// The first offset is put in place at once; only the steps after it are slow. (The wait is for the browser to have drawn it: turning the transition on in the same frame would slide it in.)
const shiftSlow = ref(false)
let slowTimer: ReturnType<typeof setTimeout> | undefined
watch(() => settings.value !== null, (known) => {
  if (known && !shiftSlow.value) slowTimer = setTimeout(() => { shiftSlow.value = true }, 1000)
}, { immediate: true })
onScopeDispose(() => clearTimeout(slowTimer))
const shift = computed(() => burnIn.value ? burnInOffset(now.value) : { x: 0, y: 0 })
/** The banner is at the bottom centre and the pill must keep out of its way. */
const overlayShowing = computed(() => isOverlayShowing(state.value.overlay, now.value))
const photoCorner = computed(() => burnIn.value ? pillCorner(now.value, { overlay: overlayShowing.value }) : 'top-left')
// Ambient motion runs only when the display asks for it (settings cached before it existed count as off) and the wall is lit: the screen on and not dimmed for the night. The night view is a different view, so the photo frame is not even mounted there, but the rule stays in one place for any motion added later.
const motion = computed(() => motionRuns({ motion: settings.value?.motion, screen: state.value.screen, view: state.value.view, brightness: state.value.brightness }))
// A video or an animation plays while the screen is on and not dimmed to nothing; unlike drift it does not depend on the `motion` setting, which is about ambient movement.
const mediaPlays = computed(() => mediaMayPlay({ screen: state.value.screen, brightness: state.value.brightness }))
/** How big a pill this evening's bin reminder needs, or null when the layout has a place for it (or the banner is where it would be). */
const binPill = computed(() => overlayShowing.value ? null : reminderPill(currentLayout.value, stage.value, daysFrom.value === today.value))
/** The corners the photo frame's pills are in: wherever the layout puts them, or the walking corner. */
const photoPillCorners = computed(() => photoPills(paneOptions(currentLayout.value, 'photo'), photoCorner.value, overlayShowing.value).map(pill => pill.corner))
/** The offline badge is top right, which a photo pane's pill or the cards of a Tiles pane may have, and then it takes the other side. */
const offlineSide = computed(() => {
  if (!currentLayout.value) return 'right'
  const arrangement = stage.value.orientation === 'portrait' ? currentLayout.value.portrait : currentLayout.value.landscape
  const panes = layoutPanes(arrangement, stage.value)
  return photoPillAtTopRight(panes, stage.value.width, photoPillCorners.value) || tilesAtTopRight(panes, stage.value) ? 'left' : 'right'
})
/** Whether the layout is nothing but the night clock, so the wall is to be dark and quiet. */
const nightOnly = computed(() => currentLayout.value !== null && layoutComponents(currentLayout.value).every(component => component === 'night'))
/** The full-screen animation over the wall, or null for none: the takeover's, or else the one this display plays for the weather now. */
const animation = computed(() => {
  if (!animationPlays({ screen: state.value.screen, brightness: state.value.brightness, night: nightOnly.value, previewing: previewing.value })) return null
  return animationFor({
    takeover: takeover.value,
    condition: currentWeather(weather.value, now.value)?.condition ?? null,
    weatherAnimations: settings.value?.weather_animations,
  })
})
/** The sliver the layer uncovers at an edge when it moves: black for a layout that is all black or a photo, and the stage's own ground otherwise. */
const shiftStyle = computed(() => ({
  transform: shift.value.x || shift.value.y ? `translate(${shift.value.x}px, ${shift.value.y}px)` : 'none',
  transition: shiftSlow.value ? undefined : 'none',
  '--shift-fill': currentLayout.value && layoutComponents(currentLayout.value).every(component => component === 'photo' || component === 'night') ? '#000' : 'transparent',
}))

/** What each view is given, or null until the settings (and so the time zone and week start) have arrived. */
const viewProps = computed<ViewProps | null>(() => {
  const display = settings.value
  const month = shownMonth.value
  const weekDate = weekOf.value
  if (!display || !month || !weekDate) return null
  return {
    view: state.value.view,
    stage: stage.value,
    layout: currentLayout.value,
    stars: stars.value,
    tiles: tiles.value,
    events: viewEvents.value,
    now: now.value,
    timezone: display.timezone,
    month,
    weekStart: display.week_start,
    // Settings cached before week_hours existed lack it.
    weekHours: display.week_hours ?? DEFAULT_WEEK_HOURS,
    // Settings cached before day_parts existed lack it.
    dayParts: display.day_parts ?? DEFAULT_DAY_PARTS,
    // Settings cached before weather_on_dates existed lack it.
    weatherOnDates: display.weather_on_dates ?? DEFAULT_WEATHER_ON_DATES,
    // Settings cached before show_locations existed lack it, and count as on.
    showLocations: display.show_locations ?? true,
    styles: viewStyles.value,
    weekOf: weekDate,
    daysFrom: daysFrom.value ?? undefined,
    // Settings cached before wind_above and wind_unit existed lack them: no wind, and Home Assistant's unit.
    weather: withWindAbove(weather.value ?? null, display.wind_above ?? null, display.wind_unit ?? null),
    specialDays: activeSpecialDays.value ? { tiles: activeSpecialDays.value.tiles, takeover: takeover.value } : NO_SPECIAL_DAYS,
    displayId: displayId.value,
    photoNext: socket.photoNext.value,
    socketOpens: socket.opens.value,
    photoCorner: photoCorner.value,
    overlayShowing: overlayShowing.value,
    motion: motion.value,
    mediaPlays: mediaPlays.value,
    nightText: display.night_text,
    alarm: alarm.value,
    burnIn: burnIn.value,
  }
})

// A slow answer to an old request must not replace a newer one.
let loadCount = 0

// The day grids of the layout in use need their own days, which can run well past the month grid, and so do the agenda's two when a day is pinned (today and tomorrow are always fetched). Only the views that show them ask.
const daysNeeds = computed(() => {
  if (!settings.value || !daysFrom.value) return []
  const layout = currentLayout.value
  const agenda = layout !== null && layoutHas(layoutSummary(layout), 'agenda')
  return [
    ...dayGridRanges(layout, daysFrom.value, settings.value.week_start),
    ...(agenda && state.value.days !== null ? [{ from: daysFrom.value, to: addDays(daysFrom.value, 2) }] : []),
  ]
})

/** Fetches what the shown month, the shown week and the next days need, and keeps the last good events if that fails. */
async function loadEvents() {
  if (!shownMonth.value || !today.value) return
  const id = ++loadCount
  try {
    const responses = await Promise.all(
      displayEventRanges(shownMonth.value, today.value, shownWeek.value ?? undefined, daysNeeds.value).map(range => $fetch<EventsResponse>('/api/events', { query: range })),
    )
    if (id !== loadCount) return
    // The ranges can overlap, so the same event may come twice.
    const byId = new Map(responses.flatMap(response => response.events).map(event => [event.id, event]))
    events.value = [...byId.values()].sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id)
  } catch {
    // Offline or the server is busy: the next trigger tries again.
  }
}

watch(socket.state, (next) => {
  if (next) state.value = next
})

// The server sends the weather (or null, for none) after the state on every connect, and again when it changes.
watch(socket.weather, (next) => {
  if (next !== undefined) weather.value = next
})

// The settings arriving, the month or week changing and midnight passing each change what to ask for.
watch([shownMonth, shownWeek, today, () => JSON.stringify(daysNeeds.value)], () => void loadEvents(), { immediate: true })

// Likewise the next alarm (null for none).
watch(socket.alarm, (next) => {
  if (next !== undefined) alarm.value = next
})

// The kitchen timers, likewise (an empty list is the server saying there are none).
watch(socket.timers, (next) => {
  if (next !== undefined) timers.value = next
})

// The library of layouts, likewise.
watch(socket.layouts, (next) => {
  if (next !== undefined) layouts.value = next
})

// The schedule library, likewise.
watch(socket.schedules, (next) => {
  if (next !== undefined) schedules.value = next
})

watch(socket.overrideDays, (next) => {
  if (next !== undefined) overrideDays.value = next
})

watch(socket.sceneLooks, (next) => {
  if (next !== undefined) sceneLooks.value = next
})

// The art of every scene a step shows is asked for, so the service worker keeps it for offline.
useSceneArtCache(() => sceneLookArt(sceneLooks.value))

// While the socket is closed the wall runs its schedule itself, from the cache; the server's state replaces it when the socket opens (schedules P.6).
useScheduleRunner(state, {
  active: () => !unknown.value && socket.status.value !== 'open',
  schedules: () => schedules.value,
  timeZone: () => timezone.value,
  layoutIds: () => layouts.value.map(layout => layout.id),
  sceneIds: () => sceneLooks.value ? Object.keys(sceneLooks.value) : undefined,
  overrideDays: () => overrideDaysOf(overrideDays.value, state.value.schedule?.id),
})

// The star chart, likewise: undefined is not heard yet, and the cache's chart stays on show.
watch(socket.stars, (next) => {
  if (next !== undefined) stars.value = next
})

// The tiles, likewise: the cache's last known readings stay on show until the server's arrive.
watch(socket.tiles, (next) => {
  if (next !== undefined) tiles.value = next
})

// Like the weather, sent after the state on every connect and again when it changes.
watch(socket.specialDays, (next) => {
  if (next !== undefined) specialDays.value = next
})

// The server sends this display's settings on every connect and again when the settings page changes them, so the theme, week start, week hours, burn-in and night text follow at once. The cache saves them with the rest (below).
watch(socket.settings, (next) => {
  if (next !== undefined) settings.value = next
})

// Tomorrow's art is loaded in the evening so the switch at midnight is instant. Not during a preview, which has no tomorrow.
const evening = computed(() => timezone.value !== null && isEvening(now.value, timezone.value))
useArtPreload(() => previewing.value ? [] : specialDays.value?.tomorrow_art ?? [], evening)

watch([settings, state, events, weather, specialDays, alarm, layouts, schedules, overrideDays, sceneLooks, stars, tiles], () => {
  if (!displayId.value || !settings.value) return
  saveCache(storage, displayId.value, { settings: settings.value, state: state.value, events: events.value, weather: weather.value, special_days: specialDays.value, alarm: alarm.value, layouts: layouts.value, schedules: schedules.value, override_days: overrideDays.value, scene_looks: sceneLooks.value, stars: stars.value, tiles: tiles.value, saved_at: new Date().toISOString() })
  saveLastDisplayId(storage, displayId.value)
})

onMounted(() => {
  // Keeps the app shell for an installed display to open without the server. Never in dev, where a worker would serve stale modules.
  if (!import.meta.dev && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/display-sw.js', { scope: '/display' }).catch(() => {})
  }
  const id = requestedId ?? loadLastDisplayId(storage)
  if (id) select(id)
  void loadSettings()
})

// The palette replaces the display's theme for the day: the same tokens, so no view knows.
const tokens = computed(() => themeTokens(settings.value?.theme ?? 'light', takeover.value?.palette))
const stageStyle = computed(() => ({
  ...themeStyle(tokens.value),
  ...highlightFontStyle(settings.value?.highlight_font),
  width: `${stage.value.width}px`,
  height: `${stage.value.height}px`,
  transform: stageTransform(fit.value, rotation.value, viewport.value.width, viewport.value.height),
}))

// 100 is full brightness and 0 is as dark as the overlay can make it; "off" is black.
// This doubles as the Pi agent's `black` screen back end, so it is not tied to the back end the agent uses: with `cec` or `output` it still covers a panel that ignores the command, or a Pi whose agent is down.
const dimming = computed(() => state.value.screen === 'off' ? 1 : (100 - state.value.brightness) / 100)
</script>

<template>
  <div class="letterbox">
    <div
      class="stage"
      data-testid="stage"
      :data-orientation="stage.orientation"
      :data-theme="settings?.theme ?? 'light'"
      :data-palette="takeover?.palette"
      :data-preview="previewing || undefined"
      :data-scene-step="sceneStep !== null || undefined"
      :style="stageStyle"
    >
      <!-- Everything the burn-in shift moves. The dimmer is outside it, so it covers the whole stage whatever the offset. -->
      <div class="shift" data-testid="shift" :style="shiftStyle">
        <!-- Behind the view by default, which is solid where it has text, so the art shows in the margins and the gaps. The backdrop (a sky, say) is behind it always, under the rest of the art. -->
        <!-- Each stage draws the art cut for its shape (2560×1440 or 1440×2560), never the other: cropped to the wrong one it wouldn't hold up. A portrait wall whose day has none shows no art. -->
        <img
          v-if="stageArt.backdrop"
          class="takeover-art"
          :src="specialDayArtUrl(stageArt.backdrop)"
          alt=""
          draggable="false"
          data-testid="takeover-backdrop"
          data-place="behind"
        >
        <template v-if="!artOver">
          <img
            v-for="layer in artLayers"
            :key="layer.testid"
            class="takeover-art"
            :src="specialDayArtUrl(layer.file)"
            alt=""
            draggable="false"
            :data-testid="layer.testid"
            data-place="behind"
          >
        </template>

        <p v-if="unknown" class="message">
          Unknown display
        </p>
        <p v-else-if="!viewProps" class="message">
          Connecting&hellip;
        </p>
        <Transition v-else name="view-fade" mode="out-in">
          <CustomLayoutView
            :key="state.view"
            :class="{ 'under-art': animation !== null || (artOver && artLayers.length > 0) }"
            v-bind="viewProps"
          />
        </Transition>

        <!-- Or over the view, when the display's `takeover_art` says so (always, or on the portrait stage only): the whole picture shows and the view shows through its clear parts. Still under the badges, the banner and the camera, which come after it. -->
        <template v-if="artOver">
          <img
            v-for="layer in artLayers"
            :key="layer.testid"
            class="takeover-art"
            :src="specialDayArtUrl(layer.file)"
            alt=""
            draggable="false"
            :data-testid="layer.testid"
            data-place="over"
          >
        </template>

        <!-- Over the view and the art, and under the badges, the banner, the timers and the camera, so nothing urgent is covered. -->
        <Transition name="view-fade">
          <AnimationLayer v-if="animation && !unknown" :key="animation" :animation="animation" :width="stage.width" :height="stage.height" />
        </Transition>

        <div v-if="previewing" class="preview-badge" data-testid="preview-badge">
          <AppIcon :icon="Eye" :size="32" />
          Preview
        </div>

        <BinReminder v-if="viewProps && binPill && !unknown" :pill="binPill" />

        <!-- Outside the view's transition, so a view change doesn't fade it out and back. Under the dimmer, so screen off blacks it out too. -->
        <OverlayBanner v-if="!unknown" :overlay="state.overlay" :now="now" />

        <!-- Over the view, and under the camera, which covers it. Dimmer on the night view. -->
        <TimerStack v-if="!unknown" :timers="timers" :orientation="stage.orientation" :quiet="nightOnly" />

        <!-- Over the view and the banner, such as the front door when the doorbell rings. Under the dimmer like the rest. -->
        <CameraFeed v-if="!unknown" :camera="state.camera" :now="now" />

        <OfflineBadge :status="socket.status.value" :side="offlineSide" />
      </div>

      <div class="dimmer" data-testid="dimmer" :style="{ opacity: dimming }" />
    </div>

    <FullscreenHint />
  </div>
</template>

<style scoped>
.letterbox {
  position: fixed;
  inset: 0;
  overflow: hidden;
  background: #000;
  cursor: none;
}

/* Laid out at the stage's own size (2560×1440, or 1440×2560 for portrait), then scaled to fit the window and put in the middle of it, on whole pixels (`stageFit`). */
.stage {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: top left;
  overflow: hidden;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-body);
}

.message {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  font-family: var(--font-display);
  font-size: 96px;
  text-align: center;
}

/* Fills the stage and moves as one (see the burn-in note above). The step is a few pixels every few minutes, so it takes several seconds to get there and nobody sees it go. The shadow paints the strip the move uncovers at an edge; it is outside the stage, and clipped, while the layer is still. */
.shift {
  position: absolute;
  inset: 0;
  box-shadow: 0 0 0 16px var(--shift-fill, transparent);
  transition: transform 8s ease-in-out;
}

/* Both fill the stage and are cropped to it, the art being the same shape as the stage it is drawn on. They never take a click. */
.takeover-art {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}

/* Top centre, in the strip above the views' content (48 px of padding at least), so it covers nothing. */
.preview-badge {
  position: absolute;
  top: 4px;
  left: 50%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 2px 26px 2px 20px;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--on-accent);
  box-shadow: var(--shadow-soft);
  font-size: 30px;
  font-weight: 700;
  line-height: 1.3;
  transform: translateX(-50%);
  pointer-events: none;
}

/* Dims what is shown, not the backlight (architecture §4.2). */
.dimmer {
  position: absolute;
  inset: 0;
  background: #000;
  pointer-events: none;
  transition: opacity 1s ease;
}
</style>

<style>
/* With the takeover art or an animation over it, the view keeps the z-indexes inside it (such as the week's now line) to itself, so none of it paints over the art. */
.under-art {
  isolation: isolate;
}

/* What `useCalendarMotion` slides holds the copies of its old dates. A view's own position wins, as this has no weight. */
:where([data-motion-dates]) {
  position: relative;
}

.view-fade-enter-active,
.view-fade-leave-active {
  transition: opacity 0.4s ease;
}

.view-fade-enter-from,
.view-fade-leave-to {
  opacity: 0;
}
</style>
