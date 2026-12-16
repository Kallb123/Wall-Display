import { asc, eq } from 'drizzle-orm'
import { MAX_TILES, savedTileSchema } from '../../shared/tiles'
import type { SavedTile, TileBody } from '../../shared/tiles'
import type { Db } from '../db/client'
import { tiles } from '../db/schema'
import type { TileRow } from '../db/schema'
import { slugFor } from '../special-days/rows'

// Reads and writes the Home Assistant tiles (issue 73) that the settings page
// edits. Like the layout store, it only stores: what the wall does with a tile
// is worked out in shared/tiles.ts and the display, and which entities to read
// in server/tiles/service.ts. The tiles are kept in order: a new one goes last,
// and `reorderTiles` sets the order the page asks for.

/**
 * Thrown for a request that is well formed but not allowed: one tile too many
 * (409), or an order that does not name every tile once (400). The routes turn
 * it into the HTTP error. Kept free of h3, so the store can be tested alone.
 */
export class TileError extends Error {
  constructor(message: string, readonly statusCode: 400 | 409) {
    super(message)
    this.name = 'TileError'
  }
}

/** A row as the wire format, or null if what it holds no longer parses. A tile saved when tiles had their own size keeps it in the row; it is dropped, as the layout's Tiles pane now sizes its tiles. */
function toTile(row: TileRow): SavedTile | null {
  try {
    const { size: _size, ...body } = JSON.parse(row.body) as Record<string, unknown>
    const parsed = savedTileSchema.safeParse({
      ...body,
      id: row.id,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    })
    if (parsed.success) return parsed.data
    console.warn(`[tiles] skipping "${row.id}": ${parsed.error.issues[0]!.path.join('.')} ${parsed.error.issues[0]!.message}`)
  } catch (error) {
    console.warn(`[tiles] skipping "${row.id}": ${error instanceof Error ? error.message : String(error)}`)
  }
  return null
}

const present = (tile: SavedTile | null): tile is SavedTile => tile !== null

/** The body as stored: every field but the id. */
const bodyJson = (body: TileBody): string => JSON.stringify(body)

/** Every tile, in the order they are drawn. A stored row that no longer parses is left out with a warning. */
export function listTiles(db: Db): SavedTile[] {
  return db.select().from(tiles).orderBy(asc(tiles.position), asc(tiles.id)).all().map(toTile).filter(present)
}

export function getTile(db: Db, id: string): SavedTile | undefined {
  const row = db.select().from(tiles).where(eq(tiles.id, id)).get()
  return (row && toTile(row)) ?? undefined
}

/** Stores a new tile, last, under a slug of its label, and returns it. Throws `TileError` (409) when there are already `MAX_TILES`. */
export function createTile(db: Db, body: TileBody, now: Date): SavedTile {
  return db.transaction((tx) => {
    const rows = tx.select({ id: tiles.id, position: tiles.position }).from(tiles).all()
    if (rows.length >= MAX_TILES) throw new TileError(`There can be at most ${MAX_TILES} tiles`, 409)
    const row = tx.insert(tiles).values({
      id: slugFor(body.label, new Set(rows.map(other => other.id)), 'tile'),
      position: rows.reduce((last, other) => Math.max(last, other.position + 1), 0),
      body: bodyJson(body),
      createdAt: now,
      updatedAt: now,
    }).returning().get()
    return toTile(row)!
  })
}

/** Replaces everything the editor sets on a tile, keeping its id and place. Null if there is no such tile. */
export function updateTile(db: Db, id: string, body: TileBody, now: Date): SavedTile | null {
  const row = db.update(tiles).set({ body: bodyJson(body), updatedAt: now }).where(eq(tiles.id, id)).returning().get()
  return row ? toTile(row) : null
}

/** Deletes a tile. False if there was none. The others keep their order. */
export function deleteTile(db: Db, id: string): boolean {
  return db.delete(tiles).where(eq(tiles.id, id)).returning({ id: tiles.id }).all().length > 0
}

/** Puts the tiles in the order of `ids`, which must name every tile exactly once (else `TileError`, 400), and returns them in it. */
export function reorderTiles(db: Db, ids: readonly string[]): SavedTile[] {
  db.transaction((tx) => {
    const stored = new Set(tx.select({ id: tiles.id }).from(tiles).all().map(row => row.id))
    const unknown = ids.find(id => !stored.has(id))
    if (unknown !== undefined) throw new TileError(`Unknown tile "${unknown}"`, 400)
    if (new Set(ids).size !== ids.length) throw new TileError('must name each tile once', 400)
    if (ids.length !== stored.size) throw new TileError('must name every tile', 400)
    ids.forEach((id, position) => tx.update(tiles).set({ position }).where(eq(tiles.id, id)).run())
  })
  return listTiles(db)
}
