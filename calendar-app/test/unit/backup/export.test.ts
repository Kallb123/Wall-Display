import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { backupManifestSchema } from '../../../shared/backup'
import { backupFileName, packBackup, readBackup } from '../../../server/backup/export'
import { storeWith } from '../config/storeHelpers'
import { rawConfig } from '../settings/helpers'
import { FULL_ART, NOW, seedSettings, TILE_ART } from './fixtures'

// The export: what it reads, that it passes its own schema, and the zip.

function setup() {
  const context = storeWith(rawConfig({ homeassistant: { url: 'http://ha.local:8123', token: 'HA-TOKEN' } }))
  const { artDir } = seedSettings(context.db)
  return { ...context, artDir }
}

describe('readBackup', () => {
  it('holds the config with secret names, and every setting, and passes its own schema', () => {
    const { db, store } = setup()
    const manifest = readBackup(db, store.raw(), { secrets: false, star_counts: false }, NOW)

    expect(backupManifestSchema.parse(manifest)).toEqual(manifest)
    expect(manifest).toMatchObject({ format: 'wallcal-backup', version: 1, exported_at: NOW.toISOString(), secrets: null, star_counts: null })
    expect(manifest.config.homeassistant).toEqual({ url: 'http://ha.local:8123', token: { $secret: 'homeassistant_token' } })
    expect(manifest.secret_names).toEqual(['homeassistant_token'])
    expect(JSON.stringify(manifest)).not.toContain('HA-TOKEN')
    expect(manifest.layouts.map(layout => layout.name)).toEqual(['Kitchen'])
    expect(manifest.schedules.map(schedule => schedule.name)).toEqual(['Mornings'])
    expect(manifest.tiles.map(tile => tile.label)).toEqual(['Outside'])
    expect(manifest.photo_pools.map(pool => pool.name)).toEqual(['Mountains'])
    expect(manifest.special_day_scenes.map(scene => scene.tile_art)).toEqual([TILE_ART])
    expect(manifest.special_days.map(day => day.full_art)).toEqual([FULL_ART])
    expect(manifest.star_settings).toEqual([{ person_id: 'mum', enabled: true, period: 'week', goal: 5 }])
    expect(manifest.art).toEqual([TILE_ART, FULL_ART].sort())
  })

  it('holds the secrets\' values and the stars only when asked', () => {
    const { db, store } = setup()
    const manifest = readBackup(db, store.raw(), { secrets: true, star_counts: true }, NOW)

    expect(manifest.secrets).toEqual({ homeassistant_token: 'HA-TOKEN' })
    expect(manifest.star_counts).toEqual([{ person_id: 'mum', date: '2026-12-18', count: 3 }])
    expect(backupManifestSchema.safeParse(manifest).success).toBe(true)
  })
})

describe('packBackup', () => {
  it('zips the manifest and the art', () => {
    const { db, store, artDir } = setup()
    const { zip, missing } = packBackup(readBackup(db, store.raw(), { secrets: false, star_counts: false }, NOW), artDir)
    const files = unzipSync(zip)

    expect(missing).toEqual([])
    expect(Object.keys(files).sort()).toEqual([`art/${FULL_ART}`, `art/${TILE_ART}`, 'manifest.json'].sort())
    expect(strFromU8(files[`art/${TILE_ART}`]!)).toBe('tile-art-bytes')
    expect(backupManifestSchema.parse(JSON.parse(strFromU8(files['manifest.json']!))).layouts).toHaveLength(1)
  })

  it('leaves out, and names, art that is missing from the folder', () => {
    const { db, store, artDir } = setup()
    rmSync(join(artDir, TILE_ART))
    const { zip, missing } = packBackup(readBackup(db, store.raw(), { secrets: false, star_counts: false }, NOW), artDir)
    const manifest = JSON.parse(strFromU8(unzipSync(zip)['manifest.json']!)) as { art: string[] }

    expect(missing).toEqual([TILE_ART])
    expect(manifest.art).toEqual([FULL_ART])
  })

  it('names the file by the day', () => {
    expect(backupFileName(NOW)).toBe('wallcal-backup-2026-12-20.zip')
  })
})
