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
  'person',
  'group',
  'calendar',
  'display',
  'camera',
  'trigger',
  'backup',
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
      'fonts sets the font of the clock and of the day numbers across every pane; leave either out for the theme\'s.',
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
    description: 'A birthday, anniversary or other day the wall celebrates: its date, whether it repeats, who it is for, and its look (a scene, or its own lead time, takeover, greeting, palette and full-screen animation, where null means the scene\'s).',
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
    description: 'A reusable look for special days: how early it shows, whether it takes over the whole wall and from when, its greeting, its palette and the full-screen animation it plays.',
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
  person: {
    title: 'person',
    description: 'Someone the wall shows events for: their name and aliases, which decide whose an event is, the colour their events and circle are tinted with, and the letter in the circle. Their id is chosen when they are added and never changes.',
    read: 'GET /api/settings/people',
    create: 'POST /api/settings/people',
    update: 'PUT /api/settings/people/{id}',
    notes: [
      'The update body is { "set": { name, aliases, colour, initial } }: only the keys it names change. This schema is that body.',
      'The create body is { id, name, aliases?, colour, initial? } with id lowercase letters, digits and hyphens, not used by another person or group; initial left out is the first letter of the name.',
      'Names and aliases are unique across people and groups, ignoring case. DELETE /api/settings/people/{id} is refused while a calendar, group or rule names them, and for the last person.',
    ],
  },
  group: {
    title: 'group',
    description: 'A named set of people (the kids): an event for the group is for each member. Its name and aliases are found in event titles like a person\'s.',
    read: 'GET /api/settings/people',
    create: 'POST /api/settings/groups',
    update: 'PUT /api/settings/groups/{id}',
    notes: [
      'The update body replaces the group: this schema, without id. The create body is the same with id (lowercase letters, digits and hyphens, not used by a person or group).',
      'people are person ids from GET /api/settings/people. DELETE /api/settings/groups/{id} is refused while a calendar rule names the group.',
    ],
  },
  calendar: {
    title: 'calendar',
    description: 'A calendar the wall reads events from, an ICS feed or a Home Assistant calendar: its default person, icon, how names in titles pick the people an event is for, and rules that give matching events people or an icon.',
    read: 'GET /api/settings/calendar-settings',
    create: 'POST /api/settings/calendars',
    update: 'PUT /api/settings/calendars/{id}',
    notes: [
      'The update body replaces the calendar: this schema, without id. The create body is the same with id (lowercase letters, digits and hyphens, not used by another calendar).',
      'person and a rule\'s people are ids from GET /api/settings/people (people and groups). The first rule with an icon wins, so order matters.',
      'An ICS address (source.url) is a secret: it is write-only, left out on an update keeps the saved one, and no read gives it back. A Home Assistant source needs Home Assistant set up.',
    ],
  },
  display: {
    title: 'display',
    description: 'A wall display\'s setup: its name, where it starts the first time it runs (view, photo source, auto presence, auto brightness) and its monitor, a Home Assistant media player the app switches to the wall and can turn on and off with the screen. Its id is chosen when it is added and never changes; its look and behaviour are its preferences, which have their own routes.',
    read: 'GET /api/settings/display-settings',
    create: 'POST /api/settings/displays',
    update: 'PUT /api/settings/displays/{id}',
    notes: [
      'The update body replaces name, initial_state and monitor: null or left out removes the last two. The display\'s preferences are kept. This schema is that body.',
      'The create body is the same with id (lowercase letters, digits and hyphens, not used by another display) and optionally copy_preferences_from, the id of a display whose preferences (theme, style, schedule…) the new one starts with; without it the new display has the defaults.',
      'initial_state is only read until the display has stored state. An initial view of photo or week_photo needs a photos block, and photo_source must be one of photo_sources from GET /api/settings/display-settings. A monitor needs Home Assistant (homeassistant in the same answer).',
      'DELETE /api/settings/displays/{id} is refused for the last display and while a timer, trigger or tile names it; the display\'s stored state goes with it.',
    ],
  },
  camera: {
    title: 'camera',
    description: 'A camera feed the wall can show over its view (a doorbell, say), by the address of a feed the wall\'s browser loads itself, such as one from go2rtc. A trigger or the remote puts it up with a set_camera action.',
    read: 'GET /api/settings/home-assistant-settings',
    create: 'POST /api/settings/cameras',
    update: 'PUT /api/settings/cameras/{id}',
    notes: [
      'The update body replaces name, url and kind: this schema. The create body is the same with id (lowercase letters, digits and hyphens, not used by another camera) and url required.',
      'url is write-only: no read gives it back (only its host and path, as where), and left out on an update it keeps the saved one. It must be an address the wall can reach.',
      'kind is page, image or video; left out (auto) it is read from the address: .mp4 or .webm is a video, .mjpeg or a picture is an image, anything else a page in a frame.',
      'DELETE /api/settings/cameras/{id} is refused while a trigger shows the camera.',
    ],
  },
  trigger: {
    title: 'trigger',
    description: 'Something in Home Assistant the wall acts on, such as a doorbell ringing: when an entity changes state, or an event fires on Home Assistant\'s bus, its actions (the commands POST /api/displays/{id}/commands takes) are applied to its displays.',
    read: 'GET /api/settings/home-assistant-settings',
    create: 'POST /api/settings/triggers',
    update: 'PUT /api/settings/triggers/{id}',
    notes: [
      'The update body replaces the trigger: this schema. The create body is the same with id (lowercase letters, digits and hyphens, not used by another trigger).',
      'when sets either entity_id (with optional from and to states) or event_type (with optional event_data the event must contain), not both.',
      'displays left out is every display; otherwise ids from the same answer. A set_camera action names a camera from cameras there. Needs Home Assistant set up.',
    ],
  },
  backup: {
    title: 'backup',
    description: 'Everything an install is set up with, as manifest.json in the zip the export makes: the config as written (each secret as { "$secret": name }), the layouts, schedules, tiles, photo pools, special days and their scenes, the star charts, and the names of the special day art, which is in the zip\'s art/ folder named by the SHA-256 of its bytes.',
    read: 'POST /api/settings/export',
    create: null,
    update: 'POST /api/settings/import',
    notes: [
      'The export\'s body is { secrets, star_counts }, each true or false (false by default): without secrets, secrets is null and the import asks for each one secret_names lists.',
      'The import is a multipart form: file (the zip, or a config.yaml, or a zip with a config.yaml and its secrets.yaml), mode (replace or merge, by id), secrets (JSON of names and values) and apply (true to save). It answers what would change, the secrets it needs and any problems, and saves nothing until there are none.',
      'Both are writes, so they need the PIN when one is set.',
    ],
  },
}

/** What `GET /api/schemas` lists for each kind. */
export interface ConfigKindEntry extends ConfigKindInfo {
  kind: ConfigKind
  /** Where its JSON Schema is. */
  schema: string
}
