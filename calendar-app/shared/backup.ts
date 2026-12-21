import { z } from 'zod'
import { customLayoutSchema } from './layouts'
import { photoPoolSchema } from './photoPools'
import { scheduleSchema } from './schedules'
import { specialDaySceneSchema, specialDaySchema } from './special-days'
import { starDateSchema, starSettingsBodySchema } from './stars'
import { savedTileSchema } from './tiles'

// The backup of an install (issue 207): one zip that holds everything the wall
// is set up with, to bring to another install or to this one after a rebuild.
// `manifest.json` is the settings, in the shape below, and `art/` holds the
// special day and scene art they name, by file name. What the wall works out
// or collects for itself is left out: synced events, sync status, display
// state, the photo cache and history, and the photos shared to the wall.
//
// The config is as the database holds it, with `{ "$secret": name }` where a
// secret goes. The secrets' values are left out unless the person asks for
// them; then they are in `secrets`, by name. The star counts are data rather
// than settings, so they are in only when asked for too.

export const BACKUP_FORMAT = 'wallcal-backup'
export const BACKUP_VERSION = 1
export const BACKUP_MANIFEST = 'manifest.json'
export const BACKUP_ART_DIR = 'art'

/** The name an art file is stored under: its SHA-256 and the extension. */
export const ART_NAME = /^[0-9a-f]{64}\.(webp|svg)$/

export const backupStarSettingsSchema = starSettingsBodySchema.extend({ person_id: z.string().min(1) })
export const backupStarCountSchema = z.strictObject({ person_id: z.string().min(1), date: starDateSchema, count: z.number().int().min(0) })

export const backupManifestSchema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  /** ISO 8601. */
  exported_at: z.iso.datetime(),
  /** The config as written, with `{ "$secret": name }` where a secret goes. Checked as a whole config when it is imported. */
  config: z.record(z.string(), z.unknown()),
  /** Every secret the config names, whether its value is in the backup or not. */
  secret_names: z.array(z.string()),
  /** The secrets' values by name, or null when they were left out. */
  secrets: z.record(z.string(), z.string()).nullable(),
  layouts: z.array(customLayoutSchema),
  schedules: z.array(scheduleSchema),
  tiles: z.array(savedTileSchema),
  photo_pools: z.array(photoPoolSchema),
  special_day_scenes: z.array(specialDaySceneSchema),
  special_days: z.array(specialDaySchema),
  /** The star chart settings of each person who has any. */
  star_settings: z.array(backupStarSettingsSchema),
  /** Each person's stars by day, or null when they were left out. */
  star_counts: z.array(backupStarCountSchema).nullable(),
  /** The art files in `art/`. */
  art: z.array(z.string().regex(ART_NAME, 'must be an art file name: 64 hex digits and .webp or .svg')),
  /** The Pi agents' settings changed from the app (issue 219), by display id and setting path: what each agent that had said had in force at the export. Only the agents keep them, so a backup made while an agent was away leaves its out. Missing from backups made before. */
  pi_settings: z.record(z.string(), z.record(z.string().regex(/^[\w.-]{1,128}$/), z.unknown())).optional(),
})
export type BackupManifest = z.output<typeof backupManifestSchema>

/** What an export may hold beyond the settings. */
export interface BackupOptions {
  /** The secrets' values. Off, the backup names them and a new install asks for them. */
  secrets: boolean
  /** Each person's stars by day. */
  star_counts: boolean
}

// Import ------------------------------------------------------------------------

/** Replace everything with what the file holds, or merge it in by id (what the file has wins; what it doesn't have stays). */
export const IMPORT_MODES = ['replace', 'merge'] as const
export type ImportMode = (typeof IMPORT_MODES)[number]

/** What an import adds, changes and takes away of one kind, by name. */
export interface ImportChanges {
  added: string[]
  changed: string[]
  removed: string[]
}

export const IMPORT_KINDS = ['config', 'layouts', 'schedules', 'tiles', 'photo_pools', 'special_day_scenes', 'special_days', 'star_settings', 'star_counts', 'art'] as const
export type ImportKind = (typeof IMPORT_KINDS)[number]

/**
 * `POST /api/settings/import`'s answer: what the file is, what it would change
 * (or changed, once applied), the secrets it needs a value for, and what stops
 * it. Nothing is saved while `problems` or `missing_secrets` has anything in it.
 */
export interface ImportPreview {
  /** A backup from an export, or a config.yaml (with its secrets.yaml, in a zip). */
  source: 'backup' | 'config'
  mode: ImportMode
  /** When the backup was made; null for a config.yaml. */
  exported_at: string | null
  /** By kind. The config's are its top-level sections. A config.yaml changes nothing but the config. */
  changes: Record<ImportKind, ImportChanges>
  /** Secrets the config names that have no value: not in the file, not saved here and not set in the environment. Give them to apply. */
  missing_secrets: string[]
  /** What is wrong with the file, or with the settings it would make. */
  problems: string[]
  applied: boolean
  /** The Pi agents' settings in the backup (issue 219), for each display the imported config has. They are sent to each agent once the rest is saved, as a request it may refuse: `outcome` is null until then. */
  pi_settings: PiSettingsImport[]
}

/** How a display's Pi agent settings fared in an import. */
export interface PiSettingsImport {
  display_id: string
  /** How many settings the backup has for it. */
  count: number
  /** sent: the agent took them; refused: it said why not (`message`); offline: its connection was down; timeout: it didn't answer. */
  outcome: 'sent' | 'refused' | 'offline' | 'timeout' | null
  message: string | null
}
