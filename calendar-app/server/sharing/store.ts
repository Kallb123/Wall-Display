import { count, desc, eq, sql } from 'drizzle-orm'
import type { MediaKind } from '../../shared/photos'
import type { Db } from '../db/client'
import { sharedPhotos } from '../db/schema'
import type { PhotoOrientation, SharedPhotoRow } from '../db/schema'

// The shared photos table (PR W.1): what is stored, newest shared first. Plain
// database access; the files are in files.ts and the rules in service.ts.

export interface SharedPhotoInput {
  id: string
  bytes: number
  width: number
  height: number
  orientation: PhotoOrientation
  /** A still picture, an animated one or a video. Default: a photo. */
  kind?: MediaKind
  /** A video's length in milliseconds; null (the default) for the others. */
  durationMs?: number | null
  takenAt: Date | null
  /** The caption, or null for none. */
  caption: string | null
  displayId: string
  now: Date
}

/**
 * Stores a photo. The same id again is the same picture shared once more: it is
 * moved to the top (`shared_at` is now), the display is the new one, and the caption
 * is replaced when this share gives one and kept when it doesn't.
 */
export function upsertShared(db: Db, input: SharedPhotoInput): void {
  db.insert(sharedPhotos).values({
    id: input.id,
    bytes: input.bytes,
    width: input.width,
    height: input.height,
    orientation: input.orientation,
    kind: input.kind ?? 'photo',
    durationMs: input.durationMs ?? null,
    takenAt: input.takenAt,
    caption: input.caption,
    sharedAt: input.now,
    displayId: input.displayId,
  }).onConflictDoUpdate({
    target: sharedPhotos.id,
    set: {
      sharedAt: input.now,
      displayId: input.displayId,
      ...(input.caption === null ? {} : { caption: input.caption }),
    },
  }).run()
}

/** Every stored photo, newest shared first. */
export function listShared(db: Db): SharedPhotoRow[] {
  return db.select().from(sharedPhotos).orderBy(desc(sharedPhotos.sharedAt), desc(sharedPhotos.id)).all()
}

export function getShared(db: Db, id: string): SharedPhotoRow | undefined {
  return db.select().from(sharedPhotos).where(eq(sharedPhotos.id, id)).get()
}

/** Removes a photo's row. True if there was one. */
export function deleteShared(db: Db, id: string): boolean {
  return db.delete(sharedPhotos).where(eq(sharedPhotos.id, id)).run().changes > 0
}

/** How many photos are stored and what they take up, in bytes. */
export function sharedTotals(db: Db): { count: number, bytes: number } {
  const row = db.select({ count: count(), bytes: sql<number>`coalesce(sum(${sharedPhotos.bytes}), 0)` }).from(sharedPhotos).get()
  return { count: row?.count ?? 0, bytes: Number(row?.bytes ?? 0) }
}
