import { z } from 'zod'
import { addDays, dayOfWeek, todayIn } from './dates'
import type { CustomLayout } from './layouts'
import type { Schedule } from './schedules'
import type { SpecialDaysResolution } from './special-days'
import type { StarChart } from './stars'
import type { WallTiles } from './tiles'
import { weatherAnimationsSchema } from './animations'
import { WALL_FONTS } from './fonts'
import { STYLES } from './styles'
import { WIND_UNITS } from './weather'
import type { WeatherSnapshot } from './weather'

// What a display is showing (the state document) and the commands that change
// it (architecture §7.1). Pure: no I/O, and no imports from server/, so the
// display and the remote can use it too. The wire format is snake_case, as in
// the config. Every state field has a default, so a stored document that
// predates a newer field still parses.

export const VIEWS = ['month', 'week', 'week_parts', 'week_photo', 'agenda', 'photo', 'night', 'custom'] as const
export type View = (typeof VIEWS)[number]

/** The calendar views `next_view` steps through. From any other view it goes to the first. */
export const NEXT_VIEW_ORDER = ['month', 'agenda', 'week', 'week_parts', 'week_photo'] as const satisfies readonly View[]

/**
 * The views `toggle_photo` can go back to: every view but the photo frame.
 * Night is one too: it is whatever was on the wall before the photos came on.
 * So is a custom layout (PR 5.17), which comes back with the same layout.
 */
export const RETURN_VIEWS = ['month', 'week', 'week_parts', 'week_photo', 'agenda', 'night', 'custom'] as const satisfies readonly View[]

/**
 * The views that show one week and follow a pinned week (`state.week`). Later
 * week-based views join this list, so they are browsed like the week view.
 */
export const WEEK_VIEWS = ['week', 'week_parts', 'week_photo'] as const satisfies readonly View[]

/**
 * The views that show photos (PR 5.14): the photo frame, and the week and
 * photo hybrid, whose photo pane is the photo frame in a box. The server's
 * rotation timer runs while a display is on one of these, and "Next photo"
 * works in all of them.
 */
export const PHOTO_VIEWS = ['photo', 'week_photo'] as const satisfies readonly View[]

export const showsPhotos = (view: View): boolean => (PHOTO_VIEWS as readonly View[]).includes(view)

// The values the photo history's `source` column takes too (server/db/schema.ts). `shared` is the photos shared to the wall from a phone (PR W.1); it is last so the fallback order of the others doesn't change.
export const PHOTO_SOURCES = ['immich', 'google', 'local', 'unsplash', 'shared'] as const
export type PhotoSource = (typeof PHOTO_SOURCES)[number]

export const SCREEN_STATES = ['on', 'off'] as const
export type ScreenState = (typeof SCREEN_STATES)[number]

/** What the monitor can be showing: the Pi's input (the wall), or something else (one of its own apps, a cast, another input). */
export const MONITOR_INPUTS = ['wall', 'other'] as const

/** The base themes, set per display in config. A special day's palette (later) is another set of the same tokens. */
export const THEMES = ['light', 'dark'] as const
export type Theme = (typeof THEMES)[number]

/** Whether the wall has slow ambient motion, set per display (`off` is the default). */
export const MOTIONS = ['off', 'subtle'] as const
export type Motion = (typeof MOTIONS)[number]

/** Motion when config does not say, and what the client uses for settings cached before `motion` existed. */
export const DEFAULT_MOTION: Motion = 'off'

/**
 * Where a special day's takeover art is drawn, set per display: `behind` the
 * view (the default), so it shows only in the margins and gaps; `over` it, so
 * the whole picture shows and its transparent parts let the calendar through;
 * or `over_in_portrait`, over on the portrait stage and behind on the landscape
 * one. The portrait layouts fill the stage, so art behind them hardly shows.
 */
export const TAKEOVER_ART_PLACES = ['behind', 'over_in_portrait', 'over'] as const
export type TakeoverArtPlace = (typeof TAKEOVER_ART_PLACES)[number]

/** Where takeover art goes when config does not say, and what the client uses for settings cached before `takeover_art` existed. */
export const DEFAULT_TAKEOVER_ART: TakeoverArtPlace = 'behind'

/**
 * What the night view shows under its clock (PR 5.2), set per display in
 * config: nothing, the first timed event still to come in the next 24 hours,
 * or the next alarm from a Home Assistant entity (the top-level `alarm` block).
 */
export const NIGHT_TEXTS = ['none', 'first_event', 'next_alarm'] as const
export type NightText = (typeof NIGHT_TEXTS)[number]

/**
 * Which way up a display is laid out (PR 5.10), set per display in config and
 * on the settings page: `auto` (portrait when the window is taller than it is
 * wide), or always `landscape` (the 2560×1440 stage) or `portrait` (1440×2560).
 * `?orientation=` on `/display` overrides it for one device.
 */
export const ORIENTATIONS = ['auto', 'landscape', 'portrait'] as const
export type Orientation = (typeof ORIENTATIONS)[number]

/** The next alarm the server knows of, as an ISO 8601 instant, or null for none. What `alarm.updated` carries. */
export const nextAlarmSchema = z.iso.datetime({ offset: true }).nullable()
export type NextAlarm = z.output<typeof nextAlarmSchema>

/**
 * What a kitchen timer on the wall is doing. `running` counts down to
 * `ends_at`; `paused` is held at `remaining_seconds`; `ringing` is a timer the
 * source says is going off now (a Google speaker ringing); `done` is one the
 * server saw reach its end, kept for a short while after so the wall can say so.
 */
export const WALL_TIMER_STATUSES = ['running', 'paused', 'ringing', 'done'] as const
export type WallTimerStatus = (typeof WALL_TIMER_STATUSES)[number]

/**
 * One countdown timer read from Home Assistant (a `timer.*` helper, or one item
 * of a Google Home speaker's timers sensor), as the displays draw it. The wall
 * counts down on its own from `ends_at`, so nothing is sent each second.
 */
export const wallTimerSchema = z.object({
  /** Stable while the timer lasts: the entity id, and the source's own timer id when an entity holds several. */
  id: z.string().min(1),
  /** The timer's own name (a Google timer's label, a helper's friendly name), or null for none. */
  label: z.string().nullable(),
  status: z.enum(WALL_TIMER_STATUSES),
  /** When it ends, or ended, as an ISO 8601 instant. Null for a paused timer, and for a ringing one whose source gave no time. */
  ends_at: z.iso.datetime({ offset: true }).nullable(),
  /** A paused timer's time left, in whole seconds. Null for every other status. */
  remaining_seconds: z.number().int().nonnegative().nullable(),
  /** The length it was set for, in whole seconds, for a progress bar, or null when the source doesn't say. */
  duration_seconds: z.number().int().positive().nullable(),
})
export type WallTimer = z.output<typeof wallTimerSchema>

/** What `timers.updated` carries: a display's timers, soonest to end first. */
export const wallTimersSchema = z.array(wallTimerSchema)

export const SOCKET_ROLES = ['display', 'remote'] as const
export type SocketRole = (typeof SOCKET_ROLES)[number]

/** How many months either side of the current month a pinned month may be. */
export const MONTH_RANGE = 12
/** How many weeks either side of the current week a pinned week may be. */
export const WEEK_RANGE = 52
/** How many days either side of today a pinned day grid start may be: a year, so a step of a month always lands in range. */
export const DAYS_RANGE = 366
/** What a step of the day grid's back and forward moves by. */
export const DAYS_STEPS = ['day', 'week', 'month'] as const
export type DaysStep = (typeof DAYS_STEPS)[number]
/** The longest an overlay may be set for: a week, in seconds. */
export const MAX_OVERLAY_TTL_SECONDS = 7 * 24 * 60 * 60
/** How long `preview_special_day` shows a special day for when it isn't told (architecture §6.5). */
export const DEFAULT_PREVIEW_SECONDS = 60
/** The shortest and longest a preview may run, in seconds. */
export const MIN_PREVIEW_SECONDS = 5
export const MAX_PREVIEW_SECONDS = 600
/** How long `set_camera` shows a camera for when it isn't told. */
export const DEFAULT_CAMERA_SECONDS = 60
/** The shortest and longest a camera may stay up, in seconds. */
export const MIN_CAMERA_SECONDS = 5
export const MAX_CAMERA_SECONDS = 1800

// Photos shared to the wall from a phone (PR W.1, docs/share-to-wall-plan.md).
/** The id of a shared photo: the lowercase hex SHA-256 of the cleaned WebP that is stored. */
export const SHARED_PHOTO_ID_PATTERN = /^[0-9a-f]{64}$/
export const sharedPhotoIdSchema = z.string().regex(SHARED_PHOTO_ID_PATTERN, 'must be the id of a shared photo')
/** The most photos one share, and one upload, may hold. */
export const MAX_SHARED_PHOTOS = 20
/** The shortest and longest a share may hold the wall, in minutes. */
export const MIN_SHARE_MINUTES = 1
export const MAX_SHARE_MINUTES = 1440
/** How long a share holds the wall when neither the command nor the config says. */
export const DEFAULT_SHARE_MINUTES = 5
/** The longest caption, in characters. */
export const MAX_SHARE_CAPTION = 120

/**
 * How the wall shows a camera's feed: `page` is a web page in a frame (go2rtc's
 * `stream.html`, which plays WebRTC or MSE), `image` an MJPEG stream or a still
 * in an <img>, and `video` a stream a <video> plays itself (go2rtc's `stream.mp4`).
 */
export const CAMERA_KINDS = ['page', 'image', 'video'] as const
export type CameraKind = (typeof CAMERA_KINDS)[number]

/** A camera from the config's `cameras`, as the control service and the wall need it. The URL is the browser's to load, so it must be one the wall can reach. */
export interface CameraSummary {
  id: string
  name: string
  url: string
  kind: CameraKind
}

/**
 * A built-in schedule's id (PR 5.4): lowercase letters, digits and hyphens, as
 * the config's other ids. Unique within a display, and part of its MQTT topics.
 */
export const SCHEDULE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
export const scheduleIdSchema = z.string().regex(SCHEDULE_ID_PATTERN, 'must be lowercase letters, digits and hyphens, starting with a letter or digit')

/**
 * A custom layout's id (PR 5.17): a slug of its name, shaped like a schedule's
 * id. It lives here, beside `scheduleIdSchema`, because the state and the
 * schedule window name layouts and shared/layouts.ts imports this file.
 */
export const LAYOUT_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
export const layoutIdSchema = z.string().max(64, 'must be at most 64 characters').regex(LAYOUT_ID_PATTERN, 'must be lowercase letters, digits and hyphens, starting with a letter or digit')

/** The longest photo feed id. */
export const MAX_PHOTO_FEED_ID = 40

/**
 * A reference to a photo feed: a source's own (`immich`, `local`, `unsplash`)
 * or the id of one of the config's `photos.feeds`. Lower case letters, digits,
 * `-` and `_`, starting with a letter or digit. Whether it names a feed that is
 * set up is checked against the config, not here. It lives here, beside
 * `layoutIdSchema`, because the schedule window names a feed and shared/photos.ts
 * imports this file.
 */
export const photoFeedIdSchema = z.string()
  .trim()
  .min(1, 'must not be empty')
  .max(MAX_PHOTO_FEED_ID, `must be at most ${MAX_PHOTO_FEED_ID} characters`)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'must be lower case letters, digits, - and _ (like "mountains")')

/** A month as `YYYY-MM`. */
export type MonthKey = string

/** A week as the date of its first day, `YYYY-MM-DD`: a Monday or a Sunday, by the display's `week_start`. */
export type WeekKey = string

/** `YYYY-MM-DD` that is a real date (not 2026-02-30). */
const dateKey = z.string()
  .regex(/^[1-9]\d{3}-\d{2}-\d{2}$/, 'must be a date like 2026-10-26')
  // The regex does not stop the checks after it, so this must cope with any text. Years before 1000 are out: `Date.UTC` reads 0 to 99 as 19xx.
  .refine(value => /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) && addDays(value, 0) === value, 'must be a real date like 2026-10-26')

const monthKey = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month like 2026-10')

const text = z.string().trim().min(1, 'must not be empty').max(200, 'must be at most 200 characters')
const icon = z.string().trim().min(1, 'must not be empty').max(50, 'must be at most 50 characters')
const brightness = z.number().int('must be a whole number').min(0, 'must be from 0 to 100').max(100, 'must be from 0 to 100')

/** An overlay as stored: `until` is an ISO 8601 instant, or null to stay until cleared. */
export const overlaySchema = z.object({
  text,
  icon: icon.nullable(),
  until: z.iso.datetime().nullable(),
})

/**
 * A special day preview while it runs (architecture §7.1): a special day by
 * its id, or a scene by its id (shown through the first day that uses it).
 * `until` is an ISO 8601 instant; the server clears the preview then.
 */
export const previewSchema = z.union([
  z.strictObject({ special_day: z.string().min(1), until: z.iso.datetime() }),
  z.strictObject({ scene: z.string().min(1), until: z.iso.datetime() }),
])

/**
 * A camera on the wall (a doorbell ringing, say): the camera from the config,
 * copied in so the wall needs nothing else to draw it, and the instant it goes.
 * `restore_screen` is true when the camera turned the screen on, so the screen
 * goes off again with it.
 */
export const cameraStateSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string().min(1),
  kind: z.enum(CAMERA_KINDS),
  until: z.iso.datetime(),
  restore_screen: z.boolean().default(false),
})

/**
 * Photos shared to the wall (PR W.1): the photos in the order they play, the
 * one on show, when the hold ends (null: until someone changes the wall), the
 * view to go back to if the share moved the wall to the photo frame, and
 * whether the share turned the screen on (so its end turns it off again).
 */
export const sharedStateSchema = z.strictObject({
  photos: z.array(sharedPhotoIdSchema).min(1).max(MAX_SHARED_PHOTOS),
  index: z.number().int().min(0),
  until: z.iso.datetime().nullable(),
  restore_view: z.enum(VIEWS).nullable(),
  restore_screen: z.boolean(),
})

/**
 * The library schedule a display runs, and where it is in it
 * (docs/schedules-plan.md §2.4). The server's runner works the entry and step
 * out from the clock (shared/schedules.ts `scheduleAt`) and records them here;
 * the command handler keeps the pause and the "next step" anchor. Null when the
 * display runs no schedule.
 */
export const scheduleRunSchema = z.strictObject({
  /** The library schedule's id. */
  id: scheduleIdSchema,
  /** The id of the date override whose entry is in force (PR P.9), or null for the week's own entries or a gap. A run stored before P.9 has none. */
  override: z.string().nullable().default(null),
  /** The entry in force, by its index in the override's entries or the week's, or null in a gap between entries. */
  entry: z.number().int().min(0).nullable(),
  /** When the entry's window opened, or null in a gap. It tells one window of an entry from the next. */
  window_start: z.iso.datetime().nullable(),
  /** When the entry in force (or the gap) ends: its window's end, or the next window's start. Null with nothing ahead within the look-ahead. */
  entry_ends_at: z.iso.datetime().nullable(),
  /** What the entry in force does, or null in a gap. */
  kind: z.enum(['playlist', 'screen_off']).nullable(),
  /** The playlist step in force, by its index, or null. */
  step: z.number().int().min(0).nullable(),
  /** The step's photo feed while the step is on the wall (not paused), else null. §5.1 says what then decides. */
  photo_feed: photoFeedIdSchema.nullable(),
  /** The special day scene a scene step shows while it is on the wall (not paused), else null (PR P.10). The wall draws its takeover over the month, as Preview on wall does, without the badge. A run stored before P.10 has none. */
  scene: z.string().nullable().default(null),
  /** For a screen-off entry: whether presence may wake the screen during it. */
  wake_on_presence: z.boolean(),
  /** Where "next step" restarted this window's cycle from, or null. */
  anchor: z.strictObject({ window_start: z.iso.datetime(), at: z.iso.datetime() }).nullable(),
  /** The schedule changes nothing until this instant. Null with `paused_by` night means until the room is light again. */
  paused_until: z.iso.datetime().nullable(),
  /** Who paused it: someone changing the wall (`manual`, which also ends at the next entry), the night view of auto brightness (`night`), or null when it isn't paused. */
  paused_by: z.enum(['manual', 'night']).nullable(),
  /** Whether this window's screen-off turned the screen off, so its end turns it on again. */
  screen_off: z.boolean(),
})

/**
 * A scene that a schedule's step shows, as the server resolves it for the wall
 * (PR P.10): the scene's name, and the special days the wall shows while the
 * step is up, the same answer `GET /api/special-days/preview?scene=<id>` gives
 * (null if the scene has gone).
 */
export interface SceneLook {
  name: string
  special_days: SpecialDaysResolution | null
}

export const scheduleUntilSchema = z.strictObject({
  schedule: scheduleIdSchema,
  until: z.iso.datetime(),
})

export const displayStateSchema = z.object({
  view: z.enum(VIEWS).default('month'),
  /** The pinned month, or null to follow the current month. */
  month: monthKey.nullable().default(null),
  /** When the pinned month was last set, as an ISO 8601 instant. `month_return_minutes` counts from here. */
  month_set_at: z.iso.datetime().nullable().default(null),
  /** The first day of the pinned week, or null to follow the current week. */
  week: dateKey.nullable().default(null),
  /** When the pinned week was last set, as an ISO 8601 instant. `month_return_minutes` counts from here. */
  week_set_at: z.iso.datetime().nullable().default(null),
  /** The day the day grids and the agenda count from in place of today (a grid's `start` still applies to it), or null to follow today. */
  days: dateKey.nullable().default(null),
  /** When the pinned day was last set, as an ISO 8601 instant. `month_return_minutes` counts from here. */
  days_set_at: z.iso.datetime().nullable().default(null),
  screen: z.enum(SCREEN_STATES).default('on'),
  photo_source: z.enum(PHOTO_SOURCES).default('immich'),
  /** The last view that wasn't the photo frame: where `toggle_photo` goes back to. Kept by the command handler. */
  last_calendar_view: z.enum(RETURN_VIEWS).default('month'),
  brightness: brightness.default(100),
  /** Whether the presence policy may switch the screen. Home Assistant can turn it off. */
  auto_presence: z.boolean().default(true),
  /** Whether the brightness policy may act on the light level. */
  auto_brightness: z.boolean().default(true),
  overlay: overlaySchema.nullable().default(null),
  /** The special day or scene being previewed on the wall, or null. */
  preview: previewSchema.nullable().default(null),
  /** The camera feed shown over the view, or null. */
  camera: cameraStateSchema.nullable().default(null),
  /** The photos shared to the wall now, or null. */
  shared: sharedStateSchema.nullable().default(null),
  /** The layout the custom view shows. Sticky: it stays when the view changes away, so coming back to `custom` shows the same layout. */
  layout: layoutIdSchema.nullable().default(null),
  /** What the monitor is showing: the Pi's input (`wall`), something else such as one of its own apps or a cast (`other`), or null when nothing has said. Kept by the `monitor_input` command, from the Pi agent's `pi/screen/input`. */
  monitor_input: z.enum(MONITOR_INPUTS).nullable().default(null),
  /** The name of the monitor's app when the route reports one ("Netflix"). Nothing sets it until the Home Assistant route (PR C.1a), which watches the monitor; it only means something with `monitor_input` `other`, and is null otherwise. */
  monitor_app: z.string().min(1).max(60).nullable().default(null),
  /** The schedule the display runs and where it is in it, or null. A state stored before PR P.3 held a window of the older YAML schedules here, which reads as null. */
  schedule: scheduleRunSchema.nullable().catch(null).default(null),
  /** A schedule the display runs until an instant instead of its own (the remote's "until", PR P.9), or null. The server clears it when `until` passes, as it does the overlay. */
  schedule_until: scheduleUntilSchema.nullable().catch(null).default(null),
})

export type MonitorInput = (typeof MONITOR_INPUTS)[number]
export type Overlay = z.output<typeof overlaySchema>
export type Preview = z.output<typeof previewSchema>
export type CameraState = z.output<typeof cameraStateSchema>
export type SharedState = z.output<typeof sharedStateSchema>
export type ScheduleRun = z.output<typeof scheduleRunSchema>
export type ScheduleUntil = z.output<typeof scheduleUntilSchema>
export type DisplayState = z.output<typeof displayStateSchema>

// Strict objects, so a typo in a command is rejected instead of ignored.
export const commandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('set_view'), view: z.enum(VIEWS) }),
  z.strictObject({ type: z.literal('next_view') }),
  z.strictObject({ type: z.literal('set_month'), month: z.union([monthKey, z.enum(['current', 'prev', 'next'])], { error: 'must be a month like 2026-10, or current, prev or next' }) }),
  // A date in the wanted week (moved to the week's first day), or current, prev or next.
  z.strictObject({ type: z.literal('set_week'), week: z.union([dateKey, z.enum(['current', 'prev', 'next'])], { error: 'must be a date like 2026-10-26, or current, prev or next' }) }),
  // The day the day grids and the agenda count from, or current (today), prev or next. A step moves by `by`: a day unless it says a week or a month.
  z.strictObject({
    type: z.literal('set_days'),
    days: z.union([dateKey, z.enum(['current', 'prev', 'next'])], { error: 'must be a date like 2026-10-26, or current, prev or next' }),
    by: z.enum(DAYS_STEPS).optional(),
  }),
  z.strictObject({ type: z.literal('set_screen'), screen: z.enum(SCREEN_STATES) }),
  // Out of range is an error, not clamped: a slider that sends 120 has a bug worth seeing.
  z.strictObject({ type: z.literal('set_brightness'), brightness }),
  z.strictObject({ type: z.literal('set_photo_source'), photo_source: z.enum(PHOTO_SOURCES) }),
  z.strictObject({ type: z.literal('set_auto_presence'), auto_presence: z.boolean() }),
  z.strictObject({ type: z.literal('set_auto_brightness'), auto_brightness: z.boolean() }),
  // Puts a custom layout on the wall (PR 5.17). An id with no layout is refused by the control service.
  z.strictObject({ type: z.literal('set_layout'), layout: layoutIdSchema }),
  // Chooses the library schedule the display runs, or none with null (PR P.3). It is saved as the display's `schedule` preference. An id that is not in the library is refused by the control service.
  // With `until` (an ISO 8601 instant, in the future and at most 30 days ahead; PR P.9) it runs that schedule until then, as the state's `schedule_until`, and leaves the preference alone; afterwards the display goes back to its own. Without it, it clears any `schedule_until` too.
  z.strictObject({ type: z.literal('set_schedule'), schedule: scheduleIdSchema.nullable(), until: z.iso.datetime({ offset: true }).optional() })
    .refine(command => command.until === undefined || command.schedule !== null, { message: 'needs a schedule to run until then', path: ['until'] }),
  // Pauses the schedule for `minutes` (1 to 1440), or with null (the default) until the next entry. A pause always ends at the next entry.
  z.strictObject({
    type: z.literal('pause_schedule'),
    minutes: z.number().int('must be a whole number').min(1, 'must be from 1 to 1440').max(1440, 'must be from 1 to 1440').nullable().default(null),
  }),
  // Ends a pause: the wall goes to the step that is due now.
  z.strictObject({ type: z.literal('resume_schedule') }),
  // Moves the playlist on to its next step now, and ends a pause. Nothing happens without a playlist of two or more steps in force.
  z.strictObject({ type: z.literal('next_step') }),
  z.strictObject({
    type: z.literal('set_overlay'),
    // null clears the overlay.
    overlay: z.strictObject({
      text,
      icon: icon.optional(),
      /** Seconds until the overlay goes away. Left out, it stays until cleared. */
      ttl: z.number().int('must be a whole number').min(1, 'must be at least 1 second').max(MAX_OVERLAY_TTL_SECONDS, 'must be at most 604800 seconds (a week)').optional(),
    }).nullable(),
  }),
  // Shows a camera from the config's `cameras` over the view for `seconds`, or with `camera: null` takes it down. An id the config doesn't have is refused by the control service.
  // `wake` (on unless set to false) turns the screen on if it is off, and off again when the camera goes.
  z.strictObject({
    type: z.literal('set_camera'),
    camera: z.string().trim().min(1, 'must not be empty').nullable(),
    seconds: z.number()
      .int('must be a whole number')
      .min(MIN_CAMERA_SECONDS, `must be from ${MIN_CAMERA_SECONDS} to ${MAX_CAMERA_SECONDS}`)
      .max(MAX_CAMERA_SECONDS, `must be from ${MIN_CAMERA_SECONDS} to ${MAX_CAMERA_SECONDS}`)
      .default(DEFAULT_CAMERA_SECONDS),
    wake: z.boolean().default(true),
  }),
  // Switches the Pi agent's camera (the one that senses presence) on or off, by `pi/camera/set`. Nothing in the display's state changes. Not to be confused with `set_camera`, which shows a camera feed over the view.
  z.strictObject({ type: z.literal('set_presence_camera'), on: z.boolean() }),
  // Switches the Pi's own screen between the kiosk (`kiosk`) and a command-line login on tty1 (`console`), by `pi/kiosk/set`: the Pi agent hands it to the kiosk's control on the Pi. Nothing in the display's state changes.
  z.strictObject({ type: z.literal('set_kiosk'), mode: z.enum(['console', 'kiosk'], { error: 'must be console or kiosk' }) }),
  // Switches the monitor back to the Pi's input (the wall), after a cast or one of the monitor's own apps. Nothing in the display's state changes; the MQTT bridge sends it to the Pi agent as `WALL` on `pi/screen/set`.
  z.strictObject({ type: z.literal('show_wall') }),
  z.strictObject({ type: z.literal('photo_next') }),
  // The photo frame if it isn't on, otherwise the view it replaced (`last_calendar_view`). The button's double press, not an MQTT topic.
  z.strictObject({ type: z.literal('toggle_photo') }),
  z.strictObject({ type: z.literal('refresh') }),
  // Makes the wall's browser load the page again from the server, past every cache, so it picks up a new version of the app. Nothing in the display's state changes; the server sends it down the display's socket, so a wall that isn't connected can't take it.
  z.strictObject({ type: z.literal('reload') }),
  // Puts shared photos (by id, in order) on the wall for `minutes`, or with `minutes: null` until someone changes the wall; left out, the config's `share.hold_minutes`. The time is stretched so every photo gets the photo interval. `wake` (on unless set to false) turns a screen that is off on, and off again when the share ends. An id that isn't a stored shared photo is refused by the control service.
  z.strictObject({
    type: z.literal('show_shared'),
    photos: z.array(sharedPhotoIdSchema).min(1).max(MAX_SHARED_PHOTOS),
    minutes: z.number()
      .int('must be a whole number')
      .min(MIN_SHARE_MINUTES, `must be from ${MIN_SHARE_MINUTES} to ${MAX_SHARE_MINUTES}`)
      .max(MAX_SHARE_MINUTES, `must be from ${MIN_SHARE_MINUTES} to ${MAX_SHARE_MINUTES}`)
      .nullable()
      .optional(),
    wake: z.boolean().default(true),
  }),
  // Ends a share now, as if its time were up. Nothing happens when there isn't one.
  z.strictObject({ type: z.literal('end_shared') }),
  // Shows a special day (`id`) or a scene (`scene`) on the wall for `seconds`, as if today were that day (architecture §6.5).
  z.strictObject({
    type: z.literal('preview_special_day'),
    id: z.string().trim().min(1, 'must not be empty').optional(),
    scene: z.string().trim().min(1, 'must not be empty').optional(),
    seconds: z.number()
      .int('must be a whole number')
      .min(MIN_PREVIEW_SECONDS, `must be from ${MIN_PREVIEW_SECONDS} to ${MAX_PREVIEW_SECONDS}`)
      .max(MAX_PREVIEW_SECONDS, `must be from ${MIN_PREVIEW_SECONDS} to ${MAX_PREVIEW_SECONDS}`)
      .default(DEFAULT_PREVIEW_SECONDS),
  }).refine(command => (command.id === undefined) !== (command.scene === undefined), { message: 'needs exactly one of id and scene' }),
], { error: 'must be set_view, next_view, set_month, set_week, set_days, set_screen, set_brightness, set_photo_source, set_auto_presence, set_auto_brightness, set_schedule, pause_schedule, resume_schedule, next_step, set_layout, set_overlay, set_camera, set_presence_camera, set_kiosk, show_wall, photo_next, toggle_photo, refresh, reload, show_shared, end_shared or preview_special_day' })

export type Command = z.output<typeof commandSchema>
/** A command as it is sent, before the schema fills in the defaults (`set_camera`'s `seconds` and `wake`, say). */
export type CommandInput = z.input<typeof commandSchema>
export type CommandType = Command['type']

/** The hours of the day the week view draws in full, `from` inclusive to `to` exclusive. Whole hours, 0 to 24. */
export interface WeekHours {
  from: number
  to: number
}

/** The week view's hours when config does not say, and what the client uses for settings cached before `week_hours` existed. */
export const DEFAULT_WEEK_HOURS: WeekHours = { from: 7, to: 21 }

/**
 * Where the week by part of day view (`week_parts`, PR 5.16) splits a day:
 * morning is from midnight to `afternoon`, afternoon to `evening`, and evening
 * to midnight. Whole hours, `1 <= afternoon < evening <= 23`.
 */
export interface DayParts {
  afternoon: number
  evening: number
}

/** The day parts when config does not say, and what the client uses for settings cached before `day_parts` existed. */
export const DEFAULT_DAY_PARTS: DayParts = { afternoon: 12, evening: 17 }

/** The views with a "weather next to each date" switch of their own (`weather_on_dates`). The week and photo view follows `week`. The day grid is only ever a pane of a custom layout, where the pane's option decides. */
export const WEATHER_ON_DATES_VIEWS = ['month', 'week', 'week_parts', 'agenda'] as const
export type WeatherOnDatesView = (typeof WEATHER_ON_DATES_VIEWS)[number]

/**
 * Whether each view draws the day's forecast next to its dates: the month's
 * day cells, the week's column headings, the week by part of day's row heads
 * and the agenda's day headings. Off leaves the dates plain. The rest of a
 * view's weather (the month's side panel) is not touched by it.
 */
export type WeatherOnDates = Record<WeatherOnDatesView, boolean>

/** Weather on dates when config does not say, and what the client uses for settings cached before `weather_on_dates` existed. */
export const DEFAULT_WEATHER_ON_DATES: WeatherOnDates = { month: true, week: true, week_parts: true, agenda: true }

/**
 * A display's settings: what `GET /api/displays` returns, and what the page
 * needs that the state does not hold. They come from config, with any changes
 * saved on the settings page's Displays tab on top (PR 5.6), and the server
 * sends them again as `settings.updated` when those change. `timezone` is the
 * config's top-level time zone, which the wall shows its times in. No secrets.
 */
export const displaySettingsSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  theme: z.enum(THEMES),
  /** The font of the wall's highlights: titles, clocks, greetings and the tiles' values. The client takes settings cached before it existed as `DEFAULT_HIGHLIGHT_FONT`. */
  highlight_font: z.enum(WALL_FONTS),
  /** The style the wall is drawn in (PR 5.7a). The client takes settings cached before it existed as Soft. */
  style: z.enum(STYLES),
  /** The style of every view, with the display's per-view choices resolved by the server. Cached settings without it are `ALL_SOFT`. */
  styles: z.object({ month: z.enum(STYLES), week: z.enum(STYLES), week_parts: z.enum(STYLES), agenda: z.enum(STYLES), days: z.enum(STYLES), today: z.enum(STYLES), stars: z.enum(STYLES) }),
  week_start: z.enum(['monday', 'sunday']),
  timezone: z.string().min(1),
  /** Whether the wall shifts its content in a slow orbit and moves the photo frame's pill between corners, against burn-in (PR 5.3). */
  burn_in: z.boolean(),
  /** Whether the wall has slow ambient motion (the photo frame's pan and zoom). The client takes settings cached before it existed as `off`. */
  motion: z.enum(MOTIONS),
  /** Whether a takeover's art is drawn behind the view or over it. The client takes settings cached before it existed as `behind`. */
  takeover_art: z.enum(TAKEOVER_ART_PLACES),
  /** What the night view shows under its clock. */
  night_text: z.enum(NIGHT_TEXTS),
  /** Which way up the wall is laid out (PR 5.10). The client takes settings cached before it existed as `auto`. */
  orientation: z.enum(ORIENTATIONS),
  /** The hours the week view draws in full; earlier and later hours are folded into a band. */
  week_hours: z.object({ from: z.number().int().min(0).max(23), to: z.number().int().min(1).max(24) }),
  /** Where the week by part of day view splits a day (PR 5.16). The client takes settings cached before it existed as `DEFAULT_DAY_PARTS`. */
  day_parts: z.object({ afternoon: z.number().int().min(1).max(22), evening: z.number().int().min(2).max(23) }),
  /** Which views draw the forecast next to their dates. The client takes settings cached before it existed as `DEFAULT_WEATHER_ON_DATES`. */
  weather_on_dates: z.object({ month: z.boolean(), week: z.boolean(), week_parts: z.boolean(), agenda: z.boolean() }),
  /** The full-screen animation the wall plays while the weather is each condition; a condition left out plays none. The client takes settings cached before it existed as none at all. */
  weather_animations: weatherAnimationsSchema,
  /** The forecast's wind is drawn when it is above this, in `wind_unit`; null never draws it. The client takes settings cached before it existed as null. */
  wind_above: z.number().min(0).max(200).nullable(),
  /** The unit the wind is shown in, or null for the one Home Assistant gives it in. The client takes settings cached before it existed as null. */
  wind_unit: z.enum(WIND_UNITS).nullable(),
  /** Whether the views show an event's location under its title where there is room. The client takes settings cached before it existed as on. */
  show_locations: z.boolean(),
  /**
   * The photo sources the server has set up, in the order a display falls back
   * to them (Immich, Google, folder). Empty with no `photos` block. The remote
   * disables the others. The same for every display.
   */
  photo_sources: z.array(z.enum(PHOTO_SOURCES)),
  /**
   * The cameras in the config's `cameras`, in config order, so the remote can
   * offer to show each one. By id and name only: a camera's address can hold
   * credentials. Empty with none. The same for every display.
   */
  cameras: z.array(z.object({ id: z.string().min(1), name: z.string().min(1) })),
  /**
   * Sharing from a phone (PR W.2): whether it is on (`share.enabled`, which
   * also decides if the remote's manifest takes shares) and the hold the share
   * sheet starts with (`share.hold_minutes`). The same for every display. Only
   * the remote reads it, and it loads settings fresh, but the wall's cache is
   * not parsed against this schema, so an entry from before it existed stays valid.
   */
  share: z.object({ enabled: z.boolean(), hold_minutes: z.number().int().min(MIN_SHARE_MINUTES).max(MAX_SHARE_MINUTES) }),
})

export type DisplaySettings = z.output<typeof displaySettingsSchema>

/** What the server sends down a socket. */
export type ServerMessage =
  | { type: 'state.updated', display_id: string, state: DisplayState }
  | { type: 'events.updated', calendar_ids: string[] }
  | { type: 'photo.next', display_id: string }
  /** To the display's wall sockets (not its remotes) when someone asks for a hard reload: the page clears its caches and loads itself again. */
  | { type: 'display.reload', display_id: string }
  /** To every socket when the weather changes, and to a new socket on connect. Null when there is none (no weather entity, or no successful fetch yet). */
  | { type: 'weather.updated', weather: WeatherSnapshot | null }
  /** To every socket when the special days change or the date does, and to a new socket on connect. Null only before the special days service has started. */
  | { type: 'special_days.updated', special_days: SpecialDaysResolution | null }
  /** To every socket when the next alarm changes, and to a new socket on connect. Null when there is none (no `alarm` block, no alarm set, or no successful fetch yet). */
  | { type: 'alarm.updated', alarm: NextAlarm }
  /** To a display's sockets when its timers change (a timer started, paused, ended or cancelled in Home Assistant), and to a new socket on connect. Only the timers of sources that show on that display. Empty with no `timers` block. */
  | { type: 'timers.updated', display_id: string, timers: WallTimer[] }
  /** To a display's sockets when one of its tiles' readings changes (issue 73), and to a new socket on connect. Only the tiles that show on that display, and the readings of the entities they read. No tiles with no `tiles` block. */
  | { type: 'tiles.updated', display_id: string, tiles: WallTiles }
  /** To the display's sockets when its settings change on the settings page (PR 5.6), and to a new socket on connect. The whole of them, as `GET /api/displays` has them. */
  | { type: 'settings.updated', display_id: string, settings: DisplaySettings }
  /** To the display's sockets, wall and remote, when it is removed on the settings page (issue 207), just before the server closes them. The page then shows that the display is unknown, and stops reconnecting. */
  | { type: 'display.removed', display_id: string }
  /** To every socket when the custom layouts change (PR 5.17), and to a new socket on connect. The whole library, by name. */
  | { type: 'layouts.updated', layouts: CustomLayout[] }
  /** To every socket when the schedules change (PR P.2). The whole library, by name. */
  | { type: 'schedules.updated', schedules: Schedule[], /** The dates (`YYYY-MM-DD`) each special-day override covers, by schedule id and then override id (PR P.9). Re-sent when the special days change and after midnight. Left out by a server from before P.9. */ override_days?: Record<string, Record<string, string[]>>, /** Every scene a step of the library shows, by scene id (PR P.10): what the wall draws for a scene step, so it can offline too. Re-sent when the special days or scenes change and after midnight. Left out by a server from before P.10. */ scene_looks?: Record<string, SceneLook> }
  /** To every socket when the star chart changes (PR 5.20), and to a new socket on connect. The whole chart, as `GET /api/stars` has it. */
  | { type: 'stars.updated', stars: StarChart }

// Months, as `YYYY-MM` keys. Done with `Intl` and arithmetic, never the
// process's time zone. A month's index is year * 12 + (month - 1).

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', { timeZone, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: 'numeric' })
    formatters.set(timeZone, formatter)
  }
  return formatter
}

function monthIndex(key: MonthKey): number {
  return Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1
}

function monthFromIndex(index: number): MonthKey {
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}`
}

/** The month it is at `now` on a wall in `timeZone`. */
export function currentMonth(now: Date, timeZone: string): MonthKey {
  const fields: Record<string, number> = {}
  for (const part of formatterFor(timeZone).formatToParts(now)) {
    if (part.type !== 'literal') fields[part.type] = Number(part.value)
  }
  return monthFromIndex(fields.year! * 12 + fields.month! - 1)
}

/** The month `count` months after `key` (before it, if negative). */
export function addMonths(key: MonthKey, count: number): MonthKey {
  return monthFromIndex(monthIndex(key) + count)
}

/** How many months `to` is after `from` (negative if it is before). */
export function monthDiff(from: MonthKey, to: MonthKey): number {
  return monthIndex(to) - monthIndex(from)
}

// Weeks, as the date of their first day. The first day depends on the
// display's `week_start`, so every helper takes it. Dates only, no times, so
// the process's time zone never matters.

/** The first day of the week `date` is in. */
export function firstDayOfWeek(date: string, weekStart: 'monday' | 'sunday'): WeekKey {
  return addDays(date, -((dayOfWeek(date) - (weekStart === 'monday' ? 1 : 0) + 7) % 7))
}

/** The week it is at `now` on a wall in `timeZone`. */
export function currentWeek(now: Date, timeZone: string, weekStart: 'monday' | 'sunday'): WeekKey {
  return firstDayOfWeek(todayIn(now, timeZone), weekStart)
}

/** The week `count` weeks after `key` (before it, if negative). */
export function addWeeks(key: WeekKey, count: number): WeekKey {
  return addDays(key, count * 7)
}

/** How many days `to` is after `from` (negative if it is before). */
export function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (24 * 60 * 60 * 1000))
}

/** `date` moved by `count` months, on the same day of the month, or the month's last day when it is shorter (31 Jan and a month is 28 or 29 Feb). */
export function addMonthsToDate(date: string, count: number): string {
  const month = addMonths(date.slice(0, 7), count)
  const last = addDays(`${addMonths(month, 1)}-01`, -1)
  const day = `${month}-${date.slice(8, 10)}`
  return day > last ? last : day
}

/**
 * The `nth` week of `month` (from 1), or its last when it has fewer. A week
 * belongs to the month its middle day is in, so every week is in exactly one month.
 */
export function weekOfMonth(month: MonthKey, nth: number, weekStart: 'monday' | 'sunday'): WeekKey {
  const first = `${month}-01`
  const start = firstDayOfWeek(first, weekStart)
  const firstWeek = addDays(start, 3) >= first ? start : addWeeks(start, 1)
  const week = addWeeks(firstWeek, nth - 1)
  return addDays(week, 3).slice(0, 7) > month ? addWeeks(week, -1) : week
}

/** The week `count` months after `key`: the same week of that month (its second, say), so a step always reaches the next month. */
export function addMonthsToWeek(key: WeekKey, count: number, weekStart: 'monday' | 'sunday'): WeekKey {
  const middle = addDays(key, 3)
  return weekOfMonth(addMonths(middle.slice(0, 7), count), Math.ceil(Number(middle.slice(8)) / 7), weekStart)
}

/** How many weeks `to` is after `from` (negative if it is before). Both are first days of weeks. */
export function weekDiff(from: WeekKey, to: WeekKey): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (7 * 24 * 60 * 60 * 1000))
}
