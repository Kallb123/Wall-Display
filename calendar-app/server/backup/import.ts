import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { ART_NAME, BACKUP_MANIFEST, backupManifestSchema, IMPORT_KINDS } from '../../shared/backup'
import type { BackupManifest, ImportChanges, ImportKind, ImportMode, ImportPreview } from '../../shared/backup'
import type { CustomLayout } from '../../shared/layouts'
import { layoutPhotoFeed } from '../../shared/layouts'
import type { PhotoPool } from '../../shared/photoPools'
import type { Schedule } from '../../shared/schedules'
import type { SpecialDay, SpecialDayScene } from '../../shared/special-days'
import type { SavedTile } from '../../shared/tiles'
import { ConfigError, parseConfigText, parseSecretsText, resolveConfig, secretEnvName } from '../config/load'
import type { AppConfig } from '../config/schema'
import { ConfigRefusedError } from '../config/store'
import type { ConfigStore } from '../config/store'
import { CONFIG_SECTIONS, secretNamesIn } from '../config/stored'
import type { RawConfig } from '../config/stored'
import type { Db } from '../db/client'
import { deleteDisplayState } from '../control/store'
import { configSecrets, customLayouts, photoPools, schedules, specialDays, specialDayScenes, starChartPeople, starCounts, tiles } from '../db/schema'
import { unknownNightLayout } from '../layouts/checks'
import { configuredFeedIds, photoFeedRefusal } from '../layouts/feeds'
import { listLayouts, storedFonts } from '../layouts/store'
import { listPhotoPools } from '../photoPools/store'
import { listSchedules } from '../schedules/store'
import { removeUnreferencedArt, writeArtFile } from '../special-days/files'
import { listScenes } from '../special-days/scenes'
import { listSpecialDays } from '../special-days/store'
import { listTiles } from '../tiles/store'
import { sourceProblems } from '../photoPools/checks'
import { checkScheduleSteps } from '../schedules/checks'
import { unknownDisplay } from '../tiles/body'
import { unknownChosenTile } from '../tiles/layouts'

// The import (issue 207): reads a backup from the export, or a config.yaml
// (alone, or in a zip with its secrets.yaml), works out what it would change
// and what is wrong with it, and only then, in one transaction, saves it all.
//
// `replace` makes the install what the file holds. `merge` lays the file over
// what is here, by id: what the file has wins, and what it doesn't have stays.
// In the config, a list of things with ids (people, calendars, displays,
// cameras, triggers, photo feeds...) is merged by id, and any other section the
// file has replaces this one's. A config.yaml changes only the config.
//
// Everything is checked against everything else as it would be after the
// import: the config with the config's own schema, and the layouts, schedules,
// pools, tiles, special days and star charts against the config and each
// other, as their own routes check them one at a time.

/** The file can't be read, or what it would make is not valid. Nothing was saved. */
export class ImportRefusedError extends Error {
  readonly problems: string[]

  constructor(problems: string[]) {
    super(problems.join('; '))
    this.name = 'ImportRefusedError'
    this.problems = problems
  }
}

// Reading the file ------------------------------------------------------------

/** The largest a file inside the zip may unpack to, and all of them together. */
const MAX_ENTRY_BYTES = 64 * 1024 * 1024
const MAX_TOTAL_BYTES = 512 * 1024 * 1024
const MAX_ENTRIES = 5000

export type IncomingFile =
  | { source: 'backup', manifest: BackupManifest, art: Map<string, Uint8Array> }
  | { source: 'config', config: Record<string, unknown>, secrets: Record<string, string> }

const isZip = (bytes: Uint8Array): boolean => bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && (bytes[2] === 0x03 || bytes[2] === 0x05)

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** Reads what was uploaded: a backup zip, a zip with a config.yaml (and maybe its secrets.yaml), or a config.yaml. Throws `ImportRefusedError` naming each problem. */
export function readImportFile(bytes: Uint8Array): IncomingFile {
  if (bytes.length === 0) throw new ImportRefusedError(['The file is empty'])
  if (!isZip(bytes)) return { source: 'config', config: parseConfig(strFromU8(bytes), 'config.yaml'), secrets: {} }

  let total = 0
  let count = 0
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        const name = baseName(file.name)
        const wanted = file.name === BACKUP_MANIFEST || /^art\/[^/]+$/.test(file.name) || name === 'config.yaml' || name === 'secrets.yaml'
        if (!wanted) return false
        count += 1
        total += file.originalSize
        if (file.originalSize > MAX_ENTRY_BYTES || total > MAX_TOTAL_BYTES || count > MAX_ENTRIES) throw new ImportRefusedError(['The zip is too large to import'])
        return true
      },
    })
  } catch (error) {
    if (error instanceof ImportRefusedError) throw error
    throw new ImportRefusedError([`The zip can't be read: ${error instanceof Error ? error.message : String(error)}`])
  }

  const manifestBytes = files[BACKUP_MANIFEST]
  if (manifestBytes) return readBackupZip(manifestBytes, files)

  const configPath = Object.keys(files).find(path => baseName(path) === 'config.yaml')
  if (!configPath) throw new ImportRefusedError(['The zip holds neither a backup (manifest.json) nor a config.yaml'])
  const folder = configPath.slice(0, configPath.length - 'config.yaml'.length)
  const secretsBytes = files[`${folder}secrets.yaml`]
  let secrets: Record<string, string> = {}
  if (secretsBytes) {
    const parsed = parseSecretsText(strFromU8(secretsBytes), 'secrets.yaml')
    if (parsed.problems.length > 0 || !parsed.secrets) throw new ImportRefusedError(parsed.problems.length > 0 ? parsed.problems : ['secrets.yaml can\'t be read'])
    secrets = parsed.secrets
  }
  return { source: 'config', config: parseConfig(strFromU8(files[configPath]!), 'config.yaml'), secrets }
}

function parseConfig(text: string, file: string): Record<string, unknown> {
  try {
    return parseConfigText(text, file)
  } catch (error) {
    if (error instanceof ConfigError) throw new ImportRefusedError(error.problems)
    throw error
  }
}

function readBackupZip(manifestBytes: Uint8Array, files: Record<string, Uint8Array>): IncomingFile {
  let data: unknown
  try {
    data = JSON.parse(strFromU8(manifestBytes))
  } catch {
    throw new ImportRefusedError(['manifest.json is not JSON'])
  }
  const format = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  if (format.format === 'wallcal-backup' && typeof format.version === 'number' && format.version > 1) {
    throw new ImportRefusedError([`The backup is version ${format.version}, from a newer version of the app: update this install first`])
  }
  const parsed = backupManifestSchema.safeParse(data)
  if (!parsed.success) {
    throw new ImportRefusedError(parsed.error.issues.slice(0, 20).map(issue => `manifest.json ${issue.path.map(String).join('.') || '(the file)'}: ${issue.message}`))
  }
  const manifest = parsed.data
  const art = new Map<string, Uint8Array>()
  const problems: string[] = []
  for (const name of manifest.art) {
    const bytes = files[`art/${name}`]
    if (!bytes) {
      problems.push(`art/${name} is listed in manifest.json but not in the zip`)
      continue
    }
    // An art file is named by its SHA-256, so the name says what the bytes must be.
    if (createHash('sha256').update(bytes).digest('hex') !== name.slice(0, 64)) {
      problems.push(`art/${name} is not the file its name says (the zip may be damaged)`)
      continue
    }
    art.set(name, bytes)
  }
  if (problems.length > 0) throw new ImportRefusedError(problems)
  return { source: 'backup', manifest, art }
}

// What is here ----------------------------------------------------------------

export interface StarSettingsRow { person_id: string, enabled: boolean, period: 'day' | 'week', goal: number | null }
export interface StarCountRow { person_id: string, date: string, count: number }

/** Everything an import can change, as it is now or as it would be. */
export interface SettingsState {
  raw: RawConfig
  layouts: CustomLayout[]
  schedules: Schedule[]
  tiles: SavedTile[]
  photo_pools: PhotoPool[]
  special_day_scenes: SpecialDayScene[]
  special_days: SpecialDay[]
  star_settings: StarSettingsRow[]
  star_counts: StarCountRow[]
}

// Merging ---------------------------------------------------------------------

type Entry = Record<string, unknown>

const isRecord = (value: unknown): value is Entry => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `ours` with `theirs` laid over it by `key`: an item `theirs` has replaces ours in its place, and its new ones follow. */
function mergeBy<T>(ours: readonly T[], theirs: readonly T[], key: (item: T) => string): T[] {
  const incoming = new Map(theirs.map(item => [key(item), item]))
  const kept = ours.map(item => incoming.get(key(item)) ?? item)
  const known = new Set(ours.map(key))
  return [...kept, ...theirs.filter(item => !known.has(key(item)))]
}

/** Whether a section is a list of things with ids, to merge by id. */
const isIdList = (value: unknown): value is Entry[] => Array.isArray(value) && value.every(item => isRecord(item) && typeof item.id === 'string')

/** The config `theirs` laid over `ours` (see the top of the file). */
export function mergeConfig(ours: RawConfig, theirs: Record<string, unknown>): RawConfig {
  const next: Entry = { ...ours }
  for (const [key, value] of Object.entries(theirs)) {
    const current = next[key]
    if (isIdList(current) && isIdList(value)) {
      next[key] = mergeBy(current, value, item => String(item.id))
    } else if (key === 'photos' && isRecord(current) && isRecord(value)) {
      const feeds = isIdList(current.feeds) && isIdList(value.feeds) ? mergeBy(current.feeds, value.feeds, item => String(item.id)) : (value.feeds ?? current.feeds)
      next[key] = { ...value, ...(feeds === undefined ? {} : { feeds }) }
    } else {
      next[key] = structuredClone(value)
    }
  }
  return next as RawConfig
}

// Changes ---------------------------------------------------------------------

/** Two items alike, but for when they were saved. */
function same(a: unknown, b: unknown): boolean {
  const strip = (item: unknown) => isRecord(item) ? { ...item, created_at: undefined, updated_at: undefined } : item
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b))
}

function changesOf<T>(before: readonly T[], after: readonly T[], key: (item: T) => string, name: (item: T) => string): ImportChanges {
  const old = new Map(before.map(item => [key(item), item]))
  const fresh = new Map(after.map(item => [key(item), item]))
  return {
    added: after.filter(item => !old.has(key(item))).map(name),
    changed: after.filter(item => old.has(key(item)) && !same(old.get(key(item)), item)).map(name),
    removed: before.filter(item => !fresh.has(key(item))).map(name),
  }
}

function configChanges(before: RawConfig, after: RawConfig): ImportChanges {
  const keys = [...new Set([...CONFIG_SECTIONS, ...Object.keys(before), ...Object.keys(after)])]
  const has = (raw: RawConfig, key: string) => (raw as Entry)[key] !== undefined
  return {
    added: keys.filter(key => !has(before, key) && has(after, key)),
    changed: keys.filter(key => has(before, key) && has(after, key) && JSON.stringify((before as Entry)[key]) !== JSON.stringify((after as Entry)[key])),
    removed: keys.filter(key => has(before, key) && !has(after, key)),
  }
}

/** The art the scenes and days of a state name. */
export function artOf(state: Pick<SettingsState, 'special_day_scenes' | 'special_days'>): Set<string> {
  const names = new Set<string>()
  const add = (name: string | null | undefined) => {
    if (name && ART_NAME.test(name)) names.add(name)
  }
  for (const scene of state.special_day_scenes) [scene.tile_art, scene.full_art, scene.full_art_portrait, scene.backdrop_art, scene.backdrop_art_portrait].forEach(add)
  for (const day of state.special_days) [day.tile_art, day.full_art, day.full_art_portrait, day.backdrop_art, day.backdrop_art_portrait, day.extra_art, day.extra_art_portrait].forEach(add)
  return names
}

// Checking --------------------------------------------------------------------

/** Names that two items of a kind share, ignoring case: the library's names are unique. */
function sharedNames(kind: string, items: readonly { id: string, name: string }[]): string[] {
  const seen = new Map<string, string>()
  const problems: string[] = []
  for (const item of items) {
    const key = item.name.toLowerCase()
    const other = seen.get(key)
    if (other !== undefined && other !== item.id) problems.push(`Two ${kind} would be called "${item.name}" (${other} and ${item.id}): rename one before importing, or replace instead of merging`)
    seen.set(key, item.id)
  }
  return problems
}

function layoutProblems({ layouts, tiles, photo_pools: pools }: SettingsState, config: AppConfig): string[] {
  const tileIds = tiles.map(tile => tile.id)
  const poolIds = pools.map(pool => pool.id)
  return layouts.flatMap((layout) => {
    const tile = unknownChosenTile(layout, tileIds)
    const feed = photoFeedRefusal(layoutPhotoFeed(layout), config.photos, poolIds, config.share)
    return [
      ...(tile ? [`The layout ${layout.name} shows the tile "${tile.id}", which there would not be`] : []),
      ...(feed ? [`The layout ${layout.name}: ${feed}`] : []),
    ]
  })
}

function scheduleProblems(state: SettingsState, config: AppConfig): string[] {
  const context = {
    layoutIds: state.layouts.map(layout => layout.id),
    photosConfigured: config.photos !== undefined || config.share.enabled,
    feeds: configuredFeedIds(config.photos, state.photo_pools.map(pool => pool.id), config.share),
    specialDayIds: state.special_days.map(day => day.id),
    sceneIds: state.special_day_scenes.map(scene => scene.id),
  }
  return state.schedules.flatMap((schedule) => {
    const problem = checkScheduleSteps(schedule, context)
    return problem ? [`The schedule ${schedule.name}: ${problem}`] : []
  })
}

function tileProblems(tiles: SettingsState['tiles'], config: AppConfig): string[] {
  const displayIds = config.displays.map(display => display.id)
  return tiles.flatMap((tile) => {
    const display = unknownDisplay(tile, displayIds)
    return display === undefined ? [] : [`The tile ${tile.label} is for the display "${display}", which there would not be`]
  })
}

function poolProblems(pools: SettingsState['photo_pools'], config: AppConfig): string[] {
  return pools.flatMap(pool => sourceProblems(pool.sources, config.photos, config.share)
    .filter(Boolean)
    .map(problem => `The photo pool ${pool.name}: ${problem}`))
}

function specialDayProblems(state: SettingsState, personIds: ReadonlySet<string>): string[] {
  const sceneIds = new Set(state.special_day_scenes.map(scene => scene.id))
  return state.special_days.flatMap(({ name, scene_id: scene, person_id: person }) => [
    ...(scene !== null && !sceneIds.has(scene) ? [`The special day ${name} uses the scene "${scene}", which there would not be`] : []),
    ...(person !== null && !personIds.has(person) ? [`The special day ${name} is for the person "${person}", who would not be in the config`] : []),
  ])
}

/** What the config itself names in the library: the layout for a dark room, and each display's schedule. */
function configNameProblems({ layouts, schedules }: SettingsState, config: AppConfig): string[] {
  const night = unknownNightLayout(config.policies.auto_brightness.night_layout, layouts.map(layout => layout.id))
  const scheduleIds = new Set<string | null | undefined>(schedules.map(schedule => schedule.id))
  return [
    ...(night === undefined ? [] : [`The layout for a dark room is "${night}", which there would not be`]),
    ...config.displays
      .filter(display => (display.schedule ?? null) !== null && !scheduleIds.has(display.schedule))
      .map(display => `The display ${display.name} runs the schedule "${display.schedule}", which there would not be`),
  ]
}

/** What is wrong with the settings as they would be, against the config they would have. */
export function settingsProblems(state: SettingsState, config: AppConfig): string[] {
  const personIds = new Set(config.people.map(person => person.id))
  return [
    ...sharedNames('layouts', state.layouts),
    ...sharedNames('schedules', state.schedules),
    ...sharedNames('photo pools', state.photo_pools),
    ...layoutProblems(state, config),
    ...scheduleProblems(state, config),
    ...tileProblems(state.tiles, config),
    ...poolProblems(state.photo_pools, config),
    ...specialDayProblems(state, personIds),
    ...state.star_settings
      .filter(settings => !personIds.has(settings.person_id))
      .map(settings => `The star chart settings are for the person "${settings.person_id}", who would not be in the config`),
    ...configNameProblems(state, config),
  ]
}

// Planning --------------------------------------------------------------------

export interface PlanOptions {
  mode: ImportMode
  /** Secrets typed in for the import, by name. */
  given: Record<string, string>
  /** A secret saved here now, by name, or undefined. */
  saved: (name: string) => string | undefined
  /** The art files in the art folder now. */
  artOnDisk: ReadonlySet<string>
  /** The folder relative paths in the config are read from. */
  baseDir: string
  env: Record<string, string | undefined>
}

export interface ImportPlan {
  preview: ImportPreview
  next: SettingsState
  /** The secrets to save, by name. */
  secrets: Record<string, string>
  /** The art to write, by name. */
  art: Map<string, Uint8Array>
  /** The Pi agents' settings to send once it is saved, by display id: only for displays the new config has. */
  pi: { display_id: string, overrides: Record<string, unknown> }[]
}

const starCountKey = (item: { person_id: string, date: string }) => `${item.person_id}/${item.date}`

/** The settings as they would be. A config.yaml changes only the config. */
function settingsAfter(current: SettingsState, incoming: IncomingFile, mode: ImportMode): SettingsState {
  const theirsConfig = incoming.source === 'backup' ? incoming.manifest.config : incoming.config
  const raw = mode === 'replace' ? structuredClone(theirsConfig) as RawConfig : mergeConfig(current.raw, theirsConfig)
  if (incoming.source === 'config') return { ...current, raw }

  const theirs = incoming.manifest
  const combine = <T>(ours: T[], items: T[], key: (item: T) => string) => mode === 'replace' ? items : mergeBy(ours, items, key)
  const byId = <T extends { id: string }>(ours: T[], items: T[]) => combine(ours, items, item => item.id)
  return {
    raw,
    layouts: byId(current.layouts, theirs.layouts),
    schedules: byId(current.schedules, theirs.schedules),
    tiles: byId(current.tiles, theirs.tiles),
    photo_pools: byId(current.photo_pools, theirs.photo_pools),
    special_day_scenes: byId(current.special_day_scenes, theirs.special_day_scenes),
    special_days: byId(current.special_days, theirs.special_days),
    star_settings: combine(current.star_settings, theirs.star_settings, item => item.person_id),
    // A backup made without the stars leaves the stars here as they are.
    star_counts: theirs.star_counts === null ? current.star_counts : combine(current.star_counts, theirs.star_counts, starCountKey),
  }
}

/** The secrets to save (the file's, then what was typed in, for the names the config will use), and the names still without a value. */
function secretsAfter(raw: RawConfig, incoming: IncomingFile, { given, saved, env }: PlanOptions): { secrets: Record<string, string>, missing: string[] } {
  const used = secretNamesIn(raw)
  const fromFile = incoming.source === 'backup' ? incoming.manifest.secrets ?? {} : incoming.secrets
  const secrets = Object.fromEntries([...Object.entries(fromFile), ...Object.entries(given)].filter(([name, value]) => used.has(name) && value !== ''))
  const isInEnv = (name: string) => (env[secretEnvName(name)] ?? '').trim() !== ''
  const missing = [...used].filter(name => secrets[name] === undefined && saved(name) === undefined && !isInEnv(name)).sort()
  return { secrets, missing }
}

/** What is wrong with the settings as they would be: the config, checked as it would be saved, then everything else against it. */
function problemsAfter(next: SettingsState, secrets: Record<string, string>, missing: readonly string[], { baseDir, env, saved }: PlanOptions): string[] {
  let config: AppConfig
  try {
    config = resolveConfig(next.raw, {
      baseDir,
      env,
      header: 'The imported config is not valid',
      lookup: (name) => {
        const value = secrets[name] ?? saved(name)
        return value !== undefined ? { value } : { missing: 'a value to import' }
      },
    })
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    // A secret that has no value yet is listed as missing, not as a problem.
    return error.problems.filter(problem => !missing.some(name => problem.includes(`secret "${name}" is not set`)))
  }
  return settingsProblems(next, config)
}

/** What the import would add, change and remove of each kind. A config.yaml changes only the config. */
function changesAfter(current: SettingsState, next: SettingsState, incoming: IncomingFile, artOnDisk: ReadonlySet<string>): Record<ImportKind, ImportChanges> {
  const config = configChanges(current.raw, next.raw)
  if (incoming.source === 'config') {
    const none = Object.fromEntries(IMPORT_KINDS.map(kind => [kind, { added: [], changed: [], removed: [] }])) as unknown as Record<ImportKind, ImportChanges>
    return { ...none, config }
  }
  const named = <T extends { id: string, name: string }>(before: T[], after: T[]) => changesOf(before, after, item => item.id, item => item.name)
  const artBefore = artOf(current)
  const artAfter = artOf(next)
  return {
    config,
    layouts: named(current.layouts, next.layouts),
    schedules: named(current.schedules, next.schedules),
    tiles: changesOf(current.tiles, next.tiles, item => item.id, item => item.label),
    photo_pools: named(current.photo_pools, next.photo_pools),
    special_day_scenes: named(current.special_day_scenes, next.special_day_scenes),
    special_days: named(current.special_days, next.special_days),
    star_settings: changesOf(current.star_settings, next.star_settings, item => item.person_id, item => item.person_id),
    star_counts: changesOf(current.star_counts, next.star_counts, starCountKey, item => `${item.person_id} ${item.date}`),
    // What the file brings that isn't here yet, and what nothing would name any more.
    art: {
      added: [...artAfter].filter(name => !artOnDisk.has(name) && incoming.art.has(name)).sort(),
      changed: [],
      removed: [...artBefore].filter(name => !artAfter.has(name)).sort(),
    },
  }
}

/** The Pi agents' settings a backup brings, for the displays there would be. */
function piSettingsFor(raw: RawConfig, incoming: IncomingFile): ImportPlan['pi'] {
  if (incoming.source === 'config' || !Array.isArray(raw.displays)) return []
  const displayIds = (raw.displays as Entry[]).map(display => String(display.id))
  return Object.entries(incoming.manifest.pi_settings ?? {})
    .filter(([id]) => displayIds.includes(id))
    .map(([display_id, overrides]) => ({ display_id, overrides }))
    .sort((a, b) => a.display_id.localeCompare(b.display_id))
}

/** Works out what importing `incoming` into `current` would make, and what is wrong with it. Saves nothing. */
export function planImport(current: SettingsState, incoming: IncomingFile, options: PlanOptions): ImportPlan {
  const { mode } = options
  const next = settingsAfter(current, incoming, mode)
  const { secrets, missing } = secretsAfter(next.raw, incoming, options)
  const pi = piSettingsFor(next.raw, incoming)
  return {
    preview: {
      source: incoming.source,
      mode,
      exported_at: incoming.source === 'backup' ? incoming.manifest.exported_at : null,
      changes: changesAfter(current, next, incoming, options.artOnDisk),
      missing_secrets: missing,
      problems: problemsAfter(next, secrets, missing, options),
      applied: false,
      pi_settings: pi.map(({ display_id, overrides }) => ({ display_id, count: Object.keys(overrides).length, outcome: null, message: null })),
    },
    next,
    secrets,
    art: incoming.source === 'backup' ? incoming.art : new Map(),
    pi,
  }
}

// Saving ----------------------------------------------------------------------

/** Writes the library tables to be `state`, inside the caller's transaction. */
export function writeSettingsTables(db: Pick<Db, 'insert' | 'delete'>, state: SettingsState, now: Date): void {
  const at = (iso: string | undefined) => iso ? new Date(iso) : now
  db.delete(customLayouts).run()
  for (const layout of state.layouts) {
    db.insert(customLayouts).values({
      id: layout.id,
      name: layout.name,
      landscape: JSON.stringify(layout.landscape),
      portrait: JSON.stringify(layout.portrait),
      options: JSON.stringify(layout.options),
      photoFeed: layoutPhotoFeed(layout),
      fonts: storedFonts(layout),
      createdAt: at(layout.created_at),
      updatedAt: at(layout.updated_at),
    }).run()
  }
  db.delete(schedules).run()
  for (const schedule of state.schedules) {
    db.insert(schedules).values({
      id: schedule.id,
      name: schedule.name,
      entries: JSON.stringify(schedule.entries),
      overrides: JSON.stringify(schedule.overrides),
      // A schedule carries no times of its own, so it starts again from now.
      createdAt: now,
      updatedAt: now,
    }).run()
  }
  db.delete(tiles).run()
  state.tiles.forEach((tile, position) => {
    const { id, created_at, updated_at, ...body } = tile
    db.insert(tiles).values({ id, position, body: JSON.stringify(body), createdAt: at(created_at), updatedAt: at(updated_at) }).run()
  })
  db.delete(photoPools).run()
  for (const pool of state.photo_pools) {
    db.insert(photoPools).values({ id: pool.id, name: pool.name, sources: JSON.stringify(pool.sources), createdAt: at(pool.created_at), updatedAt: at(pool.updated_at) }).run()
  }
  // Days point at scenes, so the days go first and come back last.
  db.delete(specialDays).run()
  db.delete(specialDayScenes).run()
  for (const scene of state.special_day_scenes) {
    db.insert(specialDayScenes).values({
      id: scene.id,
      name: scene.name,
      lead: scene.lead,
      leadDays: scene.lead_days,
      tileArt: scene.tile_art,
      takeover: scene.takeover,
      takeoverLead: scene.takeover_lead,
      takeoverLeadDays: scene.takeover_lead_days,
      fullArt: scene.full_art,
      fullArtPortrait: scene.full_art_portrait,
      backdropArt: scene.backdrop_art,
      backdropArtPortrait: scene.backdrop_art_portrait,
      greeting: scene.greeting,
      palette: scene.palette,
      animation: scene.animation,
      updatedAt: at(scene.updated_at),
    }).run()
  }
  for (const day of state.special_days) {
    db.insert(specialDays).values({
      id: day.id,
      name: day.name,
      month: day.month,
      day: day.day,
      year: day.year,
      repeat: day.repeat,
      sceneId: day.scene_id,
      who: day.who,
      personId: day.person_id,
      sinceYear: day.since_year,
      lead: day.lead,
      leadDays: day.lead_days,
      tileArt: day.tile_art,
      takeover: day.takeover,
      takeoverLead: day.takeover_lead,
      takeoverLeadDays: day.takeover_lead_days,
      fullArt: day.full_art,
      fullArtPortrait: day.full_art_portrait,
      backdropArt: day.backdrop_art,
      backdropArtPortrait: day.backdrop_art_portrait,
      greeting: day.greeting,
      palette: day.palette,
      animation: day.animation,
      extraArt: day.extra_art,
      extraArtPortrait: day.extra_art_portrait,
      updatedAt: at(day.updated_at),
    }).run()
  }
  db.delete(starChartPeople).run()
  for (const settings of state.star_settings) {
    db.insert(starChartPeople).values({ personId: settings.person_id, enabled: settings.enabled, period: settings.period, goal: settings.goal, updatedAt: now }).run()
  }
  db.delete(starCounts).run()
  for (const count of state.star_counts) {
    if (count.count > 0) db.insert(starCounts).values({ personId: count.person_id, date: count.date, count: count.count, updatedAt: now }).run()
  }
}

// Reading and applying ----------------------------------------------------------

/** What the install holds now. */
export function readSettingsState(db: Db, raw: RawConfig): SettingsState {
  return {
    raw,
    layouts: listLayouts(db),
    schedules: listSchedules(db),
    tiles: listTiles(db),
    photo_pools: listPhotoPools(db),
    special_day_scenes: listScenes(db),
    special_days: listSpecialDays(db),
    star_settings: db.select().from(starChartPeople).all()
      .map(row => ({ person_id: row.personId, enabled: row.enabled, period: row.period, goal: row.goal })),
    star_counts: db.select().from(starCounts).all()
      .filter(row => row.count > 0)
      .map(row => ({ person_id: row.personId, date: row.date, count: row.count })),
  }
}

export interface ApplyResult {
  /** The config sections that changed. */
  sections: string[]
  /** The displays the import took away. */
  removedDisplays: string[]
}

/**
 * Saves a plan with nothing wrong with it: the new art first (a file no row
 * names yet is harmless), then the library and the config in one transaction,
 * so a refusal leaves everything as it was. Art nothing names any more is
 * deleted afterwards. Throws `ImportRefusedError` if the plan has problems or
 * missing secrets, or the config store refuses it.
 */
export function applyImport(db: Db, store: Pick<ConfigStore, 'raw' | 'write'>, current: SettingsState, plan: ImportPlan, artDir: string, now: Date): ApplyResult {
  if (plan.preview.problems.length > 0) throw new ImportRefusedError(plan.preview.problems)
  if (plan.preview.missing_secrets.length > 0) throw new ImportRefusedError(plan.preview.missing_secrets.map(name => `The secret "${name}" needs a value`))

  const written: string[] = []
  for (const name of plan.preview.changes.art.added) {
    const bytes = plan.art.get(name)
    if (!bytes) continue
    written.push(writeArtFile(artDir, Buffer.from(bytes), name.endsWith('.svg') ? 'svg' : 'webp'))
  }

  let sections: string[] = []
  try {
    db.transaction((tx) => {
      if (plan.preview.source === 'backup') writeSettingsTables(tx, plan.next, now)
      sections = store.write(plan.next.raw, { secrets: plan.secrets })
    })
  } catch (error) {
    // The rows are as they were, so the art just written is named by nothing.
    removeUnreferencedArt(db, artDir, written)
    if (error instanceof ConfigRefusedError) throw new ImportRefusedError(error.problems)
    throw error
  }

  removeUnreferencedArt(db, artDir, artOf(current))
  const displayIds = (raw: RawConfig) => new Set(Array.isArray(raw.displays) ? (raw.displays as Entry[]).map(display => String(display.id)) : [])
  const after = displayIds(plan.next.raw)
  const removedDisplays = [...displayIds(current.raw)].filter(id => !after.has(id))
  for (const id of removedDisplays) deleteDisplayState(db, id)
  return { sections, removedDisplays }
}

/** The secrets saved here, by name. For checking only: never sent anywhere. */
export function savedSecrets(db: Db): Map<string, string> {
  return new Map(db.select().from(configSecrets).all().filter(row => row.value !== '').map(row => [row.name, row.value]))
}

/** The art files in the folder now. */
export function listArtFiles(dir: string): Set<string> {
  try {
    return new Set(readdirSync(dir).filter(name => ART_NAME.test(name)))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set()
    throw error
  }
}
