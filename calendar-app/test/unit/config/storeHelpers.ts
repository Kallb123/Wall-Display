import { vi } from 'vitest'
import { configCopy, configSecrets, configSections } from '../../../server/db/schema'
import type { Db } from '../../../server/db/client'
import { createEventBus } from '../../../server/events/bus'
import type { BusEvents, EventBus } from '../../../server/events/bus'
import { openConfigStore } from '../../../server/config/store'
import { moveInlineSecrets, sectionHashes, sectionsOf } from '../../../server/config/stored'
import { migratedMemoryDb } from '../db/helpers'

/** Puts `raw` (a config as written) and `secrets` in the database as if config.yaml had been copied in from /etc/wallcal, a secret written into it moved out as the copy does. */
export function seedConfig(db: Db, raw: Record<string, unknown>, secrets: Record<string, string> = {}): void {
  const sections = sectionsOf(raw)
  const moved = moveInlineSecrets(sections)
  const now = new Date()
  for (const [key, value] of Object.entries(moved.raw)) db.insert(configSections).values({ key, value, updatedAt: now }).run()
  for (const [name, value] of Object.entries({ ...secrets, ...moved.secrets })) db.insert(configSecrets).values({ name, value, updatedAt: now }).run()
  db.insert(configCopy).values({ id: 1, sourceFile: '/etc/wallcal/config.yaml', baseDir: '/etc/wallcal', sectionHashes: sectionHashes(sections), secretsHash: null, copiedAt: now, updatedAt: now }).run()
}

/** A migrated database holding `raw`, the bus with every `config.updated` collected, and a config store open on it. */
export function storeWith(raw: Record<string, unknown>, secrets: Record<string, string> = {}, env: Record<string, string | undefined> = {}) {
  const handle = migratedMemoryDb()
  seedConfig(handle.db, raw, secrets)
  const bus: EventBus = createEventBus({ error: vi.fn() })
  const configEvents: BusEvents['config.updated'][] = []
  bus.on('config.updated', payload => configEvents.push(payload))
  const open = () => openConfigStore({ db: handle.db, bus, env })
  return { ...handle, bus, configEvents, open, store: open() }
}
