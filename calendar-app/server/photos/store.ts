import { basename } from 'node:path'
import { and, eq, isNotNull } from 'drizzle-orm'
import type { CacheRendition, MediaCounts } from '../../shared/photos'
import type { Db } from '../db/client'
import { photoAssets, photoPlaylists, photoRenditions } from '../db/schema'
import type { PhotoAssetRow, PhotoOrientation, PhotoRenditionRow } from '../db/schema'
import type { Playlist } from './playlist'
import type { PhotoListing } from './types'

// The photo tables: what each provider's pool holds (`photo_assets`), which
// rendered files of them are in the cache (`photo_renditions`, one per shape of
// stage), and where each display is in its playlist (`photo_playlists`). Plain reads and writes, all synchronous, so the cache and
// the service can use them without anything else happening in between.

/** The id of a photo in `photo_assets`. */
export function assetId(provider: string, providerAssetId: string): string {
  return `${provider}:${providerAssetId}`
}

/** The most rows written in one statement. */
const BATCH = 200

export interface SyncResult {
  added: number
  removed: number
  /** Cache files the removed photos' renditions pointed at. The caller deletes those nothing else refers to. */
  files: string[]
}

const orientationOf = (width: number, height: number): PhotoOrientation => height > width ? 'portrait' : 'landscape'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type NewAsset = typeof photoAssets.$inferInsert

/** The size a listing gives a photo, with the orientation it makes, or null when it doesn't know. */
function sizeOf({ width, height }: PhotoListing): Pick<PhotoAssetRow, 'width' | 'height' | 'orientation'> | null {
  return width && height && width > 0 && height > 0 ? { width, height, orientation: orientationOf(width, height) } : null
}

/** The row for a photo that is listed for the first time. */
function newAsset(provider: string, item: PhotoListing, now: Date): NewAsset {
  return {
    id: assetId(provider, item.providerAssetId),
    provider,
    providerAssetId: item.providerAssetId,
    ...(sizeOf(item) ?? { width: 0, height: 0, orientation: 'landscape' }),
    kind: item.kind ?? 'photo',
    durationMs: item.durationMs ?? null,
    version: item.version ?? null,
    takenAt: item.takenAt ?? null,
    credit: item.credit ?? null,
    details: item.details ?? null,
    createdAt: now,
  }
}

/** What a listing says differently from the stored row. What the listing leaves out (undefined) stays as it is stored. */
function changesTo(row: PhotoAssetRow, item: PhotoListing): Partial<NewAsset> {
  const size = sizeOf(item)
  const resized = size !== null && (size.width !== row.width || size.height !== row.height)
  // A listing that doesn't say a kind means a photo, so a video that turns into one changes kind too.
  const listed = { takenAt: item.takenAt, credit: item.credit, details: item.details, kind: item.kind ?? 'photo', durationMs: item.durationMs, version: item.version }
  // Compared as text: a date or an object from the database is never the same instance.
  const changed = Object.entries(listed).filter(([key, value]) => value !== undefined && JSON.stringify(value) !== JSON.stringify(row[key as keyof typeof listed]))
  return { ...(resized ? size : {}), ...Object.fromEntries(changed) }
}

/** Forgets the rendered files of a photo, and returns their names. */
function dropRenditions(tx: Tx, id: string): string[] {
  const files = tx.select().from(photoRenditions).where(eq(photoRenditions.assetId, id)).all().map(rendition => rendition.cacheFile)
  tx.delete(photoRenditions).where(eq(photoRenditions.assetId, id)).run()
  return files
}

/** Brings a stored photo up to date with its listing. Returns the cache files that are no longer of it. */
function updateAsset(tx: Tx, row: PhotoAssetRow, item: PhotoListing): string[] {
  const changes = changesTo(row, item)
  // The original is not the file that was transcoded: forget the failure and the renditions made from it.
  const isNewFile = changes.kind !== undefined || (changes.version !== undefined && row.version !== null)
  if (isNewFile) changes.unplayable = null
  const files = isNewFile ? dropRenditions(tx, row.id) : []
  if (Object.keys(changes).length > 0) tx.update(photoAssets).set(changes).where(eq(photoAssets.id, row.id)).run()
  return files
}

/**
 * Makes the stored pool of `provider` match a fresh listing: new photos are
 * added, changed ones updated, and photos no longer listed removed. A listing that doesn't know a photo's size leaves what is stored; a new photo
 * has size 0 until it is first rendered.
 */
export function syncListing(db: Db, provider: string, listing: readonly PhotoListing[], now: Date): SyncResult {
  return db.transaction((tx) => {
    const stored = new Map(tx.select().from(photoAssets).where(eq(photoAssets.provider, provider)).all().map(row => [row.id, row]))
    const listed = new Set<string>()
    const files: string[] = []
    const inserts: NewAsset[] = []

    for (const item of listing) {
      const id = assetId(provider, item.providerAssetId)
      if (listed.has(id)) continue
      listed.add(id)
      const row = stored.get(id)
      if (row) files.push(...updateAsset(tx, row, item))
      else inserts.push(newAsset(provider, item, now))
    }
    for (let i = 0; i < inserts.length; i += BATCH) tx.insert(photoAssets).values(inserts.slice(i, i + BATCH)).run()

    const gone = [...stored.keys()].filter(id => !listed.has(id))
    for (const id of gone) {
      // The renditions would go with the photo anyway; deleted here so their files are known.
      files.push(...dropRenditions(tx, id))
      tx.delete(photoAssets).where(eq(photoAssets.id, id)).run()
    }
    return { added: inserts.length, removed: gone.length, files }
  })
}

/** Every photo in a provider's stored pool. */
export function listPool(db: Db, provider: string): PhotoAssetRow[] {
  return db.select().from(photoAssets).where(eq(photoAssets.provider, provider)).all()
}

/** Notes that a photo could not be made playable, and why. It is left out of the pool until its source changes. */
export function markUnplayable(db: Db, id: string, reason: string): void {
  db.update(photoAssets).set({ unplayable: reason }).where(eq(photoAssets.id, id)).run()
}

/** Every photo that was marked unplayable, for the settings page. */
export function listUnplayable(db: Db): PhotoAssetRow[] {
  return db.select().from(photoAssets).where(isNotNull(photoAssets.unplayable)).all()
}

/** A photo's kind counted in each kind, for a pool's "how many photos, animations and videos". */
export function countKinds(rows: readonly Pick<PhotoAssetRow, 'kind'>[]): MediaCounts {
  const counts: MediaCounts = { photo: 0, animation: 0, video: 0 }
  for (const row of rows) counts[row.kind]++
  return counts
}

/**
 * The bytes the cache holds of each kind of item. A file is counted once, under
 * the kind of the first asset that owns it, so a video's poster and its clip
 * both count as `video` and a file shared by renditions is not added twice.
 */
export function cacheBytesByKind(db: Db): MediaCounts {
  const counts: MediaCounts = { photo: 0, animation: 0, video: 0 }
  const seen = new Set<string>()
  const rows = db
    .select({ cacheFile: photoRenditions.cacheFile, cacheBytes: photoRenditions.cacheBytes, kind: photoAssets.kind })
    .from(photoRenditions)
    .innerJoin(photoAssets, eq(photoAssets.id, photoRenditions.assetId))
    .all()
  for (const row of rows) {
    if (seen.has(row.cacheFile)) continue
    seen.add(row.cacheFile)
    counts[row.kind] += row.cacheBytes
  }
  return counts
}

/**
 * What to call an item on the settings page: its file name (the last part of
 * a path, so no folder shows), else its caption, else its id within the source
 * (also cut to its last part, since a local folder's ids are paths). Never a URL.
 */
export function mediaItemName(row: Pick<PhotoAssetRow, 'details' | 'providerAssetId'>): string {
  const fileName = row.details?.file_name?.trim()
  if (fileName) return basename(fileName)
  const description = row.details?.description?.trim()
  if (description) return description
  return basename(row.providerAssetId)
}

export function getAsset(db: Db, id: string): PhotoAssetRow | undefined {
  return db.select().from(photoAssets).where(eq(photoAssets.id, id)).get()
}

/** The file a photo has in the cache for a shape of stage, if any. */
export function getRendition(db: Db, id: string, rendition: CacheRendition): PhotoRenditionRow | undefined {
  return db.select().from(photoRenditions).where(and(eq(photoRenditions.assetId, id), eq(photoRenditions.rendition, rendition))).get()
}

/** Every rendered file in the cache. */
export function cachedRenditions(db: Db): PhotoRenditionRow[] {
  return db.select().from(photoRenditions).all()
}

export interface RenderedRecord {
  cacheFile: string
  cacheBytes: number
  width: number
  height: number
  orientation: PhotoOrientation
}

/**
 * Notes that a photo is now in the cache in this rendition, and the size and
 * shape its original turned out to have. A rendition stored again keeps when it
 * was last shown.
 */
export function recordCached(db: Db, id: string, rendition: CacheRendition, record: RenderedRecord, now: Date): void {
  const { cacheFile, cacheBytes, ...shape } = record
  db.transaction((tx) => {
    tx.update(photoAssets).set(shape).where(eq(photoAssets.id, id)).run()
    tx.insert(photoRenditions)
      .values({ assetId: id, rendition, cacheFile, cacheBytes, fetchedAt: now })
      .onConflictDoUpdate({ target: [photoRenditions.assetId, photoRenditions.rendition], set: { cacheFile, cacheBytes, fetchedAt: now } })
      .run()
  })
}

/** Notes that a photo's file in this rendition is gone from the cache. */
export function clearCached(db: Db, id: string, rendition: CacheRendition): void {
  db.delete(photoRenditions).where(and(eq(photoRenditions.assetId, id), eq(photoRenditions.rendition, rendition))).run()
}

/** Notes that a display has shown the photo, as the photo and as this rendition of it. */
export function markShown(db: Db, id: string, rendition: CacheRendition, now: Date): void {
  db.update(photoAssets).set({ lastShownAt: now }).where(eq(photoAssets.id, id)).run()
  db.update(photoRenditions).set({ lastShownAt: now }).where(and(eq(photoRenditions.assetId, id), eq(photoRenditions.rendition, rendition))).run()
}

export function loadPlaylist(db: Db, displayId: string, provider: string): Playlist {
  const row = db.select().from(photoPlaylists).where(and(eq(photoPlaylists.displayId, displayId), eq(photoPlaylists.provider, provider))).get()
  if (!row || !Array.isArray(row.order)) return { order: [], position: 0 }
  const order = row.order.filter((id): id is string => typeof id === 'string')
  return { order, position: Math.max(0, Math.min(row.position, order.length)) }
}

export function savePlaylist(db: Db, displayId: string, provider: string, playlist: Playlist, now: Date): void {
  db.insert(photoPlaylists)
    .values({ displayId, provider, order: playlist.order, position: playlist.position, updatedAt: now })
    .onConflictDoUpdate({ target: [photoPlaylists.displayId, photoPlaylists.provider], set: { order: playlist.order, position: playlist.position, updatedAt: now } })
    .run()
}
