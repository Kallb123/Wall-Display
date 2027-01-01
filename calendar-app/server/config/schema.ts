import { z } from 'zod'
import { EVENT_COLOUR_MESSAGE, EVENT_COLOUR_PATTERN } from '../../shared/event-colour'
import { isSingleEmoji } from '../../shared/emoji'
import { CAMERA_KINDS, layoutIdSchema, MOTIONS, NIGHT_TEXTS, ORIENTATIONS, PHOTO_SOURCES, scheduleIdSchema, TAKEOVER_ART_PLACES, VIEWS } from '../../shared/display'
import type { CameraKind } from '../../shared/display'
import { DEFAULT_HIGHLIGHT_FONT, WALL_FONTS } from '../../shared/fonts'
import { photoFeedIdSchema } from '../../shared/photos'
import { DEFAULT_SHARE_VIDEO_SECONDS } from '../../shared/sharing'
import { weatherAnimationsSchema } from '../../shared/animations'
import { WIND_UNITS } from '../../shared/weather'
import { CASINGS, CASING_MESSAGE } from '../../shared/casing'
import { STYLES } from '../../shared/styles'
import { triggerSchema } from '../../shared/triggers'
import type { TriggerWhenInput } from '../../shared/triggers'
import { premadeById, PREMADE_LAYOUTS } from '../../shared/premade-layouts'
import { WEEKDAYS } from '../../shared/schedule-windows'
import type { Weekday } from '../../shared/schedule-windows'
import { isSourceName, photoFeedIdsOf, resolveImmich } from '../photos/feeds'

// The shape of config.yaml. Keys stay snake_case, as written in the YAML.
// Pure: no file access. The one environment-specific part is where a relative
// `file:` URL starts from, so the schema is built by a function.

const slug = z.string().regex(
  /^[a-z0-9][a-z0-9-]*$/,
  'must be lowercase letters, digits and hyphens, starting with a letter or digit',
)

const text = z.string().trim().min(1, 'must not be empty')

const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour like "#C67139" (quote it, as # starts a YAML comment)')

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a 24-hour time like "22:30" (quote it)')

const httpUrl = z.string().check((ctx) => {
  if (!isHttpUrl(ctx.value)) {
    ctx.issues.push({ code: 'custom', message: 'must be an http:// or https:// URL', input: ctx.value, continue: true })
  }
})

export const timezoneSchema = z.string().check((ctx) => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: ctx.value })
  } catch {
    ctx.issues.push({ code: 'custom', message: 'must be an IANA time zone such as "Europe/London"', input: ctx.value, continue: true })
  }
})

// Matches case-insensitively, as person detection does. The reason is
// reported without the pattern, which V8 repeats in its message.
const rulePattern = z.string().min(1, 'must not be empty').check((ctx) => {
  try {
    new RegExp(ctx.value, 'i')
  } catch (error) {
    const reason = error instanceof Error
      ? error.message.replace(/^Invalid regular expression: \/[\s\S]*\/[a-z]*: /, '')
      : 'cannot be compiled'
    ctx.issues.push({ code: 'custom', message: `invalid regular expression: ${reason}`, input: ctx.value, continue: true })
  }
})

// The broker's address. Credentials go in `username` and `password`, never in
// the URL, so nothing secret reaches a log line that prints the address.
const mqttUrl = z.string().check((ctx) => {
  const problem = mqttUrlProblem(ctx.value)
  if (problem) ctx.issues.push({ code: 'custom', message: problem, input: ctx.value, continue: true })
})

function mqttUrlProblem(value: string): string | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return 'must be an mqtt:// or mqtts:// URL such as mqtt://mosquitto:1883'
  }
  if (url.protocol !== 'mqtt:' && url.protocol !== 'mqtts:') return 'must be an mqtt:// or mqtts:// URL such as mqtt://mosquitto:1883'
  if (url.hostname === '') return 'must include the broker\'s host name, as in mqtt://mosquitto:1883'
  if (url.username !== '' || url.password !== '') return 'must not contain a username or password (use the username and password settings instead)'
  if ((url.pathname !== '' && url.pathname !== '/') || url.search !== '' || url.hash !== '') return 'must be just the broker\'s host and optional port, with no path'
  return undefined
}

/** The background of whole events: a colour, or none at all. */
const eventColour = z.string().regex(EVENT_COLOUR_PATTERN, EVENT_COLOUR_MESSAGE)

export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

// The fields of a person that can also be changed on the settings page (their
// tint and the letter in their circle), without `optional`. The page checks a
// saved change with these same schemas, so the rules and messages are the config's.
export const personFields = {
  name: text,
  aliases: z.array(text),
  colour,
  initial: z.string().refine(value => [...value].length === 1, 'must be a single character'),
}

/** An id: what people, groups and calendars are known by, chosen when one is added and never changed. */
export const idField = slug

const person = z.strictObject({
  id: slug,
  name: personFields.name,
  colour: personFields.colour,
  initial: personFields.initial.optional(),
  aliases: personFields.aliases.default([]),
}).transform(value => ({
  ...value,
  initial: value.initial ?? [...value.name][0]!.toUpperCase(),
}))

// A named set of people ("the kids"). An event for the group is for each member.
// The fields are shared with the settings page's group body.
export const groupFields = {
  name: text,
  aliases: z.array(text),
  people: z.array(text).min(1, 'must list at least one person id'),
}

const group = z.strictObject({
  id: slug,
  name: groupFields.name,
  aliases: groupFields.aliases.default([]),
  people: groupFields.people,
})

/** The days a schedule rule's window, or a calendar rule's event, can start on, Monday first. A rule's `days` is normalised to these. */
export { WEEKDAYS } from '../../shared/schedule-windows'
export type { Weekday } from '../../shared/schedule-windows'

const DAY_SETS: Record<'every_day' | 'weekdays' | 'weekends', Weekday[]> = {
  every_day: [...WEEKDAYS],
  weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  weekends: ['sat', 'sun'],
}

// `every_day`, `weekdays`, `weekends`, or a list of day names. Always comes out as a list in week order with no repeats.
const days = z.union([
  z.enum(['every_day', 'weekdays', 'weekends']).transform(value => DAY_SETS[value]),
  z.array(z.enum(WEEKDAYS, { error: 'must be mon, tue, wed, thu, fri, sat or sun' })).min(1, 'must list at least one day'),
], { error: 'must be every_day, weekdays, weekends, or a list of days such as [mon, wed, fri]' })
  .transform(list => WEEKDAYS.filter(day => list.includes(day)))

const emoji = z.string().check((ctx) => {
  if (!isSingleEmoji(ctx.value)) {
    ctx.issues.push({ code: 'custom', message: 'must be a single emoji like "🍽️" (quote it)', input: ctx.value, continue: true })
  }
})

/** How a title is written on the wall (shared/casing.ts). */
const casing = z.enum(CASINGS, { error: CASING_MESSAGE })

// A rule gives matching events people, an icon, a casing, or a mix of them. It matches on the
// event's text (`match`), on when it starts (`from` and `to`, `days`), or on
// both, so a meal calendar can tell lunch from dinner when the titles are
// only the dishes. `from` and `to` are wall-clock times in the config's time
// zone: a timed event matches if it starts at or after `from` and before `to`
// (`from` after `to` runs past midnight). All-day events have no start time,
// so a rule with `from` and `to` never matches them. `days` is the day the
// event starts, and left out means any day.
export const calendarRule = z.strictObject({
  match: rulePattern.optional(),
  people: z.array(text).min(1, 'must list at least one person or group id (or leave people out of a rule that only sets an icon or a casing)').default([]),
  icon: emoji.optional(),
  casing: casing.optional(),
  from: time.optional(),
  to: time.optional(),
  days: days.optional(),
}).superRefine((value, ctx) => {
  const issue = (message: string, path: string[] = []) => ctx.addIssue({ code: 'custom', message, path })
  if (value.people.length === 0 && value.icon === undefined && value.casing === undefined) issue('must set people, an icon, a casing, or a mix of them')
  if (value.from !== undefined && value.to === undefined) issue('is missing: a rule with from needs to as well', ['to'])
  if (value.to !== undefined && value.from === undefined) issue('is missing: a rule with to needs from as well', ['from'])
  if (value.from !== undefined && value.from === value.to) issue('from and to must differ (leave both out to match at any time)', ['to'])
  if (value.match === undefined && value.from === undefined && value.to === undefined && value.days === undefined) {
    issue('must set match, a time (from and to), days, or a mix of them')
  }
})

/** The fields of a calendar's source that the settings page's calendar body shares with the config. */
export const calendarSourceFields = {
  pollSeconds: z.number().int().min(30),
  entityId: z.string().regex(/^calendar\.\w+$/, 'must be a calendar entity id like "calendar.bin_collection"'),
}

const icsSource = (baseDir: string) => z.strictObject({
  type: z.literal('ics'),
  url: icsUrl(baseDir),
  poll_seconds: calendarSourceFields.pollSeconds.default(120),
})

const homeassistantSource = z.strictObject({
  type: z.literal('homeassistant'),
  entity_id: calendarSourceFields.entityId,
  poll_seconds: calendarSourceFields.pollSeconds.default(300),
})

/** The fields of a calendar that are not its id, its rules or its source, shared with the settings page's calendar body. */
export const calendarFields = {
  name: text,
  person: text,
  icon: emoji,
  colour: eventColour,
  casing,
  detect_people: z.union([z.boolean(), z.literal('anywhere')], { error: 'must be true, false or "anywhere"' }),
  detect_in: z.array(z.enum(['title', 'description'])).min(1, 'must list "title", "description" or both'),
  strip_names: z.boolean(),
}

const calendar = (baseDir: string) => z.strictObject({
  id: slug,
  name: calendarFields.name.optional(),
  person: calendarFields.person,
  icon: calendarFields.icon.optional(),
  colour: calendarFields.colour.optional(),
  casing: calendarFields.casing.optional(),
  detect_people: calendarFields.detect_people.default(true),
  detect_in: calendarFields.detect_in.default(['title', 'description']),
  strip_names: calendarFields.strip_names.default(false),
  rules: z.array(calendarRule).default([]),
  source: z.discriminatedUnion('type', [icsSource(baseDir), homeassistantSource], { error: 'type must be "ics" or "homeassistant"' }),
})

// An event style restyles the events of every calendar whose text matches: a
// colour (or transparent) for the whole event in place of its people's or calendar's, an emoji in place of its
// calendar's or rule's icon, a casing in place of its calendar's or rule's, or a mix of them.
// Styles are tried in order. The first matching one with a colour gives the colour, the first
// with an icon the emoji, and the first with a casing the casing.
export const eventStyle = z.strictObject({
  match: rulePattern,
  match_in: calendarFields.detect_in.default(['title']),
  colour: eventColour.optional(),
  icon: emoji.optional(),
  casing: casing.optional(),
}).superRefine((value, ctx) => {
  if (value.colour === undefined && value.icon === undefined && value.casing === undefined) ctx.addIssue({ code: 'custom', message: 'must set a colour, an icon, a casing, or a mix of them' })
})

/** A kind of bin: the events of any calendar whose text matches are its collection days. */
export const binType = z.strictObject({
  name: text,
  match: rulePattern,
  match_in: calendarFields.detect_in.default(['title']),
  colour,
  /** A letter on the bin, to tell apart two of one colour. Left out, none. */
  initial: personFields.initial.optional(),
})

/** When the wall starts to say that tomorrow's bins go out tonight; null for never. */
export const binRemindFrom = time.nullable()

// Bin days: the matching events leave every list of events, and are drawn as a
// bin in its own colour beside the day's number instead.
const bins = z.strictObject({
  remind_from: binRemindFrom.default('18:00'),
  types: z.array(binType).default([]),
})

// One window of a built-in schedule (PR 5.4): the wall shows `view` from `from` until `to`, in the config's time zone,
// on the days listed (the custom view needs the `layout` it shows). A window with `from` after `to` runs past midnight, and `days` names the day it starts.
const scheduleRule = z.strictObject({
  view: z.enum(VIEWS, { error: `must be one of ${VIEWS.join(', ')}` }),
  /** The id of the custom layout (PR 5.17) when `view` is custom. The layouts live in the database, so whether it exists is checked when the window starts. */
  layout: layoutIdSchema.optional(),
  /** The photo feed shown while the window is in charge (a source such as unsplash, or a `photos.feeds` id). Left out, the display's own. */
  photo_feed: photoFeedIdSchema.optional(),
  from: time,
  to: time,
  days: days.default([...WEEKDAYS]),
}).refine(value => value.from !== value.to, {
  message: 'from and to must differ (a window from a time to the same time would be all day or never)',
  path: ['to'],
})

// A named set of rules that Home Assistant can turn off as one (a switch per schedule).
const schedule = z.strictObject({
  id: scheduleIdSchema,
  /** What Home Assistant calls the schedule's switch. Left out, the id. */
  name: text.optional(),
  rules: z.array(scheduleRule).min(1, 'must have at least one rule'),
}).transform(value => ({ ...value, name: value.name ?? value.id }))

// A camera the wall can show over its view (a doorbell, say), by the address of
// a feed the wall's browser loads itself, such as one from go2rtc. `kind` says
// how to show it; left as `auto` it is read from the address (see
// `cameraKindFor`). The address goes to the displays, so it must be one the
// wall can reach, and should hold no password.
export const cameraFields = {
  id: slug,
  name: text.optional(),
  url: httpUrl,
  kind: z.enum(['auto', ...CAMERA_KINDS], { error: `must be auto, ${CAMERA_KINDS.join(', ')}` }),
}

const camera = z.strictObject({ ...cameraFields, kind: cameraFields.kind.default('auto') }).transform(value => ({
  id: value.id,
  name: value.name ?? value.id,
  url: value.url,
  kind: value.kind === 'auto' ? cameraKindFor(value.url) : value.kind,
}))

/**
 * How to show a feed, read from its address: go2rtc's `stream.mp4` (or any
 * `.mp4` or `.webm`) is a video, `stream.mjpeg` and `frame.jpeg` (or any
 * picture) are an image, and anything else, go2rtc's `stream.html` included,
 * is a page in a frame.
 */
export function cameraKindFor(url: string): CameraKind {
  let path: string
  try {
    path = new URL(url).pathname.toLowerCase()
  } catch {
    return 'page'
  }
  if (/\.(mp4|webm)$/.test(path)) return 'video'
  if (/\.(mjpeg|mjpg|jpe?g|png|webp|gif)$/.test(path)) return 'image'
  return 'page'
}

export type TriggerWhen =
  | { kind: 'state', entity_ids: string[], from: string[] | null, to: string[] | null }
  | { kind: 'event', event_type: string, event_data: Record<string, unknown> | null }

/** `when` as the triggers service reads it: a state change or an event. */
function triggerWhenOf(value: TriggerWhenInput): TriggerWhen {
  return value.entity_id !== undefined
    ? { kind: 'state', entity_ids: value.entity_id, from: value.from ?? null, to: value.to ?? null }
    : { kind: 'event', event_type: value.event_type!, event_data: value.event_data ?? null }
}

// Something in Home Assistant that the wall acts on (a doorbell ringing): when
// it happens, each of `actions`, which are the commands `POST /api/displays/:id/commands`
// takes, is applied to each display in `displays` (every display if left out).
// Its shape as written is shared (shared/triggers.ts), as the Home Assistant tab checks it too.
const trigger = triggerSchema.transform(value => ({ ...value, when: triggerWhenOf(value.when) }))

// The fields of a display that can also be changed on the settings page (PR 5.6),
// without their defaults. The page checks a saved change with these same
// schemas, so the ranges and messages are the config's.
export const displayFields = {
  theme: z.enum(['light', 'dark']),
  /** The font of the wall's highlights: titles, clocks, greetings and the tiles' values. */
  highlight_font: z.enum(WALL_FONTS),
  /** The style every view is drawn in (PR 5.7a): Soft, or Classic's ruled rows and dots. */
  style: z.enum(STYLES),
  /** A style for single views, which each follow `style` when left out. */
  styles: z.strictObject({
    month: z.enum(STYLES).optional(),
    week: z.enum(STYLES).optional(),
    week_parts: z.enum(STYLES).optional(),
    agenda: z.enum(STYLES).optional(),
    days: z.enum(STYLES).optional(),
    today: z.enum(STYLES).optional(),
    stars: z.enum(STYLES).optional(),
  }),
  month_return_minutes: z.number().int().min(1).max(1440),
  week_start: z.enum(['monday', 'sunday']),
  /** Shift the content in a slow orbit and move the photo frame's pill between corners, against burn-in (PR 5.3). */
  burn_in: z.boolean(),
  /** Slow ambient motion on the wall (the photo frame's pan and zoom): `off` or `subtle`. */
  motion: z.enum(MOTIONS),
  /** Where a special day's takeover art is drawn: `behind` the view, `over` it, or `over_in_portrait` (over on the portrait stage only). */
  takeover_art: z.enum(TAKEOVER_ART_PLACES),
  /** What the night view shows under its clock (PR 5.2). `next_alarm` needs the top-level `alarm` block. */
  night_text: z.enum(NIGHT_TEXTS),
  /**
   * Which way up the display is laid out (PR 5.10): `auto` follows the shape of
   * the window (portrait when it is taller than it is wide), the others fix it.
   * `?orientation=` on the display's URL overrides this for one device.
   */
  orientation: z.enum(ORIENTATIONS),
  /**
   * The schedule from the library the display runs (schedules plan, PR P.2), by
   * id, or null for none. The library is in the database, so whether it exists
   * is checked when the settings page saves it, not here.
   */
  schedule: scheduleIdSchema.nullable(),
  /** Minutes a view chosen by hand holds the wall before the schedule picks up again, 1 to 1440. */
  resume_after_minutes: z.number().int('must be a whole number').min(1, 'must be from 1 to 1440').max(1440, 'must be from 1 to 1440'),
  /**
   * The hours the week view draws in full, `from` to `to` (PR 5.1). The hours
   * before `from` and from `to` on are folded into a thin band at the top and
   * bottom of each day, so a quiet night does not use up the screen. Whole
   * hours only: `from` is 0 to 23 and `to` is 1 to 24 (24 is midnight at the end of the day).
   */
  week_hours: z.strictObject({
    from: z.number().int('must be a whole number').min(0, 'must be from 0 to 23').max(23, 'must be from 0 to 23'),
    to: z.number().int('must be a whole number').min(1, 'must be from 1 to 24').max(24, 'must be from 1 to 24'),
  }).refine(hours => hours.from < hours.to, { message: 'week_hours.from must be before week_hours.to' }),
  /**
   * Where the week by part of day view splits a day (PR 5.16): morning is from
   * midnight to `afternoon`, afternoon to `evening`, evening to midnight. Whole
   * hours, `afternoon` 1 to 22 and `evening` 2 to 23, `afternoon` before `evening`.
   */
  day_parts: z.strictObject({
    afternoon: z.number().int('must be a whole number').min(1, 'must be from 1 to 22').max(22, 'must be from 1 to 22'),
    evening: z.number().int('must be a whole number').min(2, 'must be from 2 to 23').max(23, 'must be from 2 to 23'),
  }).refine(parts => parts.afternoon < parts.evening, { message: 'day_parts.afternoon must be before day_parts.evening' }),
  /**
   * Which views draw the day's forecast next to their dates: the month's day
   * cells, the week's column headings, the week by part of day's row heads and
   * the agenda's day headings. Each key is optional and on when left out, so a
   * config can switch off just one view.
   */
  weather_on_dates: z.strictObject({
    month: z.boolean({ error: 'must be true or false' }).default(true),
    week: z.boolean({ error: 'must be true or false' }).default(true),
    week_parts: z.boolean({ error: 'must be true or false' }).default(true),
    agenda: z.boolean({ error: 'must be true or false' }).default(true),
  }),
  /** The full-screen animation the wall plays while the weather is each condition, such as `{ rainy: raindrops }`. A condition left out plays none. */
  weather_animations: weatherAnimationsSchema,
  /** The forecast's wind is drawn when it is above this, in `wind_unit`. Null never draws it. */
  wind_above: z.number().min(0, 'must be from 0 to 200').max(200, 'must be from 0 to 200').nullable(),
  /** The unit the wind is shown in, converted from Home Assistant's. Null shows it in Home Assistant's own. */
  wind_unit: z.enum(WIND_UNITS, { error: `must be one of ${WIND_UNITS.join(', ')}` }).nullable(),
  /**
   * Whether the views show an event's location as a quieter second line under
   * its title, where there is room left over once every title has what it needs.
   */
  show_locations: z.boolean(),
}

/**
 * What a display starts with the first time it runs, before it has any stored
 * state (PR 5.5). Every key is optional: what is left out keeps the usual
 * default. Once the display has state this is not read again.
 */
const initialState = z.strictObject({
  view: z.enum(VIEWS.filter(view => view !== 'custom') as Exclude<(typeof VIEWS)[number], 'custom'>[], {
    error: `must be one of ${VIEWS.filter(view => view !== 'custom').join(', ')} (custom is not allowed: a custom layout is kept in the database and may not exist yet)`,
  }).optional(),
  photo_source: z.enum(PHOTO_SOURCES, { error: `must be one of ${PHOTO_SOURCES.join(', ')}` }).optional(),
  auto_presence: z.boolean({ error: 'must be true or false' }).optional(),
  auto_brightness: z.boolean({ error: 'must be true or false' }).optional(),
})

// The display's monitor, as a Home Assistant media_player (casting-plan §1.3).
// `wall_source` is the source that is the Pi, as the entity names it. With
// `power` the app turns the monitor on and off with the wall's screen, which is
// a screen route of its own, so the agent should stay on its `black` back end.
// `track_input` reads the entity's source (and app name) to know when the
// monitor is showing something else; turn it off for an integration that
// reports the last source Home Assistant chose rather than the real one.
const monitor = z.strictObject({
  entity_id: z.string().regex(/^media_player\.[a-z0-9_]+$/, 'must be a media_player entity id like "media_player.kitchen_monitor"'),
  wall_source: text,
  power: z.boolean({ error: 'must be true or false' }).default(false),
  track_input: z.boolean({ error: 'must be true or false' }).default(true),
})

// The settings page's display body checks with these same two schemas.
export { initialState as displayInitialStateSchema, monitor as displayMonitorSchema }

const display = z.strictObject({
  id: slug,
  name: text,
  theme: displayFields.theme.default('light'),
  highlight_font: displayFields.highlight_font.default(DEFAULT_HIGHLIGHT_FONT),
  style: displayFields.style.default('soft'),
  styles: displayFields.styles.default({}),
  /** The older name of `styles.month`, which it still means. It is folded into `styles` after parsing, so nothing else reads it. */
  month_style: displayFields.styles.shape.month,
  month_return_minutes: displayFields.month_return_minutes.default(15),
  week_start: displayFields.week_start.default('monday'),
  burn_in: displayFields.burn_in.default(true),
  motion: displayFields.motion.default('off'),
  takeover_art: displayFields.takeover_art.default('behind'),
  night_text: displayFields.night_text.default('none'),
  orientation: displayFields.orientation.default('auto'),
  schedule: displayFields.schedule.default(null),
  resume_after_minutes: displayFields.resume_after_minutes.default(30),
  week_hours: displayFields.week_hours.default({ from: 7, to: 21 }),
  day_parts: displayFields.day_parts.default({ afternoon: 12, evening: 17 }),
  weather_on_dates: displayFields.weather_on_dates.default({ month: true, week: true, week_parts: true, agenda: true }),
  weather_animations: displayFields.weather_animations.default({}),
  wind_above: displayFields.wind_above.default(null),
  wind_unit: displayFields.wind_unit.default(null),
  show_locations: displayFields.show_locations.default(true),
  /**
   * Only read to be copied into the schedule library, once, on the first start (`server/schedules/import.ts`).
   * They are not run, and the key is removed from the stored config after that copy, so an old config.yaml
   * still loads but a display saved from the settings page never has it.
   */
  schedules: z.array(schedule).default([]),
  /** Where the display starts when it has no stored state yet (PR 5.5): its view, photo source and the two policy switches. */
  initial_state: initialState.optional(),
  /** The monitor as a Home Assistant media_player (PR C.1a): the app switches it to the wall, and can turn it on and off. Set on the Displays tab of the settings page. */
  monitor: monitor.optional(),
}).superRefine((value, ctx) => {
  if (value.month_style !== undefined && value.styles.month !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'set styles.month or month_style, not both: month_style is the older name for styles.month', path: ['month_style'] })
  }
}).transform(({ month_style, ...value }) => (
  month_style === undefined ? value : { ...value, styles: { ...value.styles, month: month_style } }
))

/** What a gesture of the button can be set to (`button.single`, `double`, `long`). server/control/button.ts says what each does. */
export const BUTTON_ACTIONS = [
  'next_view',
  'toggle_photo',
  'next_photo',
  'toggle_screen',
  'next_month',
  'prev_month',
  'this_month',
  'next_week',
  'prev_week',
  'this_week',
  'refresh',
  'show_wall',
  'ha', // the app ignores the gesture; Home Assistant decides
  'none',
] as const

const buttonAction = z.enum(BUTTON_ACTIONS)

export const buttonSchema = z.strictObject({
  single: buttonAction.default('next_view'),
  double: buttonAction.default('toggle_photo'),
  long: buttonAction.default('ha'),
})

/** What the button does when the config has no `button` block, or leaves a gesture out. */
export const DEFAULT_BUTTON = buttonSchema.parse({})

const curveBrightness = z.number().int('must be a whole number').min(0, 'must be from 0 to 100').max(100, 'must be from 0 to 100')

// Lux to brightness. It is read on a log scale between the points and flat beyond the ends, so two points are the least that make a curve.
export const brightnessCurveSchema = z.array(z.strictObject({ lux: z.number().min(0, 'must be 0 or more'), brightness: curveBrightness }))
  .min(2, 'must have at least two points (a lux and a brightness each)')
  .refine(points => points.every((point, index) => index === 0 || point.lux > points[index - 1]!.lux), {
    message: 'lux must go up from each point to the next',
  })

// The policy and photo fields that can also be changed on the settings page (PR 5.6), without their defaults.
export const sharedFields = {
  photo_interval_seconds: z.number().int().min(5),
  off_after_minutes: z.number().int().min(1),
  // A window from a time to the same time is either all day or never, and the two readings are opposite, so say which is meant by leaving the block out.
  quiet_hours: z.strictObject({ from: time, to: time }).refine(value => value.from !== value.to, {
    message: 'from and to must differ (leave quiet_hours out for no quiet hours)',
    path: ['to'],
  }),
  // The brightness only moves once the curve says it should by this much, so a reading that hovers on a step doesn't make it flicker. Reaching either end of the curve is always allowed.
  min_step: z.number().int().min(1).max(50),
  // The time constant of the smoothing: how quickly the lux reading is followed. 0 follows each reading at once.
  smoothing_seconds: z.number().min(0).max(600),
  night_below_lux: z.number().positive(),
  // Light again from here up. Left out, twice night_below_lux, so a room hovering around the threshold doesn't flip in and out of the night action.
  night_above_lux: z.number().positive(),
  night_action: z.enum(['none', 'night_view', 'screen_off']),
  // The layout night_view shows: the id of one of the user's, or `premade:` and a pre-made one's view. Whether a layout of the user's is there is checked when it is saved, as the library isn't part of the config.
  night_layout: z.string().refine(id => premadeById(id) !== undefined || layoutIdSchema.safeParse(id).success, {
    message: `must be the id of a layout, such as bedtime, or a pre-made one (${PREMADE_LAYOUTS.map(layout => layout.id).join(', ')})`,
  }),
}

const policies = z.strictObject({
  auto_presence: z.strictObject({
    off_after_minutes: sharedFields.off_after_minutes.default(10),
    quiet_hours: sharedFields.quiet_hours.optional(),
  }).prefault({}),
  auto_brightness: z.strictObject({
    curve: brightnessCurveSchema.default([{ lux: 0, brightness: 30 }, { lux: 20, brightness: 60 }, { lux: 200, brightness: 100 }]),
    min_step: sharedFields.min_step.default(5),
    smoothing_seconds: sharedFields.smoothing_seconds.default(30),
    night_below_lux: sharedFields.night_below_lux.optional(),
    night_above_lux: sharedFields.night_above_lux.optional(),
    night_action: sharedFields.night_action.default('none'),
    night_layout: sharedFields.night_layout.optional(),
  }).superRefine((value, ctx) => {
    if (value.night_action !== 'none' && value.night_below_lux === undefined) {
      ctx.addIssue({ code: 'custom', message: `is needed when night_action is ${value.night_action} (the room counts as dark below it)`, path: ['night_below_lux'] })
    }
    if (value.night_above_lux === undefined) return
    if (value.night_below_lux === undefined) {
      ctx.addIssue({ code: 'custom', message: 'needs night_below_lux as well (the room counts as dark below that, and light again from here)', path: ['night_above_lux'] })
    } else if (value.night_above_lux <= value.night_below_lux) {
      ctx.addIssue({ code: 'custom', message: 'must be more than night_below_lux (the room counts as light again from here)', path: ['night_above_lux'] })
    }
  }).prefault({}),
})

// One or more `/`-separated segments. No `+` or `#`, which are wildcards in a topic filter, and no leading or trailing slash.
const discoveryPrefix = z.string().regex(
  /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/,
  'must be one or more topic levels of letters, digits, hyphens and underscores, such as homeassistant (no wildcards, no leading or trailing slash)',
)

// Left out, MQTT is off. Each display connects as `<client_id>-<display id>`.
// `discovery` publishes Home Assistant's discovery configs, under `discovery_prefix`, which is the prefix Home Assistant listens on.
const mqtt = z.strictObject({
  url: mqttUrl,
  username: text.optional(),
  password: z.string().min(1, 'must not be empty').optional(),
  client_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be 1 to 64 letters, digits, hyphens and underscores').default('wallcal'),
  discovery: z.boolean().default(true),
  discovery_prefix: discoveryPrefix.default('homeassistant'),
}).refine(value => value.password === undefined || value.username !== undefined, {
  message: 'needs a username as well (a password on its own is not sent)',
  path: ['password'],
})

// The rolling window of events kept in the database, in whole months around
// the current month. The remote's month picker reaches 12 months either side.
export const syncSchema = z.strictObject({
  months_back: z.number().int().min(0).max(60).default(12),
  months_ahead: z.number().int().min(0).max(60).default(12),
})

// The Home Assistant `weather` entity to show on the wall (PR 2.7). Left out,
// the wall shows no weather. It is read through the `homeassistant` block, and
// the entity must be able to give a daily forecast.
export const weatherSchema = z.strictObject({
  entity_id: z.string().regex(/^weather\.\w+$/, 'must be a weather entity id like "weather.home"'),
  poll_seconds: z.number().int().min(60).default(600),
})

// The Home Assistant entity that holds the next alarm (PR 5.2), for a display
// whose night view has `night_text: next_alarm`: a timestamp sensor (such as
// the companion app's `sensor.<phone>_next_alarm`) or an `input_datetime` with
// a date. Read through the `homeassistant` block, like the weather.
export const alarmSchema = z.strictObject({
  entity_id: z.string().regex(/^(sensor|input_datetime)\.\w+$/, 'must be a sensor or input_datetime entity id like "sensor.phone_next_alarm"'),
  poll_seconds: z.number().int().min(30).default(300),
})

// The Home Assistant entities that hold kitchen timers: a speaker's timers
// sensor from the ha-google-home integration (`sensor.<speaker>_timers`) or a
// `timer.*` helper. Each shows on the listed displays, or on every display if
// `displays` is left out. They are read through the `homeassistant` block, by
// polling every `poll_seconds` and, when the token allows it, as Home Assistant
// reports changes. `done_seconds` is how long a timer that ran out stays up,
// saying Done.
const timerEntity = z.strictObject({
  entity_id: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z0-9_]+$/, 'must be an entity id like "sensor.kitchen_speaker_timers" or "timer.pasta"'),
  displays: z.array(slug).min(1, 'must list at least one display id (or leave displays out for every display)').optional(),
})
export const timersSchema = z.strictObject({
  entities: z.array(timerEntity).min(1, 'must list at least one entity'),
  poll_seconds: z.number().int().min(5).default(30),
  done_seconds: z.number().int().min(0).max(600).default(60),
})

// Immich (architecture §5.2). `mode` says which photos make the pool: the
// albums in `album_ids`, a random pick from the whole library (narrowed by the
// `random` filters), or today's memories. Left out, it is `albums` when there
// are album ids and `random` when there are none, which is what a config from
// before the modes meant. The URL may have a path (Immich behind a reverse
// proxy) but not credentials: the API key is its own setting and must never
// end up in an address that is logged.
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id like "2f1c5a0e-3b7d-4c1a-9e57-6a1d2b8c4f90"')

// A day (2024-01-31) or a time (2024-01-31T09:30:00Z). Written out in full
// for Immich: a bare day is the start of that day in UTC for `taken_after`, and
// the end of it for `taken_before`, so "before 2024-12-31" includes the 31st.
const isoDate = (edge: 'start' | 'end') => z.string().trim().transform((value, ctx) => {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value)
  const full = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)
  const date = day ? new Date(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}Z`) : full ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime()) || (day && date.toISOString().slice(0, 10) !== value)) {
    ctx.issues.push({ code: 'custom', message: 'must be a date like "2024-01-31" or a time like "2024-01-31T09:30:00Z" (quote it)', input: value })
    return z.NEVER
  }
  return date.toISOString()
})

const immichRandom = z.strictObject({
  count: z.number().int().min(1).max(1000).default(200),
  person_ids: z.array(uuid).default([]),
  taken_after: isoDate('start').optional(),
  taken_before: isoDate('end').optional(),
}).refine(value => value.taken_after === undefined || value.taken_before === undefined || value.taken_after < value.taken_before, {
  message: 'taken_after must be earlier than taken_before',
  path: ['taken_after'],
})

// The same filters for a feed, none of them required: what is left out is the block's.
function immichRandomFeed() {
  return z.strictObject({
    count: z.number().int().min(1).max(1000).optional(),
    person_ids: z.array(uuid).optional(),
    taken_after: isoDate('start').optional(),
    taken_before: isoDate('end').optional(),
  }).refine(value => value.taken_after === undefined || value.taken_before === undefined || value.taken_after < value.taken_before, {
    message: 'taken_after must be earlier than taken_before',
    path: ['taken_after'],
  })
}

const immich = z.strictObject({
  url: httpUrl.check((ctx) => {
    if (!isHttpUrl(ctx.value)) return
    const { username, password } = new URL(ctx.value)
    if (username !== '' || password !== '') {
      ctx.issues.push({ code: 'custom', message: 'must not contain a username or password (the API key is the api_key setting)', input: ctx.value, continue: true })
    }
  }),
  api_key: text,
  mode: z.enum(['albums', 'random', 'memories']).optional(),
  album_ids: z.array(text).default([]),
  random: immichRandom.prefault({}),
  // Videos are left out unless asked for. A Live Photo is its still unless `live_photos` is `motion`.
  videos: z.boolean().default(false),
  live_photos: z.enum(['still', 'motion']).default('still'),
  // Play animated GIFs; off shows their first frame, as for the local folder.
  animations: z.boolean().default(true),
}).superRefine((value, ctx) => {
  if (value.mode === 'albums' && value.album_ids.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'mode "albums" needs at least one album id in album_ids', path: ['album_ids'] })
  }
}).transform(value => ({ ...value, mode: value.mode ?? (value.album_ids.length > 0 ? 'albums' as const : 'random' as const) }))

// Unsplash. The access key goes in the `Authorization: Client-ID` header of
// requests to api.unsplash.com and nowhere else. The pool is one of three
// things (a search `query`, some `collections`, or some `topics`), and at most
// one may be given: left out altogether, it is a search for "landscape". An
// id is quoted text, but a number is accepted for a collection, as in
// `collections: [317099]`, and turned into text. The ids end up in a request
// path, so they are limited to the characters a collection id or a topic slug has.
const unsplashId = z.union([z.string(), z.number().int().nonnegative()])
  .transform(String)
  .pipe(z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be a collection id like "317099" or a topic slug like "nature"'))

// Everything about the pool that a feed may also say. All of it is optional
// here: the top-level block gives the defaults, and a feed's own settings are laid
// over the block's (see `resolveUnsplash`).
const unsplashPool = {
  query: text.optional(),
  collections: z.array(unsplashId).min(1, 'must list at least one collection id').optional(),
  topics: z.array(unsplashId).min(1, 'must list at least one topic').optional(),
  orientation: z.enum(['landscape', 'portrait', 'squarish']).optional(),
  content_filter: z.enum(['low', 'high']).optional(),
  count: z.number().int().min(1).max(300).optional(),
  // `random` brings new photos at every refresh; `fixed` pages through the same
  // search, collections or topics, which gives the same photos until they
  // change on Unsplash (see server/photos/unsplash.ts).
  pick: z.enum(['random', 'fixed']).optional(),
  // How often the pool is listed again. The photo service wakes every 10
  // minutes, so a refresh is never sooner than that: less than 10 would mean
  // nothing, and is refused. At most a week.
  refresh_minutes: z.number().int().min(10).max(10080).optional(),
}

type UnsplashChoice = { query?: string | undefined, collections?: string[] | undefined, topics?: string[] | undefined }

/** At most one of `query`, `collections` and `topics`. */
function oneUnsplashChoice(value: UnsplashChoice, ctx: z.RefinementCtx): void {
  const named = (['query', 'collections', 'topics'] as const).filter(key => value[key] !== undefined)
  if (named.length > 1) ctx.addIssue({ code: 'custom', message: `${named.join(' and ')} can't be used together: choose one of query, collections or topics`, path: [named[1]!] })
}

const unsplash = z.strictObject({
  access_key: text,
  ...unsplashPool,
  content_filter: unsplashPool.content_filter.default('high'),
  // The pool is listed in pages (or random picks) of 30, and a demo key may make 50 requests an hour.
  count: unsplashPool.count.default(60),
  pick: unsplashPool.pick.default('random'),
  refresh_minutes: unsplashPool.refresh_minutes.default(60),
}).superRefine(oneUnsplashChoice).transform(value => (
  value.query === undefined && value.collections === undefined && value.topics === undefined ? { ...value, query: 'landscape' } : value
))

const unsplashFeed = z.strictObject(unsplashPool).superRefine(oneUnsplashChoice)

// A feed that uses Immich: the address and key come from `photos.immich`, and
// what is set here is laid over its `mode`, `album_ids`, `random`, `videos`,
// `live_photos` and `animations`.
const immichFeed = z.strictObject({
  mode: z.enum(['albums', 'random', 'memories']).optional(),
  album_ids: z.array(text).optional(),
  random: immichRandomFeed().optional(),
  // Left out, they follow `photos.immich`.
  videos: z.boolean().optional(),
  live_photos: z.enum(['still', 'motion']).optional(),
  animations: z.boolean().optional(),
})

// `photos.feeds`: named pools of photos, each from one source. A layout or a
// schedule rule shows one by its id. A feed's id may not be the name of a
// source (`immich`, `google`, `local`, `unsplash`), because the sources set up
// at the top level are feeds under those names already.
const photoFeed = (baseDir: string) => z.strictObject({
  id: photoFeedIdSchema,
  /** What the pickers and the settings page call it. Left out, the id. */
  name: text.optional(),
  unsplash: unsplashFeed.optional(),
  immich: immichFeed.optional(),
  // `videos` and `animations` are left out unless the feed differs from `photos.local`.
  local: z.strictObject({
    path: text.transform(value => folderPath(value, baseDir)),
    videos: z.boolean().optional(),
    animations: z.boolean().optional(),
  }).optional(),
}).superRefine((feed, ctx) => {
  const given = (['unsplash', 'immich', 'local'] as const).filter(source => feed[source] !== undefined)
  if (given.length !== 1) ctx.addIssue({ code: 'custom', message: 'needs exactly one of unsplash, immich or local to say where its photos come from', path: [given[1] ?? 'id'] })
})

// `photos.video`: how a video is made fit to play on a display (see
// docs/photo-video-plan.md §2). `max_height` is the one that depends on the
// hardware; it is even, as H.264 in yuv420p needs.
const photoVideo = z.strictObject({
  /** A longer clip plays only its first `max_seconds` (or is left out, with `long: skip`). */
  max_seconds: z.number().int().min(1).max(600).default(60),
  long: z.enum(['trim', 'skip']).default('trim'),
  /** A clip shorter than the interval loops until the interval is up. */
  loop_short: z.boolean().default(false),
  /** The transcoded height of a landscape clip (the width of a portrait one). */
  max_height: z.number().int().min(240).max(2160).refine(value => value % 2 === 0, 'must be an even number').default(1080),
})

// `share` (PR W.1, docs/share-to-wall-plan.md §2.5): photos shared to a wall
// from a phone. On by default, and needs no `photos` block.
const share = z.strictObject({
  /** Turns the share route (and the Shared feed) off when false. */
  enabled: z.boolean().default(true),
  /** How long a share holds the wall when the upload doesn't say, in minutes. */
  hold_minutes: z.number().int('must be a whole number').min(1, 'must be from 1 to 1440').max(1440, 'must be from 1 to 1440').default(5),
  /** Days shared photos are kept. 0 keeps them for ever. */
  keep_days: z.number().int('must be a whole number').min(0, 'must be 0 or more').default(90),
  /** The most the shared photos may take up, in MB. The oldest are deleted first. */
  max_mb: z.number().int('must be a whole number').min(1, 'must be at least 1').default(2000),
  /** The longest video that may be shared, in seconds (PR W.3). A longer one is refused. */
  max_video_seconds: z.number().int('must be a whole number').min(1, 'must be from 1 to 600').max(600, 'must be from 1 to 600').default(DEFAULT_SHARE_VIDEO_SECONDS),
})

// `local.path` is a folder: absolute, or relative to the config file's folder
// like a `file:` URL for an ICS source. A folder that doesn't exist is not a
// config error (a mount may come up later); the photo service logs it.
const photos = (baseDir: string) => z.strictObject({
  interval_seconds: sharedFields.photo_interval_seconds.default(60),
  /** Show each display only photos of its own shape: portrait photos on a landscape display, landscape ones on a portrait one. */
  match_orientation: z.boolean().default(false),
  /** The older name of `match_orientation`, which it still means (on a landscape display it is exactly what it did). */
  landscape_only: z.boolean().default(false),
  cache_max_mb: z.number().int().min(1).default(2048),
  immich: immich.optional(),
  google: z.strictObject({
    client_id: text,
    client_secret: text,
  }).optional(),
  video: photoVideo.prefault({}),
  local: z.strictObject({
    path: text.transform(value => folderPath(value, baseDir)),
    /** Also show the folder's video files. Off, because they take far more disk space and server work. */
    videos: z.boolean().default(false),
    /** Animated GIF, WebP and PNG files move (as looping clips). */
    animations: z.boolean().default(true),
  }).optional(),
  unsplash: unsplash.optional(),
  feeds: z.array(photoFeed(baseDir)).default([]),
}).superRefine((value, ctx) => {
  const seen = new Set<string>()
  value.feeds.forEach((feed, index) => {
    const at = (field: string, message: string): void => ctx.addIssue({ code: 'custom', message, path: ['feeds', index, field] })
    if (isSourceName(feed.id)) at('id', `"${feed.id}" is the name of a photo source, so a feed can't have it as its id`)
    else if (seen.has(feed.id)) at('id', `duplicate id "${feed.id}" (feed ids must be unique)`)
    seen.add(feed.id)
    // The key, address and credentials are kept once, in the source's own block.
    if (feed.unsplash && !value.unsplash) at('unsplash', 'needs the photos.unsplash block for the access key (put access_key there)')
    if (feed.immich) {
      if (!value.immich) at('immich', 'needs the photos.immich block for the address and API key (put url and api_key there)')
      else if (resolveImmich(value.immich, feed.immich).mode === 'albums' && resolveImmich(value.immich, feed.immich).album_ids.length === 0) {
        at('immich', 'mode "albums" needs at least one album id in album_ids')
      }
    }
  })
})

// `file:` URLs for ICS sources. `file:///abs/path.ics` is a normal URL. Anything
// else after `file:` is a path: absolute (`file:/srv/a.ics`) or relative to the
// config file's folder (`file:./a.ics`). Both end up as an absolute file:// URL.
function icsUrl(baseDir: string) {
  return z.string().transform((value, ctx) => {
    if (/^https?:/i.test(value)) {
      if (isHttpUrl(value)) return value
    } else if (/^file:/i.test(value)) {
      const rest = value.slice('file:'.length)
      if (rest.startsWith('//')) {
        try {
          const url = new URL(value)
          if (url.protocol === 'file:' && url.pathname !== '/') return url.href
        } catch {
          // reported below
        }
      } else if (rest !== '') {
        return pathToFileUrl(rest, baseDir)
      }
    }
    ctx.issues.push({
      code: 'custom',
      message: 'must be an http:// or https:// URL, or a file: URL such as file:./family.ics',
      input: value,
      continue: true,
    })
    return z.NEVER
  })
}

/** An absolute, tidied folder path: `value` as it is if it starts with `/`, otherwise from `baseDir`. */
function folderPath(value: string, baseDir: string): string {
  const absolute = value.startsWith('/') ? value : `${baseDir.replace(/\/+$/, '')}/${value}`
  const parts: string[] = []
  for (const part of absolute.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

function pathToFileUrl(path: string, baseDir: string): string {
  const absolute = path.startsWith('/') ? path : `${baseDir.replace(/\/+$/, '')}/${path}`
  // Let URL do the "." / ".." tidying and percent-encoding.
  const url = new URL('file://')
  url.pathname = absolute
  return url.href
}

/**
 * The `photos` block with every default and no source: what the photo service runs on when the
 * config has no `photos` block but sharing is on (the Shared feed needs no block).
 */
export function defaultPhotosConfig(): z.output<ReturnType<typeof photos>> {
  return photos('/').parse({})
}

export function createConfigSchema(baseDir: string) {
  return z.strictObject({
    timezone: timezoneSchema.default('Europe/London'),
    people: z.array(person).min(1, 'at least one person is required'),
    groups: z.array(group).default([]),
    calendars: z.array(calendar(baseDir)).default([]),
    event_styles: z.array(eventStyle).default([]),
    bins: bins.prefault({}),
    homeassistant: z.strictObject({ url: httpUrl, token: text }).optional(),
    displays: z.array(display).min(1, 'at least one display is required'),
    button: buttonSchema.prefault({}),
    remote: z.strictObject({
      pin: z.string('must be 4 to 12 digits, in quotes (for example "0123")').regex(/^\d{4,12}$/, 'must be 4 to 12 digits (quote it)').optional(),
    }).optional(),
    policies: policies.prefault({}),
    sync: syncSchema.prefault({}),
    mqtt: mqtt.optional(),
    weather: weatherSchema.optional(),
    alarm: alarmSchema.optional(),
    timers: timersSchema.optional(),
    photos: photos(baseDir).optional(),
    share: share.prefault({}),
    cameras: z.array(camera).default([]),
    triggers: z.array(trigger).default([]),
  }).superRefine(crossChecks)
}

type RawConfig = {
  people: { id: string, name: string, aliases: string[] }[]
  groups: { id: string, name: string, aliases: string[], people: string[] }[]
  calendars: { id: string, person: string, rules: { people: string[] }[], source: { type: string } }[]
  displays: { id: string, monitor?: unknown, night_text: string, initial_state?: { view?: string | undefined, photo_source?: string | undefined } | undefined, schedules: { id: string, rules: { view: string, layout?: string | undefined, photo_feed?: string | undefined }[] }[] }[]
  homeassistant?: unknown
  photos?: { immich?: unknown, local?: unknown, unsplash?: unknown, feeds: { id: string }[] } | undefined
  share: { enabled: boolean }
  weather?: unknown
  alarm?: unknown
  timers?: { entities: { entity_id: string, displays?: string[] | undefined }[] } | undefined
  cameras: { id: string }[]
  triggers: { id: string, displays?: string[] | undefined, actions: { type: string, camera?: string | null }[] }[]
}

// Checks that look across the whole file: unique ids, references that must
// resolve, and the Home Assistant block.
function crossChecks(config: RawConfig, ctx: z.RefinementCtx) {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', message, path })

  const unique = (list: { id: string }[], path: (string | number)[]) => {
    const seen = new Map<string, number>()
    const where = path.map((part, i) => typeof part === 'number' ? `[${part}]` : i === 0 ? part : `.${part}`).join('')
    list.forEach((item, index) => {
      const first = seen.get(item.id)
      if (first === undefined) seen.set(item.id, index)
      else issue([...path, index, 'id'], `duplicate id "${item.id}" (also used by ${where}[${first}])`)
    })
  }
  unique(config.people, ['people'])
  unique(config.groups, ['groups'])
  unique(config.calendars, ['calendars'])
  unique(config.displays, ['displays'])
  unique(config.cameras, ['cameras'])
  unique(config.triggers, ['triggers'])

  // Detection could not tell two people (or a person and a group) apart if they share a name or alias.
  const owners = new Map<string, string>()
  const claimTerms = (kind: 'person' | 'group', section: 'people' | 'groups', list: { id: string, name: string, aliases: string[] }[]) => {
    list.forEach((item, index) => {
      const terms: [string, (string | number)[]][] = [
        [item.name, [section, index, 'name']],
        ...item.aliases.map((alias, i): [string, (string | number)[]] => [alias, [section, index, 'aliases', i]]),
      ]
      for (const [term, path] of terms) {
        const key = term.toLowerCase()
        const owner = owners.get(key)
        if (owner === undefined) owners.set(key, `${kind} "${item.id}"`)
        else if (owner !== `${kind} "${item.id}"`) {
          issue(path, `"${term}" is already a name or alias of ${owner} (names and aliases must be unique, ignoring case, so events can be matched to one person or group)`)
        }
      }
    })
  }
  claimTerms('person', 'people', config.people)

  const personIds = new Set(config.people.map(person => person.id))
  config.groups.forEach((group, index) => {
    if (personIds.has(group.id)) {
      issue(['groups', index, 'id'], `"${group.id}" is already the id of a person (person and group ids must differ, as a rule can list either)`)
    }
    group.people.forEach((id, i) => {
      if (!personIds.has(id)) {
        issue(['groups', index, 'people', i], `unknown person "${id}" (must be the id of an entry in people)`)
      }
    })
  })
  claimTerms('group', 'groups', config.groups)

  const groupIds = new Set(config.groups.map(group => group.id))
  config.calendars.forEach((calendar, index) => {
    if (!personIds.has(calendar.person)) {
      issue(['calendars', index, 'person'], `unknown person "${calendar.person}" (must be the id of an entry in people)`)
    }
    calendar.rules.forEach((rule, ruleIndex) => {
      rule.people.forEach((id, i) => {
        if (!personIds.has(id) && !groupIds.has(id)) {
          issue(['calendars', index, 'rules', ruleIndex, 'people', i], `unknown person "${id}" (must be the id of an entry in people or groups)`)
        }
      })
    })
    if (calendar.source.type === 'homeassistant' && !config.homeassistant) {
      issue(['calendars', index, 'source'], 'uses a homeassistant source, but there is no "homeassistant" block (it needs a url and token)')
    }
  })

  if (config.weather && !config.homeassistant) {
    issue(['weather'], 'reads a Home Assistant weather entity, but there is no "homeassistant" block (it needs a url and token)')
  }
  if (config.alarm && !config.homeassistant) {
    issue(['alarm'], 'reads a Home Assistant alarm entity, but there is no "homeassistant" block (it needs a url and token)')
  }
  const displayIds = new Set(config.displays.map(display => display.id))
  config.displays.forEach((display, index) => {
    if (display.monitor && !config.homeassistant) {
      issue(['displays', index, 'monitor'], 'controls a Home Assistant media player, but there is no "homeassistant" block (it needs a url and token)')
    }
  })
  if (config.timers) {
    if (!config.homeassistant) {
      issue(['timers'], 'reads Home Assistant timer entities, but there is no "homeassistant" block (it needs a url and token)')
    }
    const seenEntities = new Map<string, number>()
    config.timers.entities.forEach((entity, index) => {
      const first = seenEntities.get(entity.entity_id)
      if (first === undefined) seenEntities.set(entity.entity_id, index)
      else issue(['timers', 'entities', index, 'entity_id'], `duplicate entity "${entity.entity_id}" (also listed at timers.entities[${first}])`)
      entity.displays?.forEach((id, i) => {
        if (!displayIds.has(id)) issue(['timers', 'entities', index, 'displays', i], `unknown display "${id}" (must be the id of an entry in displays)`)
      })
    })
  }
  const cameraIds = new Set(config.cameras.map(camera => camera.id))
  config.triggers.forEach((trigger, index) => {
    if (!config.homeassistant) {
      issue(['triggers', index], 'listens to Home Assistant, but there is no "homeassistant" block (it needs a url and token)')
    }
    trigger.displays?.forEach((id, i) => {
      if (!displayIds.has(id)) issue(['triggers', index, 'displays', i], `unknown display "${id}" (must be the id of an entry in displays)`)
    })
    trigger.actions.forEach((action, i) => {
      if (action.type === 'set_camera' && typeof action.camera === 'string' && !cameraIds.has(action.camera)) {
        issue(['triggers', index, 'actions', i, 'camera'], `unknown camera "${action.camera}" (must be the id of an entry in cameras)`)
      }
      // A set_schedule names a library schedule, which lives in the database: an unknown one is refused when the trigger fires.
    })
  })

  config.displays.forEach((display, index) => {
    if (display.night_text === 'next_alarm' && !config.alarm) {
      issue(['displays', index, 'night_text'], 'is next_alarm, but there is no "alarm" block (it needs the entity_id of the Home Assistant entity that holds the next alarm)')
    }
    const initial = display.initial_state
    if ((initial?.view === 'photo' || initial?.view === 'week_photo') && !config.photos) {
      issue(['displays', index, 'initial_state', 'view'], `is ${initial.view}, but there is no "photos" block (there would be no photos to show)`)
    }
    if (initial?.photo_source !== undefined) {
      // Google has no block, as it is not built, so it is never set up.
      const setUp: string[] = (['immich', 'local', 'unsplash'] as const).filter(source => config.photos?.[source] !== undefined)
      // The Shared feed is a source of its own while sharing is on, with no photos block needed.
      if (config.share.enabled) setUp.push('shared')
      if (!setUp.includes(initial.photo_source)) {
        issue(['displays', index, 'initial_state', 'photo_source'], setUp.length > 0
          ? `"${initial.photo_source}" is not set up (must be one of ${setUp.join(', ')})`
          : `"${initial.photo_source}" is not set up (there is no "photos" block with a source)`)
      }
    }
    // Schedule ids name MQTT topics and Home Assistant switches, so they must be unique within the display.
    unique(display.schedules, ['displays', index, 'schedules'])
    display.schedules.forEach((schedule, scheduleIndex) => {
      schedule.rules.forEach((rule, ruleIndex) => {
        const ruleIssue = (field: string, message: string): void => issue(['displays', index, 'schedules', scheduleIndex, 'rules', ruleIndex, field], message)
        if (rule.view === 'custom' && rule.layout === undefined) ruleIssue('layout', 'is missing: a custom view needs the id of the layout it shows')
        if (rule.view !== 'custom' && rule.layout !== undefined) ruleIssue('layout', `is set, but the view is ${rule.view}: only a custom view shows a layout`)
        if ((rule.view === 'photo' || rule.view === 'week_photo') && !config.photos) {
          const why = rule.view === 'photo' ? 'the photo frame would have nothing to show' : "the week and photo view's photo pane would have nothing to show"
          issue(['displays', index, 'schedules', scheduleIndex, 'rules', ruleIndex, 'view'], `is ${rule.view}, but there is no "photos" block (${why})`)
        }
        // A window can only show a feed that is set up (a source's own block, or an entry of photos.feeds).
        if (rule.photo_feed !== undefined) {
          const feeds = photoFeedIdsOf(config.photos, config.share)
          if (!feeds.includes(rule.photo_feed)) {
            ruleIssue('photo_feed', feeds.length > 0
              ? `unknown photo feed "${rule.photo_feed}" (must be one of ${feeds.join(', ')})`
              : `unknown photo feed "${rule.photo_feed}" (there is no "photos" block with a source or feeds, and sharing is off)`)
          }
        }
      })
    })
  })
}

export type AppConfig = z.output<ReturnType<typeof createConfigSchema>>
export type Person = AppConfig['people'][number]
export type Group = AppConfig['groups'][number]
export type CalendarConfig = AppConfig['calendars'][number]
export type CalendarSource = CalendarConfig['source']
export type CalendarRule = CalendarConfig['rules'][number]
export type EventStyleConfig = AppConfig['event_styles'][number]
export type BinsConfig = AppConfig['bins']
export type DisplayConfig = AppConfig['displays'][number]
export type ScheduleConfig = DisplayConfig['schedules'][number]
export type ScheduleRule = ScheduleConfig['rules'][number]
export type ButtonConfig = AppConfig['button']
export type ButtonAction = ButtonConfig['single']
export type PoliciesConfig = AppConfig['policies']
export type SyncConfig = AppConfig['sync']
export type MqttConfig = NonNullable<AppConfig['mqtt']>
export type WeatherConfig = NonNullable<AppConfig['weather']>
export type AlarmConfig = NonNullable<AppConfig['alarm']>
export type TimersConfig = NonNullable<AppConfig['timers']>
export type TimerEntityConfig = TimersConfig['entities'][number]
export type MonitorConfig = NonNullable<DisplayConfig['monitor']>
export type ShareConfig = AppConfig['share']
export type PhotosConfig = NonNullable<AppConfig['photos']>
export type PhotoVideoConfig = PhotosConfig['video']
export type ImmichConfig = NonNullable<PhotosConfig['immich']>
export type UnsplashConfig = NonNullable<PhotosConfig['unsplash']>
export type PhotoFeedConfig = PhotosConfig['feeds'][number]
export type HomeAssistantConfig = NonNullable<AppConfig['homeassistant']>
export type CameraConfig = AppConfig['cameras'][number]
export type TriggerConfig = AppConfig['triggers'][number]
