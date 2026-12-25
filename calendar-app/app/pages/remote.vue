<script setup lang="ts">
import { DEFAULT_SHARE_MINUTES, showsPhotos } from '../../shared/display'
import type { DisplaySettings, DisplayState, PhotoSource } from '../../shared/display'
import { todayIn } from '../../shared/dates'
import { layoutDayGrids, layoutShowsPhotos, layoutSummary, viewShowsDays, viewShowsMonth, viewShowsPhotos, viewShowsWeek } from '../../shared/layouts'
import type { CustomLayout } from '../../shared/layouts'
import { choiceIdOf, layoutChoices, showLayoutCommand } from '../../shared/premade-layouts'
import type { Schedule } from '../../shared/schedules'
import type { PreferencesStatus } from '../../shared/settings'
import { starChartSchema } from '../../shared/stars'
import type { StarChart } from '../../shared/stars'
import RemoteStars from '~/components/stars/RemoteStars.vue'
import { UNREACHABLE } from '~/composables/useRemoteCommands'
import { reconnectDelay } from '~/utils/backoff'
import { cameraRows, isCameraShowing } from '~/utils/camera'
import { isOverlayShowing, overlayEndLabel } from '~/utils/overlay'
import { deleteKeptShare, pruneKeptShares, readKeptShare, SHARE_QUERY_MESSAGES } from '~/utils/keptShares'
import { requestFailure, effectivePhotoSource } from '~/utils/remote'
import { THEMES, themeStyle } from '~/utils/themes'

// The phone remote (architecture §7.5). Like the wall it never decides
// anything: it shows the state the server sends over its socket and turns
// every tap into a command. A command answers with the new state, which is
// shown at once; the socket confirms it, and keeps the page right when
// something else (a button, Home Assistant, another phone) changes the wall.
// It follows the phone's light or dark setting, not the display's theme.
// The sections are the components in components/remote; this page holds the
// state they show and sends what they ask for.

const route = useRoute()
const now = useNow(60_000)
const scheme = useColourScheme()

const requestedId = [route.query.id].flat()[0] || null
const settings = ref<DisplaySettings | null>(null)
/** Every display the server has, for the switcher in the header. */
const displayList = ref<{ id: string, name: string }[]>([])
const state = ref<DisplayState | null>(null)
/** The server answered and has no such display. */
const unknown = ref(false)

let retryTimer: ReturnType<typeof setTimeout> | undefined
let attempt = 0

async function loadSettings() {
  let displays: DisplaySettings[]
  try {
    displays = await $fetch<DisplaySettings[]>('/api/displays')
  } catch {
    // The server is out of reach (a phone waking up on a poor connection): try again.
    retryTimer = setTimeout(loadSettings, reconnectDelay(attempt++))
    return
  }
  displayList.value = displays.map(({ id, name }) => ({ id, name }))
  const found = requestedId ? displays.find(display => display.id === requestedId) : displays[0]
  if (found) settings.value = found
  else unknown.value = true
}

const displayId = computed(() => settings.value?.id ?? null)

const socket = useDisplaySocket(displayId, {
  role: 'remote',
  // Removed on the settings page: the socket has stopped, and the page says the display is unknown.
  onRemoved: () => {
    unknown.value = true
  },
})
watch(socket.state, (next) => {
  if (next) state.value = next
})
const connection = useConnectionState(socket.status)

const commands = useRemoteCommands(displayId, (next) => {
  state.value = next
})
const send = commands.send

onMounted(() => {
  // Catches a photo shared to the installed remote (PR W.2). Never in dev, where a worker would serve stale modules.
  if (!import.meta.dev && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/remote-sw.js', { scope: '/remote' }).catch(() => {})
  }
  void openShareFromAddress()
  void loadSettings()
  void commands.load()
  void loadLayouts()
  void loadSchedules()
  void loadStars()
})
onScopeDispose(() => {
  clearTimeout(retryTimer)
})

// A photo shared to the installed remote (PR W.2): the worker kept the files and redirected here
// with `?share=<key>`, or with a word for why there is nothing to show. Either way the address is
// cleaned up so a reload doesn't open it again, and a key's files are deleted once the sheet closes.
const shareNotice = ref<string | null>(null)
/** The photos the share sheet is open with, and the key of the kept copy to delete after (null for photos picked with the button). */
const sharing = ref<{ files: File[], key: string | null } | null>(null)
/** Sharing is on. Read defensively: settings cached before the field existed lack it. */
const sharingOn = computed(() => settings.value?.share?.enabled === true)
const shareHold = computed(() => settings.value?.share?.hold_minutes ?? DEFAULT_SHARE_MINUTES)
/** One notice at a time: a command that failed, else what happened to a share. */
const notice = computed(() => commands.error.value ?? shareNotice.value)

function dismissNotice() {
  commands.dismissError()
  shareNotice.value = null
}

async function openShareFromAddress() {
  void pruneKeptShares()
  const share = [route.query.share].flat()[0]
  if (!share) return
  const url = new URL(window.location.href)
  url.searchParams.delete('share')
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  if (Object.hasOwn(SHARE_QUERY_MESSAGES, share)) {
    shareNotice.value = SHARE_QUERY_MESSAGES[share as keyof typeof SHARE_QUERY_MESSAGES]
    return
  }
  const files = await readKeptShare(share)
  if (files && files.length > 0) sharing.value = { files, key: share }
  else shareNotice.value = SHARE_QUERY_MESSAGES.expired
}

function closeShare() {
  const key = sharing.value?.key
  sharing.value = null
  if (key) void deleteKeptShare(key)
}

const ready = computed(() => settings.value !== null && state.value !== null)
const name = computed(() => settings.value?.name ?? '')
const screenOn = computed(() => state.value?.screen !== 'off')
const view = computed(() => state.value?.view)

// The custom layouts (PR 5.17): the socket sends the library on connect and
// whenever it changes; until it has, or if it never does, ask for it.
const fetchedLayouts = ref<CustomLayout[]>([])
const layouts = computed(() => socket.layouts.value ?? fetchedLayouts.value)
const shownCustom = computed(() => state.value?.view === 'custom' ? layouts.value.find(layout => layout.id === state.value?.layout) : undefined)
const currentLayout = computed(() => shownCustom.value ? layoutSummary(shownCustom.value) : null)
/** Whether all that counts from the day on the wall is full months, which a step of a day would not change. */
const fullMonths = computed(() => {
  if (!shownCustom.value || currentLayout.value!.components.includes('agenda')) return false
  const grids = layoutDayGrids(shownCustom.value)
  return grids.length > 0 && grids.every(grid => grid.start === 'month')
})
const monthViewOn = computed(() => view.value !== undefined && viewShowsMonth(view.value, currentLayout.value))
const weekViewOn = computed(() => view.value !== undefined && viewShowsWeek(view.value, currentLayout.value))
const daysViewOn = computed(() => view.value !== undefined && viewShowsDays(view.value, currentLayout.value))

async function loadLayouts() {
  try {
    fetchedLayouts.value = await $fetch<CustomLayout[]>('/api/layouts')
  } catch {
    // Offline for now: the socket will send them, and the tiles come with them.
  }
}

// The schedule library (schedules P.5): the socket sends it whenever it
// changes; until it has, ask for it. The section shows once there is a
// schedule to choose, or when the display runs one.
const fetchedSchedules = ref<Schedule[] | null>(null)
const schedules = computed(() => socket.schedules.value ?? fetchedSchedules.value)
/** The scenes the library's scene steps show, by name, from the scene looks the socket sends with the library (PR P.10). */
const sceneNames = computed(() => Object.entries(socket.sceneLooks.value ?? {}).map(([id, look]) => ({ id, name: look.name })))
const showSchedule = computed(() => state.value?.schedule != null || (schedules.value?.length ?? 0) > 0)

// The display's own schedule, its preference: what "back to" means while a
// run-until is on. Not known (undefined) until it is read, or if it can't be.
const ownSchedule = ref<string | null | undefined>(undefined)

watch(displayId, (id) => {
  ownSchedule.value = undefined
  if (id) void loadOwnSchedule(id)
}, { immediate: true })

async function loadOwnSchedule(id: string) {
  try {
    const status = await $fetch<PreferencesStatus>('/api/settings/preferences')
    const mine = status.displays.find(display => display.id === id)
    if (mine && displayId.value === id) ownSchedule.value = mine.values.schedule
  } catch {
    // Offline, or not allowed: the section then says "its own schedule" and offers no way back.
  }
}

async function loadSchedules() {
  try {
    fetchedSchedules.value = await $fetch<Schedule[]>('/api/schedules')
  } catch {
    // Offline for now: the socket sends the library when it next changes, and a reload asks again.
  }
}

// The star chart (PR 5.20): the socket sends it on connect and whenever it
// changes, and a tap on - or + answers with the new chart, which is shown at
// once. Until the socket has spoken, or if it never does, ask for it. The
// section is there only when somebody has a chart switched on.
const stars = ref<StarChart | null>(null)
watch(socket.stars, (next) => {
  if (next) stars.value = next
})
const starsToday = computed(() => settings.value ? todayIn(now.value, settings.value.timezone) : '')
const showStars = computed(() => stars.value !== null && stars.value.people.length > 0 && starsToday.value !== '')

async function loadStars() {
  try {
    const fetched = await $fetch<StarChart>('/api/stars')
    // The socket may have answered first, and its chart is the newer.
    if (!stars.value) stars.value = fetched
  } catch {
    // Offline for now: the socket will send it.
  }
}

/** One tap on a person's - or +, behind the same PIN as the commands. */
async function adjustStars(personId: string, delta: 1 | -1) {
  try {
    const sent = await commands.guard(headers => $fetch<unknown>(`/api/stars/${encodeURIComponent(personId)}`, { method: 'POST', body: { delta }, headers }), () => adjustStars(personId, delta))
    if (!sent) return
    commands.error.value = null
    const parsed = starChartSchema.safeParse(sent.value)
    if (parsed.success) stars.value = parsed.data
  } catch (caught) {
    commands.error.value = requestFailure(caught).status === null ? UNREACHABLE : 'The wall didn\'t accept that'
  }
}

// The page's own theme, on <html> so the background reaches the edges of the
// screen, including where it overscrolls (tokens.css makes the wall's page black).
const theme = computed(() => THEMES[scheme.value])
useHead({
  title: () => name.value ? `${name.value} remote` : 'Remote',
  htmlAttrs: {
    'data-remote': () => scheme.value,
    'style': () => ({ ...themeStyle(theme.value), 'color-scheme': scheme.value }),
  },
  meta: [
    // `viewport-fit=cover` lets the page draw under the notch, and the safe-area insets keep its content clear.
    { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
    // The browser's bar, which can't read CSS variables: the light theme's `bg` and the dark theme's.
    { name: 'theme-color', content: '#f5ead8', media: '(prefers-color-scheme: light)' },
    { name: 'theme-color', content: '#2e2b25', media: '(prefers-color-scheme: dark)' },
    { name: 'apple-mobile-web-app-capable', content: 'yes' },
    { name: 'mobile-web-app-capable', content: 'yes' },
    { name: 'apple-mobile-web-app-title', content: () => name.value || 'Remote' },
    { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
  ],
  link: [
    { rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.png' },
    // For "Add to Home Screen": the manifest opens the display this page is for.
    { rel: 'manifest', href: () => displayId.value ? `/remote.webmanifest?id=${encodeURIComponent(displayId.value)}` : undefined },
  ],
})

// Another display is another page load: its state, socket, title, manifest and PIN all follow.
function switchDisplay(id: string) {
  void navigateTo(`/remote?id=${encodeURIComponent(id)}`, { external: true })
}

// A tile for each layout, the pre-made ones and then the user's own. One with
// photos is left out when there is no photo source, unless it is the one on the
// wall (Home Assistant put it there).
const shownId = computed(() => state.value ? choiceIdOf(state.value) : null)
const withPhotos = computed(() => new Set(layouts.value.filter(layout => layoutShowsPhotos(layoutSummary(layout))).map(layout => layout.id)))
const layoutTiles = computed(() => layoutChoices(layouts.value)
  .map(choice => ({ choice, active: choice.id === shownId.value }))
  .filter(({ choice, active }) => active || photosConfigured.value || !(choice.layout === null ? showsPhotos(choice.view) : withPhotos.value.has(choice.layout))))

function showLayout(id: string) {
  void send(showLayoutCommand(id))
}

// The edit sheet: the layouts manager, on a sheet that fills the screen.
const editingLayouts = ref(false)
/** What the manager marks as "shown on": this display, and the layout it is on. */
const layoutDisplays = computed(() => settings.value ? [{ id: settings.value.id, name: settings.value.name, layout: shownId.value }] : [])

// The photo frame (architecture §7.5). The server says which sources it has set
// up; with none (no `photos` block) the wall has nothing to show, so the
// "Photos from" section is left out, and the layouts with photos (above).
const photoSources = computed(() => settings.value?.photo_sources ?? [])
const photosConfigured = computed(() => photoSources.value.length > 0)
/** The source the wall really uses: the server falls back when the chosen one isn't set up. */
const photoSource = computed(() => effectivePhotoSource(state.value?.photo_source ?? 'immich', photoSources.value))
// "Next photo" works wherever a photo pane is showing: the photo frame and the week and photo view.
const photosShown = computed(() => view.value !== undefined && viewShowsPhotos(view.value, currentLayout.value))

// The photo history reads the server's list when this number changes: on a
// "Next photo" (above), and whenever the wall's state says it is showing
// something else, which is when a photo goes on or comes off it.
const historyRefresh = ref(0)
watch(
  // One string, so a state that says the same again doesn't count as a change.
  () => [state.value?.view, state.value?.layout, state.value?.photo_source, state.value?.screen].join('|'),
  () => {
    historyRefresh.value++
  },
)

function setPhotoSource(source: PhotoSource) {
  void send({ type: 'set_photo_source', photo_source: source })
}

function toggleScreen() {
  void send({ type: 'set_screen', screen: screenOn.value ? 'off' : 'on' })
}

function showWall() {
  void send({ type: 'show_wall' })
}

// The month and week the wall is showing, and the lists to pick another from.
const pickers = useRemotePickers(settings, state, now, send)

// The message on the wall, if there is one. `now` ticks each minute, so one that
// has run out goes from here too if the socket is slow to say so.
const overlay = computed(() => state.value && isOverlayShowing(state.value.overlay, now.value) ? state.value.overlay : null)
const overlayUntil = computed(() => overlay.value && settings.value ? overlayEndLabel(overlay.value, now.value, settings.value.timezone) : '')

// The cameras in the config, each with a button to show it on the wall, and the
// one on the wall, if there is one (the doorbell rang, say), with a button to take
// it down once the door is answered.
const camera = computed(() => state.value && isCameraShowing(state.value.camera, now.value) ? state.value.camera : null)
const cameras = computed(() => cameraRows(settings.value?.cameras ?? [], camera.value))

function showCamera(id: string) {
  void send({ type: 'set_camera', camera: id })
}

function hideCamera() {
  void send({ type: 'set_camera', camera: null })
}
</script>

<template>
  <div class="remote" data-testid="remote">
    <p v-if="unknown" class="message">
      Unknown display
    </p>
    <p v-else-if="!ready" class="message">
      Connecting&hellip;
    </p>

    <main v-else class="page">
      <RemoteHeader :name="name" :connection="connection" :displays="displayList" :current-id="displayId" @switch="switchDisplay" />

      <RemoteScreenCard :screen-on="screenOn" :monitor-input="state?.monitor_input ?? null" :monitor-app="state?.monitor_app ?? null" @toggle="toggleScreen" @show-wall="showWall" />

      <div class="controls" :class="{ dimmed: !screenOn }" data-testid="controls">
        <RemoteLayoutTiles
          :tiles="layoutTiles"
          @show="showLayout"
          @edit="editingLayouts = true"
        />

        <RemoteSchedule
          v-if="showSchedule"
          :run="state?.schedule ?? null"
          :schedules="schedules"
          :layouts="layouts"
          :override-days="overrideDaysOf(socket.overrideDays.value, state?.schedule?.id)"
          :scenes="sceneNames"
          :schedule-until="state?.schedule_until ?? null"
          :own-schedule="ownSchedule"
          :time-zone="settings!.timezone"
          :send="send"
          @own-schedule="ownSchedule = $event"
        />

        <section v-if="showStars && stars" aria-labelledby="stars-title" data-testid="stars">
          <h2 id="stars-title" class="label">
            Stars
          </h2>
          <RemoteStars :chart="stars" :today="starsToday" :week-start="settings!.week_start" @adjust="adjustStars" />
        </section>

        <RemotePicker
          v-if="monthViewOn"
          kind="month"
          :options="pickers.month.options.value"
          :value="pickers.month.shown.value"
          :at-start="pickers.month.atStart.value"
          :at-end="pickers.month.atEnd.value"
          :pinned="pickers.month.pinned.value"
          @step="pickers.month.step"
          @pick="pickers.month.pick"
        />

        <RemotePicker
          v-if="weekViewOn"
          kind="week"
          :options="pickers.week.options.value"
          :value="pickers.week.shown.value"
          :at-start="pickers.week.atStart.value"
          :at-end="pickers.week.atEnd.value"
          :pinned="pickers.week.pinned.value"
          @step="pickers.week.step"
          @pick="pickers.week.pick"
        />

        <RemoteDaysPicker
          v-if="daysViewOn && pickers.days.shown.value"
          :value="pickers.days.shown.value"
          :today="pickers.days.today.value!"
          :min="pickers.days.min.value"
          :max="pickers.days.max.value"
          :pinned="pickers.days.pinned.value"
          :months="fullMonths"
          @step="pickers.days.step"
          @pick="pickers.days.pick"
        />

        <RemotePhotoSources
          v-if="photosConfigured || sharingOn"
          :photo-source="photoSource"
          :photo-sources="photoSources"
          :photos-shown="photosShown"
          :send="send"
          :sharing="sharingOn"
          @set-source="setPhotoSource"
          @skipped="historyRefresh++"
          @share="sharing = { files: $event, key: null }"
        />

        <RemotePhotoHistory
          v-if="photosConfigured && displayId"
          :display-id="displayId"
          :timezone="settings!.timezone"
          :photos-shown="photosShown"
          :refresh-key="historyRefresh"
        />

        <RemoteCameras v-if="cameras.length" :cameras="cameras" @show="showCamera" @hide="hideCamera" />

        <RemoteMessage :overlay="overlay" :until="overlayUntil" :send="send" />

        <RemotePresence
          v-if="displayId"
          :display-id="displayId"
          :auto-presence="state?.auto_presence ?? false"
          :send="send"
        />

        <RemoteMore :level="state?.brightness ?? 100" :send="send" />

        <RemoteVersions v-if="displayId" :display-id="displayId" />
      </div>
    </main>

    <RemoteLayoutsSheet
      v-if="editingLayouts"
      :displays="layoutDisplays"
      :photos-configured="photosConfigured"
      :live="socket.layouts.value"
      @changed="fetchedLayouts = $event"
      @close="editingLayouts = false"
    />

    <RemoteShareSheet
      v-if="sharing && settings"
      :files="sharing.files"
      :display-id="settings.id"
      :display-name="settings.name"
      :hold-minutes="shareHold"
      :guard="commands.guard"
      @shown="historyRefresh++"
      @close="closeShare"
    />

    <RemoteToast v-if="notice" :message="notice" @dismiss="dismissNotice" />

    <RemotePinSheet
      v-if="commands.pinNeeded.value"
      :message="commands.pinMessage.value"
      :checking="commands.checkingPin.value"
      @submit="commands.submitPin"
      @cancel="commands.cancelPin"
    />
  </div>
</template>

<style scoped src="../assets/remote-base.css"></style>

<style scoped>
/* Phone-sized: the wall's radius tokens are made for 2560 px, so this page has its own. */
.remote {
  --card-radius: 28px;
  box-sizing: border-box;
  min-height: 100dvh;
  padding:
    max(20px, env(safe-area-inset-top))
    max(20px, env(safe-area-inset-right))
    max(32px, env(safe-area-inset-bottom))
    max(20px, env(safe-area-inset-left));
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-body);
  font-size: 16px;
  -webkit-tap-highlight-color: transparent;
}

.page {
  display: flex;
  flex-direction: column;
  gap: 24px;
  max-width: 480px;
  margin: 0 auto;
}

.message {
  margin: 0;
  padding-top: 40vh;
  color: var(--muted);
  font-family: var(--font-display);
  font-size: 32px;
  text-align: center;
}

.controls {
  display: flex;
  flex-direction: column;
  gap: 24px;
  transition: opacity 0.25s ease;
}

/* With the screen off the controls still work, they just look asleep. */
.controls.dimmed {
  opacity: 0.5;
}
</style>

<style>
/* The page's theme is set on <html> (see useHead above), so the background
   reaches the screen's edges and its overscroll. tokens.css makes the wall black. */
html[data-remote],
html[data-remote] body {
  background: var(--bg);
}
</style>
