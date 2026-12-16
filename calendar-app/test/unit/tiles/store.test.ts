import { describe, expect, it, vi } from 'vitest'
import { MAX_TILES, tileBodySchema, wallTileOf } from '../../../shared/tiles'
import type { TileBodyInput } from '../../../shared/tiles'
import { tiles } from '../../../server/db/schema'
import { createTileLibrary } from '../../../server/tiles/library'
import { createTile, deleteTile, getTile, listTiles, reorderTiles, TileError, updateTile } from '../../../server/tiles/store'
import { migratedMemoryDb } from '../db/helpers'

// The tile store (issue 73) against a migrated in-memory database, and the
// library that keeps the list in memory.

const NOW = new Date('2026-12-16T12:00:00Z')
const LATER = new Date('2026-12-17T08:30:00Z')

const body = (input: Partial<TileBodyInput> = {}) => tileBodySchema.parse({ label: 'Outside', entity_id: 'sensor.outside', ...input })

describe('the tile store', () => {
  it('stores a tile under a slug of its label, last, and gives it back', () => {
    const { db } = migratedMemoryDb()
    const first = createTile(db, body({ icon: 'thermometer', colour: '#C67139', conditions: [{ type: 'numeric', above: 20 }] }), NOW)
    const second = createTile(db, body({ displays: ['kitchen'] }), NOW)

    expect(first).toEqual({
      id: 'outside',
      label: 'Outside',
      entity_id: 'sensor.outside',
      icon: 'thermometer',
      colour: '#C67139',
      conditions: [{ type: 'numeric', above: 20 }],
      displays: null,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    })
    expect(second.id).toBe('outside-2')
    expect(getTile(db, 'outside-2')!.displays).toEqual(['kitchen'])
    expect(listTiles(db).map(tile => tile.id)).toEqual(['outside', 'outside-2'])
    expect(wallTileOf(first)).toEqual({ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', icon: 'thermometer', colour: '#C67139', conditions: [{ type: 'numeric', above: 20 }] })
  })

  it('falls back to "tile" for a label with nothing to slug', () => {
    const { db } = migratedMemoryDb()
    expect(createTile(db, body({ label: '🌡️' }), NOW).id).toBe('tile')
  })

  it('replaces a tile, keeping its id, place and creation time', () => {
    const { db } = migratedMemoryDb()
    createTile(db, body(), NOW)
    createTile(db, body({ label: 'Door' }), NOW)

    const updated = updateTile(db, 'outside', body({ label: 'Garden', unit: '°C' }), LATER)
    expect(updated).toMatchObject({ id: 'outside', label: 'Garden', unit: '°C', created_at: NOW.toISOString(), updated_at: LATER.toISOString() })
    expect(listTiles(db).map(tile => tile.id)).toEqual(['outside', 'door'])
    expect(updateTile(db, 'nope', body(), LATER)).toBeNull()
  })

  it('deletes a tile', () => {
    const { db } = migratedMemoryDb()
    createTile(db, body(), NOW)
    expect(deleteTile(db, 'outside')).toBe(true)
    expect(deleteTile(db, 'outside')).toBe(false)
    expect(listTiles(db)).toEqual([])
  })

  it('reorders the tiles, and refuses an order that does not name each one once', () => {
    const { db } = migratedMemoryDb()
    for (const label of ['A', 'B', 'C']) createTile(db, body({ label }), NOW)

    expect(reorderTiles(db, ['c', 'a', 'b']).map(tile => tile.id)).toEqual(['c', 'a', 'b'])
    // A new one still goes last.
    createTile(db, body({ label: 'D' }), NOW)
    expect(listTiles(db).map(tile => tile.id)).toEqual(['c', 'a', 'b', 'd'])

    const refused = (ids: string[]) => {
      try {
        reorderTiles(db, ids)
      } catch (error) {
        expect(error).toBeInstanceOf(TileError)
        return (error as TileError).message
      }
      return null
    }
    expect(refused(['a', 'b', 'c', 'x'])).toBe('Unknown tile "x"')
    expect(refused(['a', 'a', 'b', 'c'])).toBe('must name each tile once')
    expect(refused(['a', 'b', 'c'])).toBe('must name every tile')
    expect(listTiles(db).map(tile => tile.id)).toEqual(['c', 'a', 'b', 'd'])
  })

  it(`refuses a tile past ${MAX_TILES}`, () => {
    const { db } = migratedMemoryDb()
    for (let i = 0; i < MAX_TILES; i++) createTile(db, body({ label: `T${i}` }), NOW)
    expect(() => createTile(db, body(), NOW)).toThrow(TileError)
  })

  it('leaves out, with a warning, a stored row that no longer parses', () => {
    const { db } = migratedMemoryDb()
    createTile(db, body(), NOW)
    db.insert(tiles).values({ id: 'broken', position: 5, body: JSON.stringify({ label: 'Broken' }), createdAt: NOW, updatedAt: NOW }).run()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    expect(listTiles(db).map(tile => tile.id)).toEqual(['outside'])
    expect(getTile(db, 'broken')).toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[tiles] skipping "broken": entity_id'))
    warn.mockRestore()
  })

  it('reads a tile saved when tiles had their own size, without it (the layout sizes tiles now)', () => {
    const { db } = migratedMemoryDb()
    db.insert(tiles).values({ id: 'old', position: 0, body: JSON.stringify({ label: 'Old', entity_id: 'sensor.old', size: 'xl', conditions: [], displays: null }), createdAt: NOW, updatedAt: NOW }).run()

    expect(getTile(db, 'old')).toMatchObject({ id: 'old', label: 'Old', entity_id: 'sensor.old' })
    expect(getTile(db, 'old')).not.toHaveProperty('size')
  })
})

describe('the tile library', () => {
  it('loads on start without telling anyone, and tells on a change only', () => {
    const { db } = migratedMemoryDb()
    const onChange = vi.fn()
    const library = createTileLibrary({ load: () => listTiles(db), onChange })
    createTile(db, body(), NOW)
    library.start()
    expect(library.get().map(tile => tile.id)).toEqual(['outside'])
    expect(onChange).not.toHaveBeenCalled()

    library.changed()
    expect(onChange).not.toHaveBeenCalled()

    createTile(db, body({ label: 'Door' }), NOW)
    library.changed()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]![0].map((tile: { id: string }) => tile.id)).toEqual(['outside', 'door'])
  })

  it('keeps the last good list when reading fails', () => {
    const log = { warn: vi.fn(), error: vi.fn() }
    let fail = false
    const library = createTileLibrary({ load: () => { if (fail) throw new Error('disk gone'); return [] }, onChange: vi.fn(), log })
    library.start()
    fail = true
    library.changed()
    expect(library.get()).toEqual([])
    expect(log.warn).toHaveBeenCalledWith('[tiles] reading them failed: disk gone; the last good list is kept')
  })
})
