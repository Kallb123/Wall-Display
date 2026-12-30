import type { CameraKind, Command, PhotoSource, ScreenState } from '../../shared/display'
import type { CalendarStatus, PhotoTranscodingStatus, ConnectionsStatus, DisplayMonitorStatus, DisplayStatus, FallbackEvent, ImmichMode, MqttLinkState, PhotoProviderSettings, SetupButtonAction, SetupTriggerWhen, SetupWeekday } from '../../shared/settings'
import { PHOTO_SOURCE_NAMES } from '../../shared/photos'
import { premadeLayout } from '../../shared/premade-layouts'
import type { MediaCounts } from '../../shared/photos'
import type { SharedPhotosStatus } from '../../shared/sharing'
import { addDays, todayIn } from '../../shared/dates'
import { monthLabel } from './remote'

// The words the settings pages use for what the server reports (architecture
// §7.6): detection, sync times, the connection chips and a display's live
// state. The server sends plain data, and every label is decided here so it
// can be tested. Pure: no Nuxt or Vue imports, and the time zone and the
// current time are passed in.

/** What a settings page says when a request gets no answer (a poll that fails, or a write). */
export const SERVER_UNREACHABLE = 'Couldn\'t reach the server'

/** How the two kinds of calendar source are named on the page. */
const SOURCE_LABELS: Record<CalendarStatus['source_type'], string> = {
  ics: 'ICS feed',
  homeassistant: 'Home Assistant',
}

export function sourceLabel(type: CalendarStatus['source_type']): string {
  return SOURCE_LABELS[type]
}

/** Which parts of an event are searched for a name: "title and description", "title" or "description". Empty if neither. */
function searchedIn(detectIn: CalendarStatus['detect_in']): string {
  const title = detectIn.includes('title')
  const description = detectIn.includes('description')
  if (title && description) return 'title and description'
  return title ? 'title' : description ? 'description' : ''
}

/**
 * What name detection does on a calendar. `true` matches a name at the start of
 * the title or of a description line, `'anywhere'` matches it anywhere in the
 * text (architecture §3.3). Off means every event goes to the default person,
 * and so does detection with nowhere to look.
 */
export function detectionLabel(detectPeople: CalendarStatus['detect_people'], detectIn: CalendarStatus['detect_in']): string {
  const where = searchedIn(detectIn)
  if (detectPeople === false || where === '') return 'Off'
  if (detectPeople === 'anywhere') return `Anywhere in ${where}`
  const label = where.charAt(0).toUpperCase() + where.slice(1)
  return where.includes(' and ') ? label : `${label} only`
}

/** Whether name detection can find anyone on this calendar, so a fallback list means something. */
export function detectionIsOff(calendar: Pick<CalendarStatus, 'detect_people' | 'detect_in'>): boolean {
  return detectionLabel(calendar.detect_people, calendar.detect_in) === 'Off'
}

/** `Every 15 minutes`, `Every hour`, `Every 90 seconds`. */
export function pollLabel(seconds: number): string {
  const unit = (count: number, name: string) => count === 1 ? `Every ${name}` : `Every ${count} ${name}s`
  if (seconds >= 3600 && seconds % 3600 === 0) return unit(seconds / 3600, 'hour')
  if (seconds >= 60 && seconds % 60 === 0) return unit(seconds / 60, 'minute')
  return unit(seconds, 'second')
}

const relative = new Intl.RelativeTimeFormat('en-GB', { numeric: 'always' })

/** How long before `now` an instant was: `Just now`, `2 minutes ago`, `3 hours ago`, `5 days ago`. */
export function relativeTime(iso: string, now: Date): string {
  const seconds = Math.floor((now.getTime() - new Date(iso).getTime()) / 1000)
  // A clock a little ahead of the server's is not "in 3 seconds".
  if (seconds < 60) return 'Just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return relative.format(-minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return relative.format(-hours, 'hour')
  return relative.format(-Math.floor(hours / 24), 'day')
}

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>()

/** `Wed 28 Oct 2026, 09:39`, in `timeZone`. Built from its parts, so it reads the same whichever ICU version draws it. */
export function fullDateTime(iso: string, timeZone: string): string {
  let formatter = dateTimeFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone, calendar: 'gregory', numberingSystem: 'latn',
      weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
    dateTimeFormatters.set(timeZone, formatter)
  }
  const fields: Record<string, string> = {}
  for (const part of formatter.formatToParts(new Date(iso))) fields[part.type] = part.value
  return `${fields.weekday} ${fields.day} ${fields.month} ${fields.year}, ${fields.hour}:${fields.minute}`
}

/** The last sync as the calendar card says it: how long ago, "Never", or why it doesn't sync. */
export function lastSyncLabel(calendar: Pick<CalendarStatus, 'syncing' | 'last_success_at'>, now: Date): string {
  if (!calendar.syncing) return 'Not synced: this source type has no sync yet'
  return calendar.last_success_at ? relativeTime(calendar.last_success_at, now) : 'Never'
}

const dayFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })

/**
 * The day a fallback event is on: `Today`, `Tomorrow`, `Yesterday` or `Sat 31 Oct`.
 * An all-day event has its date; a timed one's date is where its start falls
 * in `timeZone`, which is the wall's, not the browser's.
 */
export function fallbackDateLabel(event: Pick<FallbackEvent, 'start' | 'all_day' | 'start_date'>, now: Date, timeZone: string): string {
  const date = event.all_day && event.start_date ? event.start_date : todayIn(new Date(event.start), timeZone)
  const today = todayIn(now, timeZone)
  if (date === today) return 'Today'
  if (date === addDays(today, 1)) return 'Tomorrow'
  if (date === addDays(today, -1)) return 'Yesterday'
  const fields: Record<string, string> = {}
  for (const part of dayFormatter.formatToParts(new Date(`${date}T00:00:00Z`))) fields[part.type] = part.value
  return `${fields.weekday} ${fields.day} ${fields.month}`
}

/** `· 4 times` for an event that fell through more than once (a recurring one), else nothing. */
export function occurrencesLabel(occurrences: number): string {
  return occurrences > 1 ? `· ${occurrences} times` : ''
}

/** How a status chip is drawn: a healthy link, a partly working one, a broken one, or one that is not in use. */
export type ChipTone = 'ok' | 'warn' | 'bad' | 'off'

export interface ChipStatus {
  label: string
  tone: ChipTone
  /** Why, when there is something to say (a connection error). */
  detail: string | null
}

/** The MQTT chip in the header: all the displays connected, some, none, or no MQTT in the config. */
export function mqttChip(mqtt: ConnectionsStatus['mqtt']): ChipStatus {
  if (!mqtt.configured) return { label: 'Off', tone: 'off', detail: null }
  if (mqtt.connected === 0) return { label: 'Disconnected', tone: 'bad', detail: null }
  if (mqtt.connected < mqtt.total) return { label: `${mqtt.connected} of ${mqtt.total} connected`, tone: 'warn', detail: null }
  return { label: 'Connected', tone: 'ok', detail: null }
}

/** The Home Assistant chip: it answered, it didn't (and why), or it isn't set up. */
export function homeAssistantChip(homeassistant: ConnectionsStatus['homeassistant']): ChipStatus {
  if (!homeassistant.configured || homeassistant.state === 'off') return { label: 'Not set up', tone: 'off', detail: null }
  if (homeassistant.state === 'error') return { label: 'Unreachable', tone: 'bad', detail: homeassistant.error }
  return { label: 'Connected', tone: 'ok', detail: null }
}

const LINK_LABELS: Record<MqttLinkState, string> = {
  off: 'Off',
  connecting: 'Connecting',
  connected: 'Connected',
  disconnected: 'Disconnected',
}

const LINK_TONES: Record<MqttLinkState, ChipTone> = {
  off: 'off',
  connecting: 'warn',
  connected: 'ok',
  disconnected: 'bad',
}

/** A display's own MQTT link, as a chip. */
export function mqttLinkChip(state: MqttLinkState, error: string | null): ChipStatus {
  return { label: LINK_LABELS[state], tone: LINK_TONES[state], detail: error }
}

export function photoSourceLabel(source: PhotoSource): string {
  return PHOTO_SOURCE_NAMES[source]
}

/** `On`, or `Off (standby)`: an off panel is asleep, not unplugged. */
export function screenLabel(screen: ScreenState): string {
  return screen === 'on' ? 'On' : 'Off (standby)'
}

/** The month a display shows: `This month` while it follows the calendar, or the one pinned, like `November 2026`. */
export function shownMonthLabel(month: string | null): string {
  return month === null ? 'This month' : monthLabel(month)
}

/** Whether the wall's own page has a socket open: `Connected`, `Not connected`, or the count if (oddly) there are several. */
export function wallPageChip(sockets: number): ChipStatus {
  if (sockets === 0) return { label: 'Not connected', tone: 'bad', detail: null }
  return { label: sockets === 1 ? 'Connected' : `${sockets} connected`, tone: 'ok', detail: null }
}

/** How many phones have the remote open. None is normal, so it is not a warning. */
export function remotesChip(sockets: number): ChipStatus {
  return { label: sockets === 0 ? 'None connected' : `${sockets} connected`, tone: sockets === 0 ? 'off' : 'ok', detail: null }
}

/** `Hallway`, `Hallway and Kitchen`, `Hallway, Kitchen and Attic`. */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/**
 * Why "Republish discovery" can't be used, or null when it can. Nothing is
 * known until the connections have loaded, and then the server has the last
 * word (it answers 409 if it can't), so only what the config already says is
 * ruled out here.
 */
export function discoveryBlockedReason(connections: ConnectionsStatus | null): string | null {
  if (!connections) return null
  if (!connections.mqtt.configured) return 'MQTT is off: add an mqtt block to the config to use it.'
  if (!connections.mqtt.discovery) return 'Discovery is off: set discovery to true under mqtt in the config.'
  return null
}

/** `0 B`, `640 KB`, `1.2 GB`: a size in bytes in the largest unit it fills. Binary units, written as the usual short names. */
export function bytesLabel(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = Math.max(0, bytes)
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  // Whole numbers below ten would be too coarse ("1 GB" for 1.4 GB), and a decimal on a big number is noise.
  const text = unit === 0 || value >= 100 ? Math.round(value).toString() : value.toFixed(1).replace(/\.0$/, '')
  return `${text} ${units[unit]}`
}

/** How full the cache is, as a whole percentage kept within 0 to 100 so a bar never overflows. A cap of 0 is full. */
export function cachePercent(bytes: number, max: number): number {
  if (max <= 0) return 100
  return Math.min(100, Math.max(0, Math.round(bytes / max * 100)))
}

/** `3 photos`, `1 photo`, `1,240 photos`. */
export function photoCount(count: number): string {
  return `${count.toLocaleString('en-GB')} ${count === 1 ? 'photo' : 'photos'}`
}

/**
 * What a pool holds, by kind: `1,240 photos, 3 animations, 12 videos`. A kind
 * with none is left out, and a pool with nothing says `0 photos`.
 */
export function mediaCountsLabel(kinds: MediaCounts): string {
  const parts = [
    { count: kinds.photo, one: 'photo', many: 'photos' },
    { count: kinds.animation, one: 'animation', many: 'animations' },
    { count: kinds.video, one: 'video', many: 'videos' },
  ]
    .filter(part => part.count > 0)
    .map(part => `${part.count.toLocaleString('en-GB')} ${part.count === 1 ? part.one : part.many}`)
  return parts.length > 0 ? parts.join(', ') : photoCount(0)
}

/** The clip queue in a line: "Nothing waiting", or "Making a clip of IMG_1.mov (Immich) · 3 waiting". */
export function transcodingLabel(status: PhotoTranscodingStatus): string {
  const waiting = status.waiting > 0 ? `${status.waiting.toLocaleString('en-GB')} waiting` : null
  const current = status.current ? `Making a clip of ${status.current.name} (${status.current.feed_name})` : null
  return [current, waiting].filter(Boolean).join(' · ') || 'Nothing waiting'
}

const IMMICH_MODE_LABELS: Record<ImmichMode, string> = {
  albums: 'Albums',
  random: 'Random from the library',
  memories: 'Memories (on this day)',
}

/**
 * What a provider card says under its name: the source, when the name is not
 * already it (a feed called "Mountains" is of Unsplash), then Immich's mode and
 * host, the folder, or what Unsplash is asked for.
 */
export function providerDetail(provider: Pick<PhotoProviderSettings, 'source' | 'name' | 'mode' | 'where'>): string {
  const source = provider.name === PHOTO_SOURCE_NAMES[provider.source] ? null : PHOTO_SOURCE_NAMES[provider.source]
  const mode = provider.mode ? IMMICH_MODE_LABELS[provider.mode] : null
  return [source, mode, provider.where].filter(Boolean).join(' · ')
}

/** A provider's listing as a chip: it has listed, it has not yet, or it is failing (and why). */
export function providerChip(provider: Pick<PhotoProviderSettings, 'last_success_at' | 'last_error'>): ChipStatus {
  if (provider.last_error) return { label: provider.last_success_at ? 'Out of reach' : 'Not working', tone: 'bad', detail: null }
  if (provider.last_success_at) return { label: 'Working', tone: 'ok', detail: null }
  return { label: 'Not listed yet', tone: 'warn', detail: null }
}

/** The address of a display's page, for another device to open (`/display?id=…`). */
export function displayLink(origin: string, id: string): string {
  return `${origin}/display?id=${encodeURIComponent(id)}`
}

/**
 * Whether a browser would offer to install the display as an app from this
 * page: it needs a secure context, which is HTTPS or `localhost` (and so its
 * loopback addresses), not plain HTTP to a name or an address on the network.
 */
export function canOfferInstall(location: Pick<Location, 'protocol' | 'hostname'>): boolean {
  if (location.protocol === 'https:') return true
  return ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
}

// Setup in words: what the config's schedules, button, cameras, triggers and
// timers say, in words.

/** `1 second`, `90 seconds`, `5 minutes`, `2 hours`: a length of time in the largest whole unit. */
export function lengthLabel(seconds: number): string {
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? '' : 's'}`
  if (seconds >= 3600 && seconds % 3600 === 0) return unit(seconds / 3600, 'hour')
  if (seconds >= 60 && seconds % 60 === 0) return unit(seconds / 60, 'minute')
  return unit(seconds, 'second')
}

const BUTTON_ACTION_LABELS: Record<SetupButtonAction, string> = {
  next_view: 'Next layout',
  toggle_photo: 'Photo frame on or off',
  next_photo: 'Next photo',
  toggle_screen: 'Screen on or off',
  next_month: 'Next month',
  prev_month: 'Previous month',
  this_month: 'This month',
  next_week: 'Next week',
  prev_week: 'Previous week',
  this_week: 'This week',
  refresh: 'Reload the wall',
  show_wall: 'Show the wall',
  ha: 'Left to Home Assistant',
  none: 'Nothing',
}

export function buttonActionLabel(action: SetupButtonAction): string {
  return BUTTON_ACTION_LABELS[action]
}

const DAY_NAMES: Record<SetupWeekday, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' }
const WEEK: SetupWeekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

/** `Every day`, `Weekdays`, `Weekends`, `Mon to Thu`, or `Mon, Wed and Fri`. */
export function daysLabel(days: readonly SetupWeekday[]): string {
  const sorted = WEEK.filter(day => days.includes(day))
  const key = sorted.join(',')
  if (key === WEEK.join(',')) return 'Every day'
  if (key === 'mon,tue,wed,thu,fri') return 'Weekdays'
  if (key === 'sat,sun') return 'Weekends'
  const first = WEEK.indexOf(sorted[0]!)
  const unbroken = sorted.length > 2 && sorted.every((day, index) => WEEK.indexOf(day) === first + index)
  if (unbroken) return `${DAY_NAMES[sorted[0]!]} to ${DAY_NAMES[sorted.at(-1)!]}`
  return listNames(sorted.map(day => DAY_NAMES[day]))
}

const CAMERA_KIND_LABELS: Record<CameraKind, string> = {
  page: 'Web page',
  image: 'Picture or MJPEG stream',
  video: 'Video stream',
}

export function cameraKindLabel(kind: CameraKind): string {
  return CAMERA_KIND_LABELS[kind]
}

/** `on`, `on or open`: states as a trigger lists them. */
const statesLabel = (states: readonly string[]) => states.map(state => `“${state}”`).join(' or ')

/** What a trigger waits for, in a line: `binary_sensor.doorbell turns “on”`, or `Event doorbell_pressed`. */
export function triggerWhenLabel(when: SetupTriggerWhen): string {
  if (when.kind === 'event') {
    const data = when.event_data && Object.keys(when.event_data).length ? ` with ${JSON.stringify(when.event_data)}` : ''
    return `Event ${when.event_type}${data}`
  }
  const entities = when.entity_ids.join(' or ')
  const from = when.from ? ` from ${statesLabel(when.from)}` : ''
  if (when.to) return `${entities} changes${from} to ${statesLabel(when.to)}`
  return from ? `${entities} changes${from}` : `${entities} changes state`
}

/** Display ids as names, `Every display` for null. An id the list doesn't have is shown as it is. */
export function displayNames(ids: readonly string[] | null, displays: readonly { id: string, name: string }[]): string {
  if (ids === null) return 'Every display'
  return listNames(ids.map(id => displays.find(display => display.id === id)?.name ?? id))
}

/** The names behind the ids a command holds. */
interface CommandNames {
  camera: (id: string) => string
  layout: (id: string) => string
}

/** The words for a move of the dates: one of `steps`, or what `other` makes of a date. */
function stepLabel(value: string, steps: Record<'current' | 'next' | 'prev', string>, other: (date: string) => string): string {
  return value === 'current' || value === 'next' || value === 'prev' ? steps[value] : other(value)
}

const onOff = (on: boolean) => on ? 'on' : 'off'

/** What each command does, in words: a fixed line, or one made from what the command says. */
const COMMAND_LABELS: { [Type in Command['type']]: string | ((command: Extract<Command, { type: Type }>, names: CommandNames) => string) } = {
  set_view: ({ view }) => view === 'custom' ? 'Show the last layout of your own' : `Show the layout ${premadeLayout(view).name}`,
  next_view: 'Go to the next layout',
  set_month: ({ month }) => stepLabel(month, { current: 'Show this month', next: 'Show next month', prev: 'Show last month' }, date => `Show ${monthLabel(date)}`),
  set_week: ({ week }) => stepLabel(week, { current: 'Show this week', next: 'Show next week', prev: 'Show last week' }, date => `Show the week of ${date}`),
  set_days: ({ days, by = 'day' }) => stepLabel(days, { current: 'Show the days from today', next: `Move the days shown a ${by} on`, prev: `Move the days shown a ${by} back` }, date => `Show the days from ${date}`),
  set_screen: ({ screen }) => `Turn the screen ${screen}`,
  set_brightness: ({ brightness }) => `Set the brightness to ${brightness}%`,
  set_photo_source: ({ photo_source: source }) => `Take photos from ${photoSourceLabel(source)}`,
  set_auto_presence: ({ auto_presence: on }) => `Turn auto presence ${onOff(on)}`,
  set_auto_brightness: ({ auto_brightness: on }) => `Turn auto brightness ${onOff(on)}`,
  set_schedule: ({ schedule }) => schedule === null ? 'Run no schedule' : `Run the schedule ${schedule}`,
  pause_schedule: ({ minutes }) => minutes === null ? 'Pause the schedule until its next entry' : `Pause the schedule for ${lengthLabel(minutes * 60)}`,
  resume_schedule: 'Resume the schedule',
  next_step: 'Move the schedule on to its next step',
  set_layout: ({ layout }, names) => `Show the layout ${names.layout(layout)}`,
  set_overlay: ({ overlay }) => {
    if (overlay === null) return 'Clear the message'
    const ttl = overlay.ttl ? ` for ${lengthLabel(overlay.ttl)}` : ''
    return `Show the message “${overlay.text}”${ttl}`
  },
  set_camera: ({ camera, seconds, wake }, names) =>
    camera === null ? 'Take the camera down' : `Show the camera ${names.camera(camera)} for ${lengthLabel(seconds)}${wake ? ', waking the screen' : ''}`,
  set_presence_camera: ({ on }) => `Switch the presence camera ${onOff(on)}`,
  set_kiosk: ({ mode }) => mode === 'console' ? 'Show a command-line login on the Pi\'s screen' : 'Bring the kiosk back on the Pi\'s screen',
  photo_next: 'Go to the next photo',
  toggle_photo: 'Turn the photo frame on or off',
  refresh: 'Reload the wall',
  reload: 'Hard reload the wall\'s page',
  show_wall: 'Show the wall (switch the monitor back to the Pi)',
  show_shared: ({ photos, minutes }) => {
    const what = photos.length === 1 ? 'a shared photo' : `${photos.length} shared photos`
    if (minutes === undefined) return `Show ${what}`
    return `Show ${what}${minutes === null ? ' until someone changes the wall' : ` for ${lengthLabel(minutes * 60)}`}`
  },
  end_shared: 'End the shared photos',
  preview_special_day: ({ id, scene, seconds }) => `Preview the special ${id !== undefined ? `day ${id}` : `scene ${scene}`} for ${lengthLabel(seconds)}`,
}

/** One command a trigger applies, in words: `Show the camera Front door for 2 minutes`, `Show the layout Agenda`. */
export function commandLabel(command: Command, cameraName: (id: string) => string = id => id, layoutName: (id: string) => string = id => id): string {
  // The label is this command's own, which TypeScript can't tell from the lookup.
  const label = COMMAND_LABELS[command.type] as string | ((command: Command, names: CommandNames) => string)
  return typeof label === 'string' ? label : label(command, { camera: cameraName, layout: layoutName })
}

/** The Displays tab's Monitor line for a display's `monitor` block: which entity, which source is the Pi, and what Home Assistant does with the power and the input. */
export function monitorSummary(monitor: DisplayMonitorStatus): string {
  const power = monitor.power ? 'power with the screen' : 'power left alone'
  const input = monitor.track_input ? '' : ', input not tracked'
  return `${monitor.entity_id} through Home Assistant, the Pi is ${monitor.wall_source}, ${power}${input}`
}

/** The warning for a display whose Pi agent and Home Assistant would both switch the monitor's power, or null when they would not. */
export function monitorPowerWarning(display: Pick<DisplayStatus, 'monitor' | 'pi_screen_backend'>): string | null {
  if (display.pi_screen_backend !== 'cec' || !display.monitor?.power) return null
  return 'The Pi agent turns the monitor on and off over CEC, and so does Home Assistant: turn one off.'
}

/** The Shared list's one line on Settings → Photos: `12 photos, 48 MB of 2,000 MB · kept for 90 days · shared photos stay on the wall for 5 minutes`. A `keep_days` of 0 keeps them until they are deleted. */
export function sharedSummary(status: Pick<SharedPhotosStatus, 'count' | 'bytes' | 'max_mb' | 'keep_days' | 'hold_minutes'>): string {
  const kept = status.keep_days === 0 ? 'kept until deleted' : `kept for ${status.keep_days} ${status.keep_days === 1 ? 'day' : 'days'}`
  const hold = lengthLabel(status.hold_minutes * 60)
  return `${photoCount(status.count)}, ${bytesLabel(status.bytes)} of ${status.max_mb.toLocaleString('en-GB')} MB · ${kept} · shared photos stay on the wall for ${hold}`
}
