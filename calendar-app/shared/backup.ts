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
})
export type BackupManifest = z.output<typeof backupManifestSchema>

/** What an export may hold beyond the settings. */
export interface BackupOptions {
  /** The secrets' values. Off, the backup names them and a new install asks for them. */
  secrets: boolean
  /** Each person's stars by day. */
  star_counts: boolean
}
