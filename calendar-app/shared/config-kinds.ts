// The things the settings page edits that can also be read and written as code
// (issue 202): each editor's Code view shows the body its form sends, as YAML
// or JSON, and `GET /api/schemas` lists them for an LLM agent or a script,
// with the JSON Schema of each and the routes that read and write it. What a
// kind is called, what it is for and where it lives are here, so the page and
// the server say the same; the schemas themselves are the server's (a
// preference's checks live in the config's schema, which the page can't load).
// Pure: no I/O.

export const CONFIG_KINDS = [
  'layout',
  'tile',
  'schedule',
  'special_day',
  'special_day_scene',
  'photo_pool',
  'display_preferences',
  'shared_preferences',
  'calendar',
] as const
export type ConfigKind = (typeof CONFIG_KINDS)[number]

export const isConfigKind = (kind: string): kind is ConfigKind => (CONFIG_KINDS as readonly string[]).includes(kind)

export interface ConfigKindInfo {
  /** What one is called, in a sentence: "a layout". */
  title: string
  /** What it is for, for a person or an agent that has never seen the app. */
  description: string
  /** The route that lists them (or reads it), as `METHOD /path`. */
  read: string
  /** The route that makes a new one from the body, if there is one. */
  create: string | null
  /** The route that saves the body over one, with `{id}` for its id. */
  update: string
  /** Anything else worth knowing to write one, for the prompt "Copy for an AI" makes. */
  notes: readonly string[]
}

export const CONFIG_KIND_INFO: Record<ConfigKind, ConfigKindInfo> = {
  layout: {
    title: 'layout',
    description: 'A custom layout for the wall: which components it shows (week, agenda, month, days, photo, clock, weather, tiles, stars…) and how they are arranged, once for a landscape screen and once for a portrait one. Each arrangement has rows of panes sized by weight, and optional layers whose tiles float over the rows on a grid of cells.',
    read: 'GET /api/layouts',
    create: 'POST /api/layouts',
    update: 'PUT /api/layouts/{id}',
    notes: [
      'Both arrangements must show the same components, each once.',
      'A Tiles pane\'s tile_ids name tiles from GET /api/tiles; photo_feed names a feed or photo pool from GET /api/settings/photos, or is null for the display\'s own.',
    ],
  },
  tile: {
    title: 'tile',
    description: 'A Home Assistant tile: a card on the wall\'s Tiles pane that shows one entity\'s state or attribute, with a label, an icon, friendly words for states and conditions for when it shows.',
    read: 'GET /api/tiles',
    create: 'POST /api/tiles',
    update: 'PUT /api/tiles/{id}',
    notes: [
      'displays is null for every display, or a list of display ids from GET /api/tiles.',
      'icon is one of the named icons in the schema, or a single emoji.',
    ],
  },
  schedule: {
    title: 'schedule',
    description: 'A weekly schedule for what a display shows: entries, each a window of time on some days that runs a playlist of steps (a view, a custom layout or a special day scene, each for some seconds) or turns the screen off, and overrides for particular dates.',
    read: 'GET /api/schedules',
    create: 'POST /api/schedules',
    update: 'PUT /api/schedules/{id}',
    notes: [
      'Times are 24-hour "HH:MM" in the wall\'s time zone; a window whose end is before its start runs past midnight.',
      'A custom step\'s layout is a layout id from GET /api/layouts; a scene step\'s scene is an id from GET /api/special-day-scenes.',
      'Entries must not overlap on the same day.',
    ],
  },
  special_day: {
    title: 'special day',
    description: 'A birthday, anniversary or other day the wall celebrates: its date, whether it repeats, who it is for, and its look (a scene, or its own lead time, takeover, greeting and palette, where null means the scene\'s).',
    read: 'GET /api/special-days',
    create: 'POST /api/special-days',
    update: 'PUT /api/special-days/{id}',
    notes: [
      'scene_id is a scene id from GET /api/special-day-scenes, or null.',
      'Pictures are uploaded separately and are not part of this body.',
    ],
  },
  special_day_scene: {
    title: 'special day scene',
    description: 'A reusable look for special days: how early it shows, whether it takes over the whole wall and from when, its greeting and its palette.',
    read: 'GET /api/special-day-scenes',
    create: 'POST /api/special-day-scenes',
    update: 'PUT /api/special-day-scenes/{id}',
    notes: [
      'A greeting can use the placeholders {who}, {initial}, {years} and {nth}, filled from the day it is used for.',
      'Pictures are uploaded separately and are not part of this body.',
    ],
  },
  photo_pool: {
    title: 'photo pool',
    description: 'A named mix of photo sources for the photo frame: Unsplash searches, collections and topics, Immich albums and the feeds the config sets up.',
    read: 'GET /api/photo-pools',
    create: 'POST /api/photo-pools',
    update: 'PUT /api/photo-pools/{id}',
    notes: ['A feed source names a feed from GET /api/settings/photos; the Unsplash and Immich keys stay in the config and are never part of a pool.'],
  },
  display_preferences: {
    title: 'display\'s preferences',
    description: 'The preferences of one display that can be changed from the settings page (its theme, style, week hours, burn-in shifting, schedule…).',
    read: 'GET /api/settings/preferences',
    create: null,
    update: 'PUT /api/settings/preferences/displays/{id}',
    notes: ['The update body is { "set": { key: value, … } }: only the keys it names change, and they are saved into the config.'],
  },
  shared_preferences: {
    title: 'shared preferences',
    description: 'The preferences every display shares: how long each photo stays, when an empty room turns the screen off, and the brightness policy\'s thresholds.',
    read: 'GET /api/settings/preferences',
    create: null,
    update: 'PUT /api/settings/preferences/shared',
    notes: ['The update body is { "set": { key: value, … } }: only the keys it names change, and they are saved into the config.'],
  },
  calendar: {
    title: 'calendar',
    description: 'A calendar the wall shows events from: an ICS feed or a Home Assistant calendar entity, whom its events are for by default, how names in event titles are found, and rules that give matching events people or an icon.',
    read: 'GET /api/settings/calendar-settings',
    create: 'POST /api/settings/calendars',
    update: 'PUT /api/settings/calendars/{id}',
    notes: [
      'person, and the people in a rule, are ids from GET /api/settings/people (a rule may name a group too).',
      'The ICS address is a secret: leave source.url out to keep the saved one, and it is never returned.',
      'Rules are tried in order and the first with an icon wins. A rule needs people, an icon or both, and something to match on (match, from and to, or days).',
    ],
  },
}

/** What `GET /api/schemas` lists for each kind. */
export interface ConfigKindEntry extends ConfigKindInfo {
  kind: ConfigKind
  /** Where its JSON Schema is. */
  schema: string
}
