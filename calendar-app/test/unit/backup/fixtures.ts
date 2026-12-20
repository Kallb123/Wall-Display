import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { customLayoutInputSchema } from '../../../shared/layouts'
import { scheduleInputSchema } from '../../../shared/schedules'
import { tileBodySchema } from '../../../shared/tiles'
import type { Db } from '../../../server/db/client'
import { specialDays, specialDayScenes } from '../../../server/db/schema'
import { createLayout } from '../../../server/layouts/store'
import { createPhotoPool } from '../../../server/photoPools/store'
import { createSchedule } from '../../../server/schedules/store'
import { createScene } from '../../../server/special-days/scenes'
import { createSpecialDay } from '../../../server/special-days/store'
import { adjustStars, saveStarSettings } from '../../../server/stars/store'
import { createTile } from '../../../server/tiles/store'

// One of every setting the backup carries, for the export and import tests.
// The config they need: `BACKUP_CONFIG`, as `rawConfig`'s extra.

/** The config the seeded settings name: the person mum and the local photo folder. */
export const BACKUP_CONFIG = { photos: { local: { path: '/srv/photos' } }, homeassistant: { url: 'http://ha.local:8123', token: 'HA-TOKEN' } }

export const NOW = new Date('2026-12-20T10:00:00Z')
export const TILE_ART_BYTES = 'tile-art-bytes'
export const FULL_ART_BYTES = '<svg xmlns="http://www.w3.org/2000/svg"/>'
// Art is named by the SHA-256 of its bytes, and the import checks that it is.
const hashName = (bytes: string, ext: string) => `${createHash('sha256').update(bytes).digest('hex')}.${ext}`
export const TILE_ART = hashName(TILE_ART_BYTES, 'webp')
export const FULL_ART = hashName(FULL_ART_BYTES, 'svg')

const ARRANGEMENT = { rows: [{ size: 1, panes: [{ component: 'photo', size: 2 }, { component: 'week', size: 3 }] }] }

/** Fills `db` with a layout, schedule, tile, pool, scene and day (with art), star settings and stars. Returns the art folder, with the art in it. */
export function seedSettings(db: Db): { artDir: string } {
  createLayout(db, customLayoutInputSchema.parse({ name: 'Kitchen', landscape: ARRANGEMENT, portrait: ARRANGEMENT, photo_feed: 'local' }), NOW)
  createSchedule(db, scheduleInputSchema.parse({ name: 'Mornings', entries: [{ days: ['mon'], from: '06:30', to: '08:30', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 120 }] } }] }), NOW)
  createTile(db, tileBodySchema.parse({ label: 'Outside', entity_id: 'sensor.outside' }), NOW)
  createPhotoPool(db, { name: 'Mountains', sources: [{ kind: 'feed', feed: 'local' }] }, NOW)
  const scene = createScene(db, { name: 'Birthday', lead: 'week', lead_days: null, takeover: true, greeting: 'Happy {nth} birthday, {who}!', palette: 'sage' }, NOW)
  const day = createSpecialDay(db, { name: 'Mum\'s birthday', month: 3, day: 14, year: null, repeat: 'yearly', scene_id: scene.id, who: 'Mum', person_id: 'mum', since_year: 1980, lead: null, lead_days: null, takeover: null, greeting: null, palette: null }, NOW)
  db.update(specialDayScenes).set({ tileArt: TILE_ART }).where(eq(specialDayScenes.id, scene.id)).run()
  db.update(specialDays).set({ fullArt: FULL_ART }).where(eq(specialDays.id, day.id)).run()
  saveStarSettings(db, 'mum', { enabled: true, period: 'week', goal: 5 }, NOW)
  adjustStars(db, 'mum', '2026-12-18', 3, NOW)

  const artDir = mkdtempSync(join(tmpdir(), 'wallcal-art-'))
  writeFileSync(join(artDir, TILE_ART), TILE_ART_BYTES)
  writeFileSync(join(artDir, FULL_ART), FULL_ART_BYTES)
  return { artDir }
}
