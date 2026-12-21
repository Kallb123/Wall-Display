import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { BACKUP_ART_DIR, BACKUP_FORMAT, BACKUP_MANIFEST, BACKUP_VERSION } from '../../shared/backup'
import type { BackupManifest, BackupOptions } from '../../shared/backup'
import type { RawConfig } from '../config/stored'
import { secretNamesIn } from '../config/stored'
import type { Db } from '../db/client'
import { configSecrets, starChartPeople, starCounts } from '../db/schema'
import { listLayouts } from '../layouts/store'
import { listPhotoPools } from '../photoPools/store'
import { listSchedules } from '../schedules/store'
import { referencedArt } from '../special-days/files'
import { listScenes } from '../special-days/scenes'
import { listSpecialDays } from '../special-days/store'
import { listTiles } from '../tiles/store'

// The export (issue 207): reads what an install is set up with from the
// database into a `BackupManifest`, and packs it with its art into a zip. See
// shared/backup.ts for what is in it and what is left out.

/** Everything the manifest is made of, read from the database. Secrets only when asked for. */
export function readBackup(db: Db, raw: RawConfig, options: BackupOptions, now: Date, piSettings: Record<string, Record<string, unknown>> = {}): BackupManifest {
  const secretNames = [...secretNamesIn(raw)].sort()
  let secrets: Record<string, string> | null = null
  if (options.secrets) {
    const values = new Map(db.select().from(configSecrets).all().map(row => [row.name, row.value]))
    secrets = Object.fromEntries(secretNames.filter(name => values.has(name)).map(name => [name, values.get(name)!]))
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: now.toISOString(),
    config: structuredClone(raw) as Record<string, unknown>,
    secret_names: secretNames,
    secrets,
    layouts: listLayouts(db),
    schedules: listSchedules(db),
    tiles: listTiles(db),
    photo_pools: listPhotoPools(db),
    special_day_scenes: listScenes(db),
    special_days: listSpecialDays(db),
    star_settings: db.select().from(starChartPeople).all()
      .map(row => ({ person_id: row.personId, enabled: row.enabled, period: row.period, goal: row.goal }))
      .sort((a, b) => a.person_id.localeCompare(b.person_id)),
    star_counts: options.star_counts
      ? db.select().from(starCounts).all()
          .filter(row => row.count > 0)
          .map(row => ({ person_id: row.personId, date: row.date, count: row.count }))
          .sort((a, b) => a.person_id.localeCompare(b.person_id) || a.date.localeCompare(b.date))
      : null,
    art: [...referencedArt(db)].sort(),
    ...(Object.keys(piSettings).length > 0 ? { pi_settings: piSettings } : {}),
  }
}

/**
 * The zip: `manifest.json`, then each art file in `art/`. An art file that is
 * missing from the folder is left out of the zip and the manifest, and named in
 * `missing`, so a backup can still be made of an install that lost one.
 */
export function packBackup(manifest: BackupManifest, artDir: string): { zip: Uint8Array, missing: string[] } {
  const files: Record<string, Uint8Array> = {}
  const missing: string[] = []
  const art: string[] = []
  for (const name of manifest.art) {
    try {
      files[`${BACKUP_ART_DIR}/${name}`] = readFileSync(join(artDir, name))
      art.push(name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      missing.push(name)
    }
  }
  const packed: BackupManifest = { ...manifest, art }
  // The art is WebP or SVG: WebP is compressed already, so it is stored as it is.
  const zip = zipSync({
    [BACKUP_MANIFEST]: [strToU8(`${JSON.stringify(packed, null, 2)}\n`), { level: 6 }],
    ...Object.fromEntries(Object.entries(files).map(([path, data]) => [path, [data, { level: path.endsWith('.svg') ? 6 : 0 }]])),
  })
  return { zip, missing }
}

/** `wallcal-backup-2026-12-20.zip`. */
export function backupFileName(now: Date): string {
  return `wallcal-backup-${now.toISOString().slice(0, 10)}.zip`
}
