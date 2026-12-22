import { sql } from 'drizzle-orm'
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type { PhotoDetails } from '../../shared/photoHistory'
import { CACHE_RENDITIONS, MEDIA_KINDS, PHOTO_STAGE_RENDITIONS } from '../../shared/photos'
import { PHOTO_SOURCES } from '../../shared/display'
import { STAR_PERIODS } from '../../shared/stars'

// The database schema. After changing this file, run `pnpm db:generate` and
// commit the new migration in `server/db/migrations/`. CI fails if they differ.
//
// Conventions: snake_case column names. Timestamps are epoch milliseconds
// (read and written as `Date`). Booleans are 0/1. JSON columns hold text.

export const SOURCE_TYPES = ['ics', 'homeassistant'] as const
export type SourceType = (typeof SOURCE_TYPES)[number]

export const PHOTO_ORIENTATIONS = ['landscape', 'portrait'] as const
export type PhotoOrientation = (typeof PHOTO_ORIENTATIONS)[number]

export const SPECIAL_DAY_REPEATS = ['yearly', 'once'] as const
export type SpecialDayRepeat = (typeof SPECIAL_DAY_REPEATS)[number]

export const SPECIAL_DAY_LEADS = ['day', 'week', 'month', 'days'] as const
export type SpecialDayLead = (typeof SPECIAL_DAY_LEADS)[number]

export const SPECIAL_DAY_PALETTES = ['warm', 'night', 'frost', 'sage'] as const
export type SpecialDayPalette = (typeof SPECIAL_DAY_PALETTES)[number]

export const SPECIAL_DAY_ANIMATIONS = ['none', 'raindrops', 'snowfall', 'confetti'] as const
export type SpecialDayAnimation = (typeof SPECIAL_DAY_ANIMATIONS)[number]

const timestamp = (name: string) => integer(name, { mode: 'timestamp_ms' })

/**
 * Mirrors the calendars in the config file (kept in line with it at boot by the
 * sync plugin), so events and sync status have something to point at.
 */
export const calendars = sqliteTable('calendars', {
  /** The calendar's id in the config. */
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** The calendar's default person. */
  personId: text('person_id').notNull(),
  sourceType: text('source_type', { enum: SOURCE_TYPES }).notNull(),
  /** Hash of the people and rules config, to spot when stored events need re-resolving. */
  configHash: text('config_hash').notNull(),
  createdAt: timestamp('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
})

/** One row per event, with recurring events already expanded into instances. */
export const events = sqliteTable('events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  calendarId: text('calendar_id').notNull().references(() => calendars.id, { onDelete: 'cascade' }),
  /** The ICS UID (or the source's own id). */
  uid: text('uid').notNull(),
  /** Identifies one instance of a recurring event. Empty for a one-off event, so the unique index works. */
  recurrenceId: text('recurrence_id').notNull().default(''),
  /** The title as the source had it. */
  title: text('title').notNull(),
  /** The title shown on the wall (with any names stripped). */
  displayTitle: text('display_title').notNull(),
  description: text('description'),
  location: text('location'),
  /** Start and end as UTC instants. For all-day events, midnight in the display time zone. */
  startAt: timestamp('start_at').notNull(),
  endAt: timestamp('end_at').notNull(),
  allDay: integer('all_day', { mode: 'boolean' }).notNull().default(false),
  /** All-day events also keep their calendar dates (`YYYY-MM-DD`, end exclusive), so they never drift across time zones. */
  startDate: text('start_date'),
  endDate: text('end_date'),
  /** Person ids, in the order person detection found them. The first one sets the colour. */
  personIds: text('person_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
}, table => [
  uniqueIndex('events_calendar_uid_recurrence_idx').on(table.calendarId, table.uid, table.recurrenceId),
  index('events_start_at_idx').on(table.startAt),
  index('events_calendar_start_at_idx').on(table.calendarId, table.startAt),
])

/** How the last sync of each calendar went. */
export const syncStatus = sqliteTable('sync_status', {
  calendarId: text('calendar_id').primaryKey().references(() => calendars.id, { onDelete: 'cascade' }),
  lastAttemptAt: timestamp('last_attempt_at'),
  lastSuccessAt: timestamp('last_success_at'),
  /** The last failure, or null after a success. */
  lastError: text('last_error'),
  /** Validators for conditional ICS fetches. */
  etag: text('etag'),
  lastModified: text('last_modified'),
  /**
   * What the stored events were expanded for: the sync window, the time zone
   * and the default person. The validators above only apply while it still
   * matches, because a feed that hasn't changed still needs re-expanding when
   * the window moves.
   */
  expansionKey: text('expansion_key'),
  eventCount: integer('event_count').notNull().default(0),
})

/**
 * One state document per display, in the shape of `DisplayState` in
 * shared/display.ts. It is parsed on the way out, with defaults for fields
 * added later, so it needs no migration when the state grows.
 */
export const displayState = sqliteTable('display_state', {
  displayId: text('display_id').primaryKey(),
  state: text('state', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
})

/** Photos known to the photo frame, and whether they are in the local cache. */
export const photoAssets = sqliteTable('photo_assets', {
  /** `<feed>:<provider_asset_id>`. */
  id: text('id').primaryKey(),
  /** The photo feed it is in: a source's own (`immich`, `local`, `unsplash`) or one of `photos.feeds`. */
  provider: text('provider').notNull(),
  providerAssetId: text('provider_asset_id').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  orientation: text('orientation', { enum: PHOTO_ORIENTATIONS }).notNull(),
  takenAt: timestamp('taken_at'),
  /** Who to credit for it on the frame ("Photo by … on Unsplash"), when its source asks for that. */
  credit: text('credit'),
  /** What its source says about it (place, caption, camera, links), as JSON; null when it says nothing. */
  details: text('details', { mode: 'json' }).$type<PhotoDetails>(),
  /** A still photo, an animation (played as a looping clip) or a video. Rows from before videos are photos. */
  kind: text('kind', { enum: MEDIA_KINDS }).notNull().default('photo'),
  /** How long a video plays, in milliseconds: the source's length until it is transcoded, then the played length. Null for a photo or when unknown. */
  durationMs: integer('duration_ms'),
  /** What its source says changed it (a size and time, an etag): another value means the original is new. Null when the source doesn't say. */
  version: text('version'),
  /** Why it could not be turned into a playable clip. Set means it is left out of the pool until its source changes. */
  unplayable: text('unplayable'),
  /** When this photo was last on any display, in any rendition. */
  lastShownAt: timestamp('last_shown_at'),
  createdAt: timestamp('created_at').notNull().$defaultFn(() => new Date()),
}, table => [
  index('photo_assets_provider_idx').on(table.provider),
  index('photo_assets_last_shown_at_idx').on(table.lastShownAt),
])

/**
 * The rendered files of a photo in the cache (architecture §5.1): one per shape
 * of stage it has been drawn for, so a wall and a portrait phone showing the same
 * photo each get an image of their own size. Gone with the photo.
 */
export const photoRenditions = sqliteTable('photo_renditions', {
  assetId: text('asset_id').notNull().references(() => photoAssets.id, { onDelete: 'cascade' }),
  rendition: text('rendition', { enum: CACHE_RENDITIONS }).notNull(),
  /** File name in the photo cache. */
  cacheFile: text('cache_file').notNull(),
  cacheBytes: integer('cache_bytes').notNull(),
  fetchedAt: timestamp('fetched_at').notNull(),
  /** For least-recently-used eviction. */
  lastShownAt: timestamp('last_shown_at'),
}, table => [
  primaryKey({ columns: [table.assetId, table.rendition] }),
  index('photo_renditions_cache_file_idx').on(table.cacheFile),
])

/**
 * The photos each display has shown lately (architecture §5.1), newest last by
 * `id`: one row each time `GET /api/photos/next` handed a display a photo, kept
 * to `PHOTO_HISTORY_KEEP` per display. A row is a snapshot of the photo as it was
 * when shown, with no foreign key to `photo_assets`, so it stays after the photo
 * leaves the pool. `ended_at` is null while the photo is on show.
 */
export const photoHistory = sqliteTable('photo_history', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  displayId: text('display_id').notNull(),
  /** The shape of stage it was shown for (never `cover`: that is how it was drawn, not what asked). */
  rendition: text('rendition', { enum: PHOTO_STAGE_RENDITIONS }).notNull(),
  /** `photo_assets.id`, not a foreign key: the photo may leave the pool. */
  assetId: text('asset_id').notNull(),
  /** The feed the display asked for: a source's own, a `photos.feeds` id or a pool's id. */
  feed: text('feed').notNull(),
  source: text('source', { enum: PHOTO_SOURCES }).notNull(),
  shownAt: timestamp('shown_at').notNull(),
  endedAt: timestamp('ended_at'),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  orientation: text('orientation', { enum: PHOTO_ORIENTATIONS }).notNull(),
  takenAt: timestamp('taken_at'),
  credit: text('credit'),
  details: text('details', { mode: 'json' }).$type<PhotoDetails>(),
  /** What kind of item it was, and for a video how long it played (milliseconds). */
  kind: text('kind', { enum: MEDIA_KINDS }).notNull().default('photo'),
  durationMs: integer('duration_ms'),
  /** The rendered file that was served, for the thumbnail while it is still in the cache. */
  cacheFile: text('cache_file'),
}, table => [
  index('photo_history_display_idx').on(table.displayId, table.id),
])

/**
 * The photos people shared to the wall from a phone (PR W.1, docs/share-to-wall-plan.md):
 * one row for each stored item, `/data/shared/<id>.webp`. The id is the SHA-256 of
 * the cleaned WebP, so sharing the same picture twice is one row. A video (PR W.3)
 * is stored as its silent MP4, `<id>.mp4`, and its poster, `<id>.webp`, and its id
 * is the SHA-256 of the file that was uploaded, so the same clip shared again is
 * not transcoded again. Nothing here says who shared it: the display is where it
 * went, not who sent it.
 */
export const sharedPhotos = sqliteTable('shared_photos', {
  /** The lowercase hex SHA-256 of the stored file (of the uploaded file, for a video). */
  id: text('id').primaryKey(),
  /** What the stored files take up: the WebP, or a video's MP4 and poster together. */
  bytes: integer('bytes').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  orientation: text('orientation', { enum: PHOTO_ORIENTATIONS }).notNull(),
  /** From the original's EXIF date, which is the only part of its metadata that is kept. */
  takenAt: timestamp('taken_at'),
  /** What the sharer typed, up to 120 characters. The photo's credit on the wall. */
  caption: text('caption'),
  /** When it was last shared. */
  sharedAt: timestamp('shared_at').notNull(),
  /** The display it was last shared to. */
  displayId: text('display_id').notNull(),
  /** A still photo, an animated GIF or WebP (stored as an animated WebP), or a video (PR W.3). */
  kind: text('kind', { enum: MEDIA_KINDS }).notNull().default('photo'),
  /** A video's length in milliseconds, as stored. Null for a photo or an animation. */
  durationMs: integer('duration_ms'),
}, table => [
  index('shared_photos_shared_at_idx').on(table.sharedAt),
])

/**
 * Where each display is in its shuffled photo playlist (architecture §5.1),
 * per provider, so a restart carries on instead of starting a new round. The
 * order is every asset id in the pool, and the first `position` of them have
 * been shown this round.
 */
export const photoPlaylists = sqliteTable('photo_playlists', {
  displayId: text('display_id').notNull(),
  /** The photo feed, as in `photo_assets.provider`. */
  provider: text('provider').notNull(),
  /** Asset ids (`photo_assets.id`), as a JSON array. */
  order: text('order', { mode: 'json' }).$type<string[]>().notNull().default([]),
  position: integer('position').notNull().default(0),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
}, table => [
  primaryKey({ columns: [table.displayId, table.provider] }),
])

/**
 * Looks that several special days share (architecture §6.1). A day's own look
 * fields override its scene's, field by field, so on a scene they are all set.
 * Defined before `specialDays`, which points at it.
 */
export const specialDayScenes = sqliteTable('special_day_scenes', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  lead: text('lead', { enum: SPECIAL_DAY_LEADS }).notNull(),
  /** Days before the day the tile art starts to show. Set only when `lead` is `days`. */
  leadDays: integer('lead_days'),
  /** File names in `/data/special-days/`. */
  tileArt: text('tile_art'),
  takeover: integer('takeover', { mode: 'boolean' }).notNull().default(false),
  /** How long before the day the full-screen takeover starts. Before this was its own setting the takeover was on the day only, so that is the default. */
  takeoverLead: text('takeover_lead', { enum: SPECIAL_DAY_LEADS }).notNull().default('day'),
  /**
   * Days before the day the takeover starts. Set only when `takeoverLead` is
   * `days`. Unlike `leadDays` the table has no CHECK for that (the input schema
   * holds it): adding one would mean rebuilding the table, and a scene's
   * rebuild can't drop the old table while days still point at it.
   */
  takeoverLeadDays: integer('takeover_lead_days'),
  fullArt: text('full_art'),
  /** The full art for a portrait stage (1440×2560). Null shows none there. */
  fullArtPortrait: text('full_art_portrait'),
  /** A layer always behind the view, under the full art (a sky), and its portrait cut. Null for none. */
  backdropArt: text('backdrop_art'),
  backdropArtPortrait: text('backdrop_art_portrait'),
  greeting: text('greeting'),
  palette: text('palette', { enum: SPECIAL_DAY_PALETTES }).notNull().default('warm'),
  /** The full-screen animation the takeover plays over the wall. */
  animation: text('animation', { enum: SPECIAL_DAY_ANIMATIONS }).notNull().default('none'),
  createdAt: timestamp('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
}, table => [
  // Each branch says "is not null" outright, because a CHECK passes when it
  // comes out NULL, which is what a bare comparison with a NULL gives.
  check('special_day_scenes_lead_days_check', sql`(${table.lead} = 'days' and ${table.leadDays} is not null and ${table.leadDays} between 1 and 365) or (${table.lead} <> 'days' and ${table.leadDays} is null)`),
])

/** Dates with their own art (architecture §6.1). */
export const specialDays = sqliteTable('special_days', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  month: integer('month').notNull(),
  day: integer('day').notNull(),
  /** Set only when `repeat` is `once`. */
  year: integer('year'),
  repeat: text('repeat', { enum: SPECIAL_DAY_REPEATS }).notNull(),
  /** The scene this day takes its look from. Null fields below fall back to it. */
  sceneId: text('scene_id').references(() => specialDayScenes.id, { onDelete: 'restrict' }),
  /** Who the day is about, for `{who}` in the greeting. */
  who: text('who'),
  /** The configured person the day is linked to (PR S.5): their colour tints the tile and their name fills `{who}` when `who` is blank. Not a foreign key: people live in the config, and one who leaves it leaves the day unlinked, not broken. */
  personId: text('person_id'),
  /** The year it first happened, for `{years}` and `{nth}`. Only for a day that repeats. */
  sinceYear: integer('since_year'),
  /** The look fields are null when the day leaves them to its scene (or the default). */
  lead: text('lead', { enum: SPECIAL_DAY_LEADS }),
  /** Days before the day the tile art starts to show. Set only when `lead` is `days`. */
  leadDays: integer('lead_days'),
  /** File names in `/data/special-days/`. */
  tileArt: text('tile_art'),
  takeover: integer('takeover', { mode: 'boolean' }),
  /** How long before the day the full-screen takeover starts, or null for the scene's. */
  takeoverLead: text('takeover_lead', { enum: SPECIAL_DAY_LEADS }),
  /**
   * Days before the day the takeover starts. Set only when `takeoverLead` is
   * `days`. Unlike `leadDays` the table has no CHECK for that (the input schema
   * holds it): adding one would mean rebuilding the table, and a scene's
   * rebuild can't drop the old table while days still point at it.
   */
  takeoverLeadDays: integer('takeover_lead_days'),
  fullArt: text('full_art'),
  /** Goes with `fullArt`: a day with either has both of its own, so it never shows its scene's picture half way. */
  fullArtPortrait: text('full_art_portrait'),
  /** The backdrop, always behind the view, and its portrait cut. They go with `fullArt` too. */
  backdropArt: text('backdrop_art'),
  backdropArtPortrait: text('backdrop_art_portrait'),
  /** Extra art for this day alone, shown over its look. Scenes have none. */
  extraArt: text('extra_art'),
  /** The extra art for a portrait stage, cropped to line up with `fullArtPortrait`. */
  extraArtPortrait: text('extra_art_portrait'),
  greeting: text('greeting'),
  palette: text('palette', { enum: SPECIAL_DAY_PALETTES }),
  /** The takeover's animation, or null for the scene's. `none` goes without the scene's. */
  animation: text('animation', { enum: SPECIAL_DAY_ANIMATIONS }),
  createdAt: timestamp('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
}, table => [
  check('special_days_month_check', sql`${table.month} between 1 and 12`),
  check('special_days_day_check', sql`${table.day} between 1 and 31`),
  check('special_days_year_check', sql`(${table.repeat} = 'once') = (${table.year} is not null)`),
  // A null lead means "use the scene's", and then there is no count either.
  // Each branch says "is not null" outright, because a CHECK passes when it
  // comes out NULL, which is what a bare comparison with a NULL gives.
  check('special_days_lead_days_check', sql`(${table.lead} is null and ${table.leadDays} is null) or (${table.lead} is not null and ${table.lead} = 'days' and ${table.leadDays} is not null and ${table.leadDays} between 1 and 365) or (${table.lead} is not null and ${table.lead} <> 'days' and ${table.leadDays} is null)`),
  check('special_days_since_year_check', sql`${table.sinceYear} is null or (${table.repeat} = 'yearly' and ${table.sinceYear} between 1900 and 2100)`),
  index('special_days_scene_id_idx').on(table.sceneId),
])

/**
 * The config itself (issue 207): what config.yaml used to be, kept in the
 * database since its one-time copy, and edited from the settings page. One row
 * per top-level key of the config (`timezone`, `people`, `calendars`,
 * `displays`…), holding its value as it would be written in the YAML, before
 * defaults are filled in, as JSON. A key with no row is left out, as if it
 * were not in the file. A secret is never stored here: in its place the value
 * holds `{ "$secret": "<name>" }`, and the secret itself is a row of
 * `config_secrets`. See server/config/stored.ts.
 */
export const configSections = sqliteTable('config_sections', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).$type<unknown>().notNull(),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
})

/**
 * The config's secrets, by name: what `{ "$secret": "<name>" }` in a section
 * stands for, as secrets.yaml had it. Plain text. Never sent to a browser. An
 * environment variable `WALLCAL_SECRET_<NAME>` overrides the row.
 */
export const configSecrets = sqliteTable('config_secrets', {
  name: text('name').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
})

/**
 * Where the stored config was copied from, one row (id 1) once the copy is
 * made. Its presence is what says the database holds the config. `base_dir`
 * is the folder the YAML was in, which relative paths in the config (a local
 * photo folder, a `file:` calendar) are read from. `section_hashes` is a hash
 * of each section as the YAML had it when it was copied, and `secrets_hash`
 * one of secrets.yaml, so a later change to the files can be named in the log.
 */
export const configCopy = sqliteTable('config_copy', {
  id: integer('id').primaryKey(),
  sourceFile: text('source_file').notNull(),
  baseDir: text('base_dir').notNull(),
  sectionHashes: text('section_hashes', { mode: 'json' }).$type<Record<string, string>>().notNull(),
  secretsHash: text('secrets_hash'),
  copiedAt: timestamp('copied_at').notNull().$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
}, table => [
  check('config_copy_one_row', sql`${table.id} = 1`),
])

/**
 * Preferences saved on the settings page (PR 5.6), on top of config.yaml,
 * before the config moved into the database (issue 207). The one-time copy of
 * the config folds them in, and nothing reads or writes them after that. The
 * rows are left in place, so an older version of the app still finds them.
 * One row per scope: `display:<id>` for a display's own, `shared` for the ones every
 * display shares. `values` holds only the overridden keys, as JSON. A row for a
 * display no longer in the config is left alone and ignored.
 */
export const preferenceOverrides = sqliteTable('preference_overrides', {
  scope: text('scope').primaryKey(),
  values: text('values', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
})

/**
 * The shared library of custom layouts (PR 5.17): view components arranged
 * into rows and panes, one arrangement for a landscape wall and one for a
 * portrait wall, both as JSON in the shape of `LayoutArrangement` in
 * shared/layouts.ts. `options` is the pane options as JSON (`LayoutOptions`),
 * '{}' for a layout saved before they existed. The id is a slug of the name. The unique index on the
 * lower-cased name keeps Home Assistant's select, which uses names as its
 * options, unambiguous.
 */
export const customLayouts = sqliteTable('custom_layouts', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  landscape: text('landscape').notNull(),
  portrait: text('portrait').notNull(),
  options: text('options').notNull().default('{}'),
  /** The photo feed the layout's photo pane shows, or null for the display's own choice. */
  photoFeed: text('photo_feed'),
  /** The layout's own fonts as JSON (`LayoutFonts`), or null for the theme's. */
  fonts: text('fonts'),
  createdAt: timestamp('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()),
}, table => [
  uniqueIndex('custom_layouts_name_idx').on(sql`lower(${table.name})`),
])

/**
 * The shared library of schedules (docs/schedules-plan.md, PR P.2): a name and
 * a week of entries, as JSON in the shape of `Schedule['entries']` in
 * shared/schedules.ts. The id is a slug of the name. The unique index on the
 * lower-cased name keeps Home Assistant's select, which uses names as its
 * options, unambiguous.
 */
export const schedules = sqliteTable('schedules', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  entries: text('entries').notNull(),
  /** The date overrides, in priority order, as JSON (PR P.9). */
  overrides: text('overrides').notNull().default('[]'),
  createdAt: timestamp('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()),
}, table => [
  uniqueIndex('schedules_name_idx').on(sql`lower(${table.name})`),
])

/**
 * Which displays have had their `schedules:` from config.yaml copied into the
 * library (PR P.2), so the import runs once per display and never again, even
 * if the YAML changes or the schedule is later edited or deleted.
 */
export const scheduleImports = sqliteTable('schedule_imports', {
  displayId: text('display_id').primaryKey(),
  /** The library schedule made from it, or null when nothing could be kept. */
  scheduleId: text('schedule_id'),
  importedAt: timestamp('imported_at').notNull().$defaultFn(() => new Date()),
})

/**
 * Photo pools made on the settings page's Photos tab: a name and several
 * sources (Unsplash searches, collections and topics, Immich albums, config
 * feeds). `id` is a slug of the name, and is what a layout's `photo_feed` holds,
 * so it is kept when the pool is renamed. `sources` is JSON, validated by
 * `shared/photoPools.ts` on the way in and out. Names are unique ignoring case,
 * as for layouts.
 */
export const photoPools = sqliteTable('photo_pools', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  sources: text('sources').notNull(),
  createdAt: timestamp('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()),
}, table => [
  uniqueIndex('photo_pools_name_idx').on(sql`lower(${table.name})`),
])

/**
 * Who has a star chart (PR 5.20), and how. One row per person in the config
 * who has ever had their settings saved; no row means the chart is off. Rows
 * for people since removed from the config are kept and ignored, so adding
 * the person back brings their settings back.
 */
export const starChartPeople = sqliteTable('star_chart_people', {
  /** The person's id in the config. Not a foreign key: people live in the config, not here. */
  personId: text('person_id').primaryKey(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  /** What the goal and the wall's total count over. */
  period: text('period', { enum: STAR_PERIODS }).notNull().default('week'),
  /** Stars per period that count as a good day or week. Null for no goal. */
  goal: integer('goal'),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()),
}, table => [
  check('star_chart_people_period_check', sql`${table.period} in ('day', 'week')`),
  check('star_chart_people_goal_check', sql`${table.goal} is null or ${table.goal} >= 1`),
])

/** The stars a person has on a day (PR 5.20). A day with none has no row, so a count is always at least 1 in practice, though 0 is allowed. */
export const starCounts = sqliteTable('star_counts', {
  personId: text('person_id').notNull(),
  /** The day in the config's time zone, `YYYY-MM-DD`. */
  date: text('date').notNull(),
  count: integer('count').notNull(),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()),
}, table => [
  primaryKey({ columns: [table.personId, table.date] }),
  check('star_counts_count_check', sql`${table.count} >= 0`),
])

/**
 * The Home Assistant tiles (issue 73), as the settings page edits them: one row
 * per tile, drawn in `position` order (0 first). `body` is every field of the
 * tile but its id, as JSON in the shape of `TileBody` in shared/tiles.ts. The id
 * is a slug of the label when the tile was made, and stays when it is renamed.
 */
export const tiles = sqliteTable('tiles', {
  id: text('id').primaryKey(),
  position: integer('position').notNull(),
  body: text('body').notNull(),
  createdAt: timestamp('created_at').notNull().$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').notNull().$defaultFn(() => new Date()),
})

export type CalendarRow = typeof calendars.$inferSelect
export type NewCalendarRow = typeof calendars.$inferInsert
export type EventRow = typeof events.$inferSelect
export type NewEventRow = typeof events.$inferInsert
export type SyncStatusRow = typeof syncStatus.$inferSelect
export type NewSyncStatusRow = typeof syncStatus.$inferInsert
export type DisplayStateRow = typeof displayState.$inferSelect
export type NewDisplayStateRow = typeof displayState.$inferInsert
export type PhotoAssetRow = typeof photoAssets.$inferSelect
export type NewPhotoAssetRow = typeof photoAssets.$inferInsert
export type PhotoRenditionRow = typeof photoRenditions.$inferSelect
export type NewPhotoRenditionRow = typeof photoRenditions.$inferInsert
export type SharedPhotoRow = typeof sharedPhotos.$inferSelect
export type NewSharedPhotoRow = typeof sharedPhotos.$inferInsert
export type PhotoHistoryRow = typeof photoHistory.$inferSelect
export type NewPhotoHistoryRow = typeof photoHistory.$inferInsert
export type PhotoPlaylistRow = typeof photoPlaylists.$inferSelect
export type NewPhotoPlaylistRow = typeof photoPlaylists.$inferInsert
export type SpecialDaySceneRow = typeof specialDayScenes.$inferSelect
export type NewSpecialDaySceneRow = typeof specialDayScenes.$inferInsert
export type SpecialDayRow = typeof specialDays.$inferSelect
export type NewSpecialDayRow = typeof specialDays.$inferInsert
export type PreferenceOverrideRow = typeof preferenceOverrides.$inferSelect
export type NewPreferenceOverrideRow = typeof preferenceOverrides.$inferInsert
export type CustomLayoutRow = typeof customLayouts.$inferSelect
export type NewCustomLayoutRow = typeof customLayouts.$inferInsert
export type ScheduleRow = typeof schedules.$inferSelect
export type NewScheduleRow = typeof schedules.$inferInsert
export type PhotoPoolRow = typeof photoPools.$inferSelect
export type NewPhotoPoolRow = typeof photoPools.$inferInsert
export type StarChartPersonRow = typeof starChartPeople.$inferSelect
export type NewStarChartPersonRow = typeof starChartPeople.$inferInsert
export type StarCountRow = typeof starCounts.$inferSelect
export type NewStarCountRow = typeof starCounts.$inferInsert
export type TileRow = typeof tiles.$inferSelect
export type NewTileRow = typeof tiles.$inferInsert
