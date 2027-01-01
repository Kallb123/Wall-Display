import type { Casing } from './casing'
import type { WeatherAnimations } from './animations'
import type { WindUnit } from './weather'
import type { WallFont } from './fonts'
import type { StyleOverrides, Style, ViewStyles } from './styles'
import type { CameraKind, Command, DayParts, DisplayState, Motion, NightText, Orientation, PhotoSource, SocketRole, TakeoverArtPlace, Theme, View, WeatherOnDates, WeekHours } from './display'
import type { MediaCounts, MediaKind } from './photos'
import type { TriggerSettings } from './triggers'

// What the settings pages (architecture §7.6) and the server agree on. Pure
// types: no I/O, and no imports from server/, so the pages can use them too.
// Nothing here carries a secret: no feed URL, token, password or PIN. Times
// are ISO 8601 strings, or null for "never".

/** A person as the settings pages show them. */
export interface SettingsPerson {
  id: string
  name: string
  initial: string
  colour: string
}

/**
 * An event that fell through to its calendar's default person: no name, alias
 * or rule matched it. One entry per event (a recurring event's instances are
 * grouped), so a missing rule or alias is easy to spot.
 */
export interface FallbackEvent {
  title: string
  /** The occurrence nearest to now within the window. A UTC instant. */
  start: string
  all_day: boolean
  /** All-day events only: `YYYY-MM-DD`. */
  start_date: string | null
  /** How many occurrences in the window fell through. 1 for a one-off event. */
  occurrences: number
}

/** `GET /api/settings/calendars`: one entry per calendar in the config, in config order. */
export interface CalendarStatus {
  id: string
  name: string
  /** The calendar's default person. */
  person: SettingsPerson
  /** The calendar's emoji icon, or null when it has none. */
  icon: string | null
  detect_people: boolean | 'anywhere'
  detect_in: ('title' | 'description')[]
  source_type: 'ics' | 'homeassistant'
  poll_seconds: number
  /** False when the source type can't be synced (yet), so it is never polled. */
  syncing: boolean
  last_attempt_at: string | null
  last_success_at: string | null
  /** The last failure's safe message (never a URL), or null after a success. */
  last_error: string | null
  event_count: number
  /** Recent events that fell back to the default person. Always empty when detection is off. */
  fallbacks: FallbackEvent[]
}

/** How a display's MQTT connection is doing. `off` when there is no `mqtt` block in the config. */
export type MqttLinkState = 'off' | 'connecting' | 'connected' | 'disconnected'

/** `GET /api/settings/displays`: one entry per display in the config, in config order. */
export interface DisplayStatus {
  id: string
  name: string
  theme: Theme
  style: Style
  /** The style of every view, with the display's per-view choices resolved. */
  styles: ViewStyles
  /** What the display is showing now. */
  state: DisplayState
  /** Open WebSocket connections for this display, by role: the wall's page and any remotes. */
  sockets: Record<SocketRole, number>
  mqtt: MqttLinkState
  /** The MQTT connection's last error, without secrets. Null when connected or off. */
  mqtt_error: string | null
  /** The display's `monitor` block and how Home Assistant's last try went, or null when the display has none. Never the Home Assistant URL or token. */
  monitor: DisplayMonitorStatus | null
  /** The back end the Pi agent says it switches the screen with (`pi/screen/backend`), or null when it has not said or there is no MQTT. */
  pi_screen_backend: 'black' | 'cec' | 'output' | null
}

/** A display's monitor, as the settings page shows it. */
export interface DisplayMonitorStatus {
  entity_id: string
  wall_source: string
  /** Whether the monitor is turned on and off with the wall's screen. */
  power: boolean
  /** Whether the monitor's source is read to know what it shows. */
  track_input: boolean
  /** Why the last try to reach the monitor failed, or null when it did not. Safe to show. */
  last_error: string | null
}

/** `GET /api/settings/connections`: the app's links to MQTT and Home Assistant. */
export interface ConnectionsStatus {
  mqtt: {
    configured: boolean
    /** The broker's scheme, host and port, such as `mqtt://mosquitto:1883`. Null when not configured. */
    broker: string | null
    discovery: boolean
    /** How many displays are connected, out of how many. */
    connected: number
    total: number
  }
  homeassistant: {
    configured: boolean
    /** `ok` when Home Assistant answered with the token, `error` when it didn't, `off` when not configured. */
    state: 'ok' | 'error' | 'off'
    /** Why it failed, without the URL or the token. Null unless `state` is `error`. */
    error: string | null
    /** When it was last checked. Null when not configured. */
    checked_at: string | null
  }
}

/** `POST /api/settings/discovery`: which displays had their discovery configs published again. */
export interface DiscoveryResult {
  republished: string[]
}

/** How an Immich source picks its photos (`photos.immich.mode`). */
export type ImmichMode = 'albums' | 'random' | 'memories'

/**
 * A photo feed that can be chosen for a layout or a schedule: a source's own
 * (the id is the source's name), one of the config's `photos.feeds`, or a pool
 * made on the Photos tab (`pool: true`). Listed in `PhotosSettingsStatus.feeds`.
 */
export interface PhotoFeedChoice {
  /** What a layout's or a rule's `photo_feed` holds. */
  id: string
  /** The name to show: a source's label ("Unsplash"), or a feed's or pool's `name`, or its id when it has none. */
  name: string
  /** The kind of source the feed uses. Null for a pool, which may mix several. */
  source: PhotoSource | null
  /** True for a pool made on the Photos tab (stored in the app, not in the config). Left out for a config feed. */
  pool?: boolean
}

/** One photo feed that is set up and running (a source's own, or one of `photos.feeds`), as the Photos tab shows it. */
export interface PhotoProviderSettings {
  /** The feed id: the source's name for a source's own feed, or the `id` of the `photos.feeds` entry. */
  id: string
  /** The kind of source the feed uses. */
  source: PhotoSource
  /** What to call it: the feed's `name` (its id when it has none), or the source's label for a source's own. */
  name: string
  /** Immich only: how its photos are picked. Null for the others. */
  mode: ImmichMode | null
  /**
   * Where it is: Immich's host and port (no scheme, path or credentials), the
   * local folder's path, or in a few words what Unsplash is asked for (`landscape`,
   * `collections 317099`, `topics nature`). An API key never appears.
   */
  where: string | null
  /** Photos in the pool, as last listed (every kind of item). */
  photos: number
  /** The same, by kind: stills, animations and videos (PR 4.9). */
  kinds: MediaCounts
  /** How many of them are rendered and in the cache now. */
  cached: number
  last_success_at: string | null
  /** The last failure's safe message (never a URL or a key), or null after a success. */
  last_error: string | null
}

/** An item named for the Photos tab: the one being transcoded, or one that can't be played. */
export interface PhotoMediaItem {
  /** `<feed>:<provider asset id>`, as in the photo's id. */
  id: string
  kind: MediaKind
  /** What to call it: its file name (the last part of a path), else its description, else its id within the source. Never a URL. */
  name: string
  /** The feed (provider) it was listed by, and that feed's name: a feed's own, or a pool source's ("Immich album …"). */
  feed: string
  feed_name: string
}

/** The transcoding queue (PR 4.6): clips are made one at a time, in the background. */
export interface PhotoTranscodingStatus {
  /** Whether ffmpeg is there. Without it videos are left out and animations show as stills. */
  available: boolean
  /** Clips waiting to be made, not counting the one being made. */
  waiting: number
  /** The item whose clip is being made now, or null. */
  current: PhotoMediaItem | null
}

/** A video or an animation that couldn't be turned into a clip, and is left out until its file changes. */
export interface PhotoUnplayableItem extends PhotoMediaItem {
  /** Why, in a few words, with no path, URL or key in it. */
  reason: string
}

/** The most unplayable items `GET /api/settings/photos` lists; `unplayable_count` says how many there are in all. */
export const MAX_UNPLAYABLE_LISTED = 50

/** What `photos.video` sets (the Photos tab edits it). */
export interface PhotoVideoSettings {
  /** A longer clip plays only its first `max_seconds` (`long: trim`), or is left out (`long: skip`). */
  max_seconds: number
  long: 'trim' | 'skip'
  /** Whether a clip shorter than the interval loops until the interval is up. */
  loop_short: boolean
  /** The transcoded height of a landscape clip (width of a portrait one). */
  max_height: number
}

/**
 * `GET /api/settings/photos` (and the answer to `POST …/refresh`): the photo
 * sources, the cache against its cap and the rotation settings. `configured`
 * is false when the config has no `photos` block, and then nothing else is
 * there. Nothing here carries a secret.
 */
export type PhotosSettingsStatus =
  | { configured: false }
  | {
      configured: true
      /** How long each photo stays while a display is on the photo frame. */
      interval_seconds: number
      /** Whether a display is shown only photos of its own shape (`match_orientation`, or the older `landscape_only`, either of which turns it on). */
      match_orientation: boolean
      /** Bytes of rendered photos on disk, and the cap (`cache_max_mb`) they are kept under. */
      cache_bytes: number
      cache_max_bytes: number
      /** `cache_bytes` split by the kind of item each file is of (a video's or an animation's poster counts with it). */
      cache_by_kind: MediaCounts
      /** The transcoding queue. */
      transcoding: PhotoTranscodingStatus
      /** Items that can't be played, each with its reason: at most `MAX_UNPLAYABLE_LISTED`, by feed then name. */
      unplayable: PhotoUnplayableItem[]
      /** How many unplayable items there are in all. */
      unplayable_count: number
      /** In config order of preference: Immich, Google, then the folder. A source that is not built (Google) is not listed. */
      providers: PhotoProviderSettings[]
      /** Every feed a layout or a schedule rule can name in `photo_feed`: the sources set up, then `photos.feeds` in config order. */
      feeds: PhotoFeedChoice[]
      /** The config has a `google` block, which is accepted and ignored for now. */
      google_ignored: boolean
    }

// Preferences (PR 5.6): the settings the Displays tab edits. Each is a part of
// the config, which is kept in the database (issue 207), and a change is saved
// into it and in force at once. The rest of the config can't be changed from
// the settings page yet.

/** One display's preferences, as they are in force. */
export interface DisplayPreferences {
  theme: Theme
  /** The font of titles, clocks, greetings and the tiles' values. */
  highlight_font: WallFont
  /** The style every view is drawn in. */
  style: Style
  /** The views that have a style of their own, which every other view leaves to `style`. `{}` for none. */
  styles: StyleOverrides
  week_start: 'monday' | 'sunday'
  /** Minutes before a pinned month goes back to the current one, 1 to 1440. */
  month_return_minutes: number
  /** Whole hours: `from` 0 to 23, `to` 1 to 24, `from` before `to`. */
  week_hours: WeekHours
  /** Whole hours where the week by part of day view splits a day: `afternoon` 1 to 22, `evening` 2 to 23, `afternoon` before `evening`. */
  day_parts: DayParts
  /** Which views draw the day's forecast next to their dates: all four keys, always. */
  weather_on_dates: WeatherOnDates
  /** The full-screen animation played while the weather is each condition. `{}` for none, and a condition left out plays none. */
  weather_animations: WeatherAnimations
  /** The forecast's wind is shown when it is above this, 0 to 200 in `wind_unit`. Null for never. */
  wind_above: number | null
  /** The unit the wind is shown in, converted from Home Assistant's. Null for Home Assistant's own. */
  wind_unit: WindUnit | null
  /** Whether the views show an event's location under its title where there is room. */
  show_locations: boolean
  burn_in: boolean
  /** Whether the wall has slow ambient motion. */
  motion: Motion
  /** Whether a special day's takeover art is drawn behind the view or over it (or over in portrait only). */
  takeover_art: TakeoverArtPlace
  /** `next_alarm` needs the config's `alarm` block. */
  night_text: NightText
  /** Which way up the display is laid out; `auto` follows the window's shape. */
  orientation: Orientation
  /** The id of the library schedule the display runs, or null for none. */
  schedule: string | null
  /** Minutes a view chosen by hand holds the wall before the schedule picks up again, 1 to 1440. */
  resume_after_minutes: number
}

export const DISPLAY_PREFERENCE_KEYS = ['theme', 'highlight_font', 'style', 'styles', 'week_start', 'month_return_minutes', 'week_hours', 'day_parts', 'weather_on_dates', 'weather_animations', 'wind_above', 'wind_unit', 'show_locations', 'burn_in', 'motion', 'takeover_art', 'night_text', 'orientation', 'schedule', 'resume_after_minutes'] as const satisfies readonly (keyof DisplayPreferences)[]
export type DisplayPreferenceKey = (typeof DISPLAY_PREFERENCE_KEYS)[number]

/** A quiet hours window: `HH:MM` times in the config's time zone, which must differ and may wrap midnight. */
export interface QuietHours {
  from: string
  to: string
}

/** What the auto brightness policy does when the room gets dark (`policies.auto_brightness.night_action`). `night_view` shows the layout `night_layout` names. */
export type NightAction = 'none' | 'night_view' | 'screen_off'

/** The preferences every display shares: the photo frame's interval and the policies' thresholds. */
export interface SharedPreferences {
  /** `photos.interval_seconds`, at least 5. Only set when the config has a `photos` block. */
  photo_interval_seconds: number
  /** `policies.auto_presence.off_after_minutes`, at least 1. */
  off_after_minutes: number
  /** `policies.auto_presence.quiet_hours`, or null for none. */
  quiet_hours: QuietHours | null
  night_action: NightAction
  /** The layout `night_view` shows, by its id in the list of choices: one of the user's (`bedtime`) or a pre-made one (`premade:agenda`). Null for the pre-made Night. */
  night_layout: string | null
  /** The room is dark below this many lux. Null for no threshold, which only goes with `night_action: none`. Positive. */
  night_below_lux: number | null
  /** Light again from here. Null means twice `night_below_lux`. More than `night_below_lux`, and null when that is. */
  night_above_lux: number | null
  /** `policies.auto_brightness.min_step`, 1 to 50. */
  min_step: number
  /** `policies.auto_brightness.smoothing_seconds`, 0 to 600. */
  smoothing_seconds: number
}

export const SHARED_PREFERENCE_KEYS = ['photo_interval_seconds', 'off_after_minutes', 'quiet_hours', 'night_action', 'night_layout', 'night_below_lux', 'night_above_lux', 'min_step', 'smoothing_seconds'] as const satisfies readonly (keyof SharedPreferences)[]
export type SharedPreferenceKey = (typeof SHARED_PREFERENCE_KEYS)[number]

/** A set of preferences: what is in force. They are part of the config, kept in the database (issue 207). */
export interface PreferencesEntry<T> {
  values: T
}

export interface DisplayPreferencesEntry extends PreferencesEntry<DisplayPreferences> {
  id: string
  name: string
}

/** `GET /api/settings/preferences`, and the answer to both writes. */
export interface PreferencesStatus {
  /** One entry per display in the config, in config order. */
  displays: DisplayPreferencesEntry[]
  shared: PreferencesEntry<SharedPreferences>
  /** Whether the config has a `photos` block. Without one, `photo_interval_seconds` can't be set. */
  photos_configured: boolean
  /** Whether the config has an `alarm` block. Without one, `night_text` can't be `next_alarm`. */
  alarm_configured: boolean
  /** Whether the config has an `mqtt` block. The policies only run with one, as the sensors report over MQTT. */
  mqtt_configured: boolean
}

/**
 * What the settings page can change about a person (issue 207): their name and
 * aliases, which decide who events are for, the colour their events and circle
 * are tinted with, and the letter in the circle. Their id can't be changed:
 * calendars, groups, rules, special days and the star chart refer to it.
 */
export interface PersonPreferences {
  name: string
  /** Other names an event may use for them. Names and aliases are unique across people and groups, ignoring case. */
  aliases: string[]
  /** `#RRGGBB`. */
  colour: string
  /** One character. */
  initial: string
}

export const PERSON_PREFERENCE_KEYS = ['name', 'aliases', 'colour', 'initial'] as const satisfies readonly (keyof PersonPreferences)[]
export type PersonPreferenceKey = (typeof PERSON_PREFERENCE_KEYS)[number]

export interface PersonPreferencesEntry extends PreferencesEntry<PersonPreferences> {
  id: string
  name: string
}

/** A group of people ("the kids"), as the config has it. An event for the group is for each member. */
export interface GroupSettings {
  id: string
  name: string
  aliases: string[]
  /** Person ids, at least one. */
  people: string[]
}

/**
 * `GET /api/settings/people`, and the answer to every write of a person or a
 * group below. Everyone in the config, in config order, and the groups.
 */
export interface PeopleStatus {
  people: PersonPreferencesEntry[]
  groups: GroupSettings[]
}

/**
 * `POST /api/settings/people`: adds a person. `id` is lowercase letters,
 * digits and hyphens, and is never changed after. `initial` left out is the
 * first letter of the name. `PUT /api/settings/people/:id` changes one
 * (`PreferencesUpdate<PersonPreferences>`: only the keys in `set` change).
 * `DELETE /api/settings/people/:id` removes one; it is refused while a
 * calendar, a group or a rule names them, or when they are the last person.
 */
export interface PersonCreate {
  id: string
  name: string
  aliases?: string[]
  colour: string
  initial?: string
}

/**
 * `POST /api/settings/groups` adds a group (with `id`), and
 * `PUT /api/settings/groups/:id` replaces one (the body without `id`: the id
 * is never changed). `aliases` left out is none. `DELETE /api/settings/groups/:id`
 * removes one; it is refused while a calendar rule names it.
 */
export interface GroupBody {
  name: string
  aliases?: string[]
  people: string[]
}

export interface GroupCreate extends GroupBody {
  id: string
}

// Calendars (issue 207) -------------------------------------------------------
//
// The calendars as the config has them, for the editor on the Calendars tab. A
// save writes the config in the database, and the calendar syncs again (a new
// or changed source at once), with its stored events re-resolved, with no
// restart. An ICS address is a secret (a Google calendar's secret address is
// its password): it is write-only, and only its host is shown.

/** A day a calendar rule's event can start on, Monday first. */
export type CalendarRuleDay = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

/**
 * One rule, written as in the YAML: keys left out are not set. It gives the
 * events that match it people, an icon, a casing, or a mix of them, and matches on the text
 * (`match`, a case-insensitive regular expression), on the start time (`from`
 * and `to`, both or neither, `HH:MM`) or on the day (`days`), or a mix.
 */
export interface CalendarRule {
  match?: string
  /** Person or group ids. */
  people?: string[]
  /** One emoji. */
  icon?: string
  /** How the title is written on the wall. */
  casing?: Casing
  from?: string
  to?: string
  /** Monday first. The YAML's `every_day`, `weekdays` and `weekends` come back as the list of days. */
  days?: CalendarRuleDay[]
}

/** An ICS feed's address, as `GET` gives it: never the address itself. */
export interface IcsSourceSettings {
  type: 'ics'
  /** Whether an address is saved (or set in the environment). */
  url: SecretState
  /** The address's host, such as `calendar.google.com`, to tell calendars apart; null for a `file:` address or one that is not set. */
  host: string | null
  poll_seconds: number
}

export interface HomeAssistantSourceSettings {
  type: 'homeassistant'
  /** `calendar.<name>`. */
  entity_id: string
  poll_seconds: number
}

/** A calendar as the editor shows it: the YAML's keys, with defaults filled in, and no secret. */
export interface CalendarSettings {
  id: string
  /** Left out in the config: the wall shows the id. */
  name?: string
  /** The default person's id: whom an event is for when nothing else matches. */
  person: string
  /** One emoji shown before every title. */
  icon?: string
  /** The background of its events, in place of their people's colours: `#RRGGBB`, or `transparent` for none. */
  colour?: string
  /** How the titles of its events are written on the wall. Left out, as they are. */
  casing?: Casing
  /** `true`: names at the start of the title or a description line. `anywhere`: anywhere in them. `false`: every event is the default person's (and the rules'). */
  detect_people: boolean | 'anywhere'
  detect_in: ('title' | 'description')[]
  /** Show "Swimming", not "Theo: Swimming". */
  strip_names: boolean
  rules: CalendarRule[]
  source: IcsSourceSettings | HomeAssistantSourceSettings
}

/** A style for the events of every calendar whose text matches: a colour, an emoji, a casing, or a mix of them. */
export interface EventStyle {
  /** A regular expression, matched ignoring capitals. */
  match: string
  /** Where it looks. */
  match_in: ('title' | 'description')[]
  /** `#RRGGBB`, for the whole event in place of its people's colours, or `transparent` for no background. */
  colour?: string
  /** One emoji, in place of the calendar's or a rule's. */
  icon?: string
  /** How the title is written on the wall, in place of the calendar's or a rule's. */
  casing?: Casing
}

/**
 * `GET /api/settings/event-styles`, the body of its `PUT` (the whole list, in
 * order; `match_in` left out is the title) and that write's answer. The first
 * matching style with a colour gives the colour, the first with an icon the emoji, and the first with a casing the casing.
 */
export interface EventStyleSettings {
  styles: EventStyle[]
}

/** A kind of bin. An event of any calendar whose text matches is its collection day. */
export interface BinType {
  /** What the reminder calls it. */
  name: string
  /** A regular expression, matched ignoring capitals. */
  match: string
  /** Where it looks. */
  match_in: ('title' | 'description')[]
  /** `#RRGGBB`. */
  colour: string
  /** One character on the bin, to tell apart two of one colour. Left out, none. */
  initial?: string
}

/** `GET /api/settings/bins`, the body of its `PUT` (the whole list; `match_in` left out is the title) and that write's answer. */
export interface BinSettings {
  /** `HH:MM`: when the wall starts to say, the evening before, that a bin goes out tonight. Null for never. */
  remind_from: string | null
  types: BinType[]
}

/** `GET /api/settings/calendar-settings`, and the answer to every calendar write below. */
export interface CalendarSettingsStatus {
  /** In config order. */
  calendars: CalendarSettings[]
  /** Whether Home Assistant is set up, so a calendar can read from it. */
  homeassistant: boolean
}

/**
 * A calendar's source in a write. For an ICS feed, `url` left out keeps the
 * saved address (it is needed when there is none, as for a new calendar or one
 * that read from Home Assistant). `poll_seconds` left out is the default (120
 * for ICS, 300 for Home Assistant); the least is 30.
 */
export type CalendarSourceBody =
  | { type: 'ics', url?: string, poll_seconds?: number }
  | { type: 'homeassistant', entity_id: string, poll_seconds?: number }

/**
 * `PUT /api/settings/calendars/:id` replaces a calendar: the body is the
 * calendar as written in the YAML, without `id` (never changed), and with the
 * ICS address write-only. Keys left out take the YAML's defaults.
 * `POST /api/settings/calendars` adds one, with `id` as well.
 * `DELETE /api/settings/calendars/:id` removes one, and its events with it.
 */
export interface CalendarBody {
  name?: string
  person: string
  icon?: string
  colour?: string
  casing?: Casing
  detect_people?: boolean | 'anywhere'
  detect_in?: ('title' | 'description')[]
  strip_names?: boolean
  rules?: CalendarRule[]
  source: CalendarSourceBody
}

export interface CalendarCreate extends CalendarBody {
  id: string
}

// Displays (issue 207) --------------------------------------------------------
//
// Adding, renaming and removing a display, where it starts the first time it
// runs, and its monitor, for the Displays tab. Its look and behaviour are its
// preferences (`DisplayPreferences`), which have routes of their own. A save
// writes the config in the database and applies at once, with no restart: the
// control, MQTT, the monitor and the photos follow the displays in the config,
// and a removed display's walls and remotes are told it is gone.

/**
 * What a display starts with the first time it runs, before it has any stored
 * state: every key is optional, and what is left out keeps the usual default.
 * Once the display has state this is not read again. `view` is never `custom`
 * (a layout lives in the database and may not exist yet).
 */
export interface DisplayInitialState {
  view?: Exclude<View, 'custom'>
  photo_source?: PhotoSource
  auto_presence?: boolean
  auto_brightness?: boolean
}

/**
 * The display's monitor as a Home Assistant `media_player`: the app switches
 * it to the wall (`wall_source`, the source that is the Pi, as the entity
 * names it), and with `power` turns it on and off with the wall's screen.
 * `track_input` reads which input it is on, to know when it shows something
 * else. Needs Home Assistant.
 */
export interface DisplayMonitorSettings {
  /** `media_player.<name>`. */
  entity_id: string
  wall_source: string
  power: boolean
  track_input: boolean
}

/** A display's setup as the Displays tab edits it. `null` is not set. */
export interface DisplaySetup {
  name: string
  initial_state: DisplayInitialState | null
  monitor: DisplayMonitorSettings | null
}

/** `GET /api/settings/display-settings`, and the answer to every display write below. */
export interface DisplaySetupStatus {
  /** In config order. */
  displays: (DisplaySetup & { id: string })[]
  /** Whether Home Assistant is set up, so a display can have a monitor. */
  homeassistant: boolean
  /** Whether there is a `photos` block, so a display can start on the photo frame or the week and photo view. */
  photos: boolean
  /** The photo sources a display can start on (`initial_state.photo_source`): those set up, and `shared` while sharing is on. */
  photo_sources: PhotoSource[]
}

/**
 * `PUT /api/settings/displays/:id` replaces a display's setup: its name, its
 * `initial_state` and its `monitor` (null or left out removes them). Its id
 * never changes, and its preferences are kept.
 */
export interface DisplayBody {
  name: string
  initial_state?: DisplayInitialState | null
  monitor?: DisplayMonitorSettings | null
}

/**
 * `POST /api/settings/displays` adds a display at the end of the list. `id` is
 * lowercase letters, digits and hyphens (it is in the wall's address and the
 * MQTT topics), and is never changed after. Its preferences are the defaults,
 * or a copy of `copy_preferences_from`'s (a display id), whose schedule is
 * copied too. `DELETE /api/settings/displays/:id` removes one: refused for the
 * last display, and while a timer, a trigger or a Home Assistant tile names it
 * (the refusal's `problems` says which). Its stored state goes with it, so one
 * added again with the same id starts afresh.
 */
export interface DisplayCreate extends DisplayBody {
  id: string
  copy_preferences_from?: string
}

/**
 * The `data` of a 400 from a write of a person, a group or a calendar: nothing
 * was saved. `fields` names the problem with each field of the body, by its
 * path in the body (`name`, `aliases[1]`, `source.url`, `rules[0].match`...);
 * `problems` holds the rest, such as what still uses a person being removed.
 */
export type SettingsRefusal = ConnectionsRefusal

/**
 * The body of `PUT /api/settings/preferences/displays/:id` (with
 * `DisplayPreferences`) and `PUT /api/settings/preferences/shared` (with
 * `SharedPreferences`), and of `PUT /api/settings/people/:id` (with
 * `PersonPreferences`). `set` saves values into the config. Keys left out
 * keep what they have.
 */
export interface PreferencesUpdate<T> {
  set: Partial<T>
}

/**
 * The `data` of a 400 answer to either write: a message per key that was
 * refused, such as `{ night_below_lux: "is needed when night_action is night_view" }`.
 * Nothing is saved when any key is refused.
 */
export interface PreferencesRefusal {
  fields: Partial<Record<string, string>>
}

// The setup summary: everything else the config sets up, shown so the page lists
// every option even where it can't be changed here yet. Read only, and like the
// rest of this file it carries no secret: the Home Assistant token, the MQTT
// password, the PIN and the Unsplash and Immich keys stay in the config, and a
// camera's address is shown by host and path only.

/** A day of the week, Monday first (the days labels in `app/utils/settings.ts`). */
export type SetupWeekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

/** What a trigger listens for: an entity changing state, or an event on Home Assistant's bus. */
export type SetupTriggerWhen =
  | { kind: 'state', entity_ids: string[], from: string[] | null, to: string[] | null }
  | { kind: 'event', event_type: string, event_data: Record<string, unknown> | null }

/** What a gesture of the physical button does (`button.single`, `double`, `long`). */
export type SetupButtonAction =
  | 'next_view' | 'toggle_photo' | 'next_photo' | 'toggle_screen'
  | 'next_month' | 'prev_month' | 'this_month'
  | 'next_week' | 'prev_week' | 'this_week'
  | 'refresh' | 'show_wall' | 'ha' | 'none'

// Connections (issue 207) ----------------------------------------------------
//
// Home Assistant, MQTT and the PIN, edited on the System and Home Assistant tabs. A save writes the
// config in the database, and each service that uses the connection
// reconnects straight away, with no restart. A secret is write-only: the page
// learns only whether one is set, and where it comes from, never its value.

/**
 * Where a write-only value comes from. `not_set`: there is none. `saved`: it
 * is saved in the config. `environment`: a `WALLCAL_SECRET_<NAME>` variable
 * sets it, and overrides whatever the page saves.
 */
export type SecretState = 'not_set' | 'saved' | 'environment'

/** `GET /api/settings/connection-settings`, and the answer to each save below: the connections as they are saved now. */
export interface ConnectionSettings {
  /** Null when Home Assistant is not set up. */
  homeassistant: {
    /** The address without credentials, query or fragment, such as `http://homeassistant.local:8123`. */
    url: string
    token: SecretState
  } | null
  /** Null when MQTT is off. */
  mqtt: {
    /** The broker's scheme, host and port, such as `mqtt://mosquitto:1883`: no credentials. */
    url: string
    username: SecretState
    password: SecretState
    client_id: string
    discovery: boolean
    discovery_prefix: string
  } | null
  /** The PIN the remote and the settings pages ask for before a change. */
  pin: SecretState
}

/**
 * `PUT /api/settings/homeassistant`: sets up Home Assistant, or changes it.
 * `token` left out keeps the saved one; it is needed when none is saved.
 * `DELETE /api/settings/homeassistant` turns it off, which is refused while
 * anything still reads Home Assistant (weather, a calendar, triggers...).
 */
export interface HomeAssistantUpdate {
  url: string
  token?: string
}

/**
 * `PUT /api/settings/mqtt`: turns MQTT on, or changes it. For `username` and
 * `password`, left out keeps what is saved, null clears it and text replaces
 * it. Left out, `client_id`, `discovery` and `discovery_prefix` keep what is
 * saved (or take their defaults). `DELETE /api/settings/mqtt` turns MQTT off.
 */
export interface MqttUpdate {
  url: string
  username?: string | null
  password?: string | null
  client_id?: string
  discovery?: boolean
  discovery_prefix?: string
}

/** `PUT /api/settings/pin`: sets or changes the PIN (4 to 12 digits), or turns it off with null. Like every write, it needs the current PIN, if there is one. */
export interface PinUpdate {
  pin: string | null
}

/**
 * The `data` of a 400 from a connection save. Nothing was saved. `fields`
 * names the problem with each field of the request body, by its key (`url`,
 * `token`, `pin`...); `problems` holds the rest, such as a feature that still
 * needs Home Assistant.
 */
export interface ConnectionsRefusal {
  fields: Record<string, string>
  problems: string[]
}

/** `GET /api/settings/setup`: the parts of the config the other tabs don't show. */
export interface SetupStatus {
  timezone: string
  /** The rolling window of events kept, in whole months around this one. */
  sync: { months_back: number, months_ahead: number }
  /** Whether the remote and the settings pages ask for a PIN before a change. The PIN itself is never sent. */
  remote_pin: boolean
  /** Every display, in config order, so the ids below can be named. */
  displays: { id: string, name: string }[]
  people: (SettingsPerson & { aliases: string[] })[]
  /** A group's `people` are person ids. */
  groups: { id: string, name: string, aliases: string[], people: string[] }[]
  /** Home Assistant's host and port (no scheme, path or token), or null when the config has no `homeassistant` block. */
  homeassistant: { host: string | null } | null
  /** The broker by scheme, host and port, or null when the config has no `mqtt` block. */
  mqtt: {
    broker: string
    client_id: string
    /** Whether a username (and maybe a password) is sent. Neither is shown. */
    signs_in: boolean
    discovery: boolean
    discovery_prefix: string
  } | null
  button: { single: SetupButtonAction, double: SetupButtonAction, long: SetupButtonAction }
  /** `policies.auto_brightness.curve`: lux to brightness, lux going up. */
  brightness_curve: { lux: number, brightness: number }[]
  weather: { entity_id: string, poll_seconds: number } | null
  alarm: { entity_id: string, poll_seconds: number } | null
  /** Kitchen timers. An entity's `displays` is null for every display. */
  timers: {
    poll_seconds: number
    done_seconds: number
    entities: { entity_id: string, displays: string[] | null }[]
  } | null
  /** `photos.video`, filled in with its defaults; null when the config has no `photos` block. */
  photo_video: PhotoVideoSettings | null
  /** `where` is the feed's host and path, without credentials or a query. */
  cameras: { id: string, name: string, kind: CameraKind, where: string | null }[]
  /** A trigger's `displays` is null for every display; `actions` are the commands it applies, with their defaults filled in. */
  triggers: { id: string, when: SetupTriggerWhen, displays: string[] | null, actions: Command[] }[]
}

// Home Assistant features (issue 207) ------------------------------------------
//
// The weather, the next alarm, kitchen timers, cameras and triggers, edited on
// the Home Assistant tab. Each reads Home Assistant, so each needs it set up. A save
// writes the config in the database, and the service that reads it starts
// again at once, with no restart. No secret: a camera's address is write-only,
// as it may carry a token, and only its host and path come back.

/** `weather` and `alarm`: the entity, and how often it is read. */
export interface PolledEntitySettings {
  entity_id: string
  poll_seconds: number
}

/** One of the kitchen timers' entities. `displays` is null for every display. */
export interface TimerEntitySettings {
  entity_id: string
  displays: string[] | null
}

/** `timers`, with the defaults filled in. */
export interface TimersSettings {
  entities: TimerEntitySettings[]
  poll_seconds: number
  done_seconds: number
}

/** A camera as the Home Assistant tab edits it. */
export interface CameraSettings {
  id: string
  /** As written: null shows the id. */
  name: string | null
  /** As written: `auto` reads it from the address. */
  kind: 'auto' | CameraKind
  /** How it is shown: `kind`, or what `auto` makes of the address. */
  shown_as: CameraKind
  /** The address's host and path, without credentials, query or fragment. The address itself is never sent back. */
  where: string | null
}

/** `GET /api/settings/home-assistant-settings`, and the answer to every write below. */
export interface HomeAssistantFeatureSettings {
  /** Whether Home Assistant is set up: everything here needs it, except the cameras. */
  homeassistant: boolean
  /** Every display, in config order, for the timers' and triggers' display lists. */
  displays: { id: string, name: string }[]
  weather: PolledEntitySettings | null
  alarm: PolledEntitySettings | null
  timers: TimersSettings | null
  cameras: CameraSettings[]
  /** As written, with every list a list and each action's defaults filled in. `displays` left out is every display. */
  triggers: TriggerSettings[]
}

/** `PUT /api/settings/weather` and `PUT /api/settings/alarm`. `poll_seconds` left out is the default. `DELETE` on either turns it off. */
export interface PolledEntityUpdate {
  entity_id: string
  poll_seconds?: number
}

/** `PUT /api/settings/timers` replaces the kitchen timers. `DELETE /api/settings/timers` turns them off. */
export interface TimersUpdate {
  /** At least one. `displays` left out is every display. */
  entities: { entity_id: string, displays?: string[] }[]
  poll_seconds?: number
  done_seconds?: number
}

/** `PUT /api/settings/cameras/:id`. `url` left out keeps the saved address; `name` and `kind` left out are the defaults. */
export interface CameraBody {
  name?: string
  url?: string
  kind?: 'auto' | CameraKind
}

/** `POST /api/settings/cameras`. `DELETE /api/settings/cameras/:id` is refused while a trigger shows the camera. */
export interface CameraCreate extends CameraBody {
  id: string
  url: string
}

// Behaviour (issue 207) ---------------------------------------------------------
//
// The time zone, the events kept, the button and the brightness curve, edited
// on the System, Calendars and Displays tabs and applied at once.

/** `GET /api/settings/behaviour-settings`, and the answer to every write below. */
export interface BehaviourSettings {
  /** As saved (the default if never set). */
  timezone: string
  /** `WALLCAL_TIMEZONE`, which overrides what is saved, or null. */
  timezone_override: string | null
  sync: { months_back: number, months_ahead: number }
  button: { single: SetupButtonAction, double: SetupButtonAction, long: SetupButtonAction }
  /** `policies.auto_brightness.curve`: lux to brightness, lux going up. */
  brightness_curve: { lux: number, brightness: number }[]
  /** Whether MQTT is on: the button and the light sensor reach the app over it. */
  mqtt: boolean
}

/** `PUT /api/settings/general`: the time zone (System tab), the events kept (Calendars tab), or both. What is left out stays as it is. */
export interface GeneralUpdate {
  timezone?: string
  sync?: { months_back: number, months_ahead: number }
}

/** `PUT /api/settings/button`: what each press does. */
export type ButtonUpdate = BehaviourSettings['button']

/** `PUT /api/settings/brightness-curve`: at least two points, lux going up. */
export interface BrightnessCurveUpdate {
  curve: { lux: number, brightness: number }[]
}

// Photo sources and sharing (issue 207) -----------------------------------------
//
// The `photos` block (the frame, Immich, Unsplash, the local folder and the
// feeds) and `share`, edited on the Photos tab and applied at once: a save
// starts the photo service again on the new settings. The Immich address and
// both keys are write-only: only the Immich host, and whether each key is set,
// are sent.

export type UnsplashOrientation = 'landscape' | 'portrait' | 'squarish'

/** The Immich random filters. Dates are `YYYY-MM-DD`. */
export interface ImmichRandomSettings {
  count: number
  person_ids: string[]
  taken_after: string | null
  taken_before: string | null
}

export interface ImmichSourceSettings {
  /** The server's host (and port). The address itself is never sent back. */
  where: string | null
  api_key: SecretState
  /** As written; null is chosen from the albums (`albums` with album ids, else `random`). */
  mode: ImmichMode | null
  album_ids: string[]
  random: ImmichRandomSettings
  videos: boolean
  live_photos: 'still' | 'motion'
  animations: boolean
}

export interface UnsplashSourceSettings {
  access_key: SecretState
  /** At most one of these three is set; none is a search for "landscape". */
  query: string | null
  collections: string[] | null
  topics: string[] | null
  orientation: UnsplashOrientation | null
  content_filter: 'low' | 'high'
  count: number
  pick: 'random' | 'fixed'
  refresh_minutes: number
}

export interface LocalSourceSettings {
  /** The folder, absolute. */
  path: string
  videos: boolean
  animations: boolean
}

/** What a feed lays over its source's block, as written: what it leaves out follows the block. */
export interface ImmichFeedOverrides {
  mode?: ImmichMode
  album_ids?: string[]
  random?: Partial<{ count: number, person_ids: string[], taken_after: string, taken_before: string }>
  videos?: boolean
  live_photos?: 'still' | 'motion'
  animations?: boolean
}

export interface UnsplashFeedOverrides {
  query?: string
  collections?: string[]
  topics?: string[]
  orientation?: UnsplashOrientation
  content_filter?: 'low' | 'high'
  count?: number
  pick?: 'random' | 'fixed'
  refresh_minutes?: number
}

export interface LocalFeedOverrides {
  path: string
  videos?: boolean
  animations?: boolean
}

/** `PUT /api/settings/photos/feeds/:id`: a feed without its id, with exactly one source. */
export interface PhotoFeedBody {
  name?: string
  immich?: ImmichFeedOverrides
  unsplash?: UnsplashFeedOverrides
  local?: LocalFeedOverrides
}

/** `POST /api/settings/photos/feeds`. */
export interface PhotoFeedCreate extends PhotoFeedBody {
  id: string
}

/** A feed of `photos.feeds`, as written. */
export interface PhotoFeedSettings extends PhotoFeedBody {
  id: string
  source: 'immich' | 'unsplash' | 'local'
}

export interface ShareSettings {
  enabled: boolean
  hold_minutes: number
  keep_days: number
  max_mb: number
  max_video_seconds: number
}

/** `GET /api/settings/photo-settings`, and the answer to every write below. */
export interface PhotoSourceSettings {
  /** Null when the config has no `photos` block: the first save of any part makes one. */
  photos: {
    interval_seconds: number
    match_orientation: boolean
    cache_max_mb: number
    video: PhotoVideoSettings
    immich: ImmichSourceSettings | null
    unsplash: UnsplashSourceSettings | null
    local: LocalSourceSettings | null
    feeds: PhotoFeedSettings[]
  } | null
  share: ShareSettings
}

/** `PUT /api/settings/photos`: the frame. `interval_seconds` left out keeps what is saved. What is left out of `video` is the default. */
export interface PhotoFrameUpdate {
  interval_seconds?: number
  match_orientation: boolean
  cache_max_mb: number
  video?: Partial<PhotoVideoSettings>
}

/** `PUT /api/settings/photos/immich`. `url` and `api_key` left out keep what is saved; `mode` null or left out is chosen from the albums. */
export interface ImmichUpdate {
  url?: string
  api_key?: string
  mode?: ImmichMode | null
  album_ids?: string[]
  random?: { count?: number, person_ids?: string[], taken_after?: string, taken_before?: string }
  videos?: boolean
  live_photos?: 'still' | 'motion'
  animations?: boolean
}

/** `PUT /api/settings/photos/unsplash`. `access_key` left out keeps what is saved. At most one of query, collections and topics. */
export interface UnsplashUpdate {
  access_key?: string
  query?: string
  collections?: string[]
  topics?: string[]
  orientation?: UnsplashOrientation
  content_filter?: 'low' | 'high'
  count?: number
  pick?: 'random' | 'fixed'
  refresh_minutes?: number
}

/** `PUT /api/settings/photos/local`. */
export type LocalUpdate = { path: string, videos?: boolean, animations?: boolean }

/** `PUT /api/settings/share`. */
export type ShareUpdate = ShareSettings
