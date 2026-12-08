import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CacheRendition } from '../../shared/photos'
import type { Db } from '../db/client'
import type { RenderedPhoto } from './render'
import type { PhotoOrientation } from '../db/schema'
import { cachedRenditions, clearCached, getRendition, recordCached } from './store'

// The rendered photos on disk (architecture §5.1): named after a hash of their
// bytes, so the same picture is stored once however many assets render to it.
// A photo has one file per rendition (the shape of stage it was drawn for), and
// each is cached, shown and evicted on its own.
// A video's rendition is an `.mp4` in the same folder, named after a hash of its
// bytes like the rest and cached, shown and evicted the same way.
// The cache has a size cap; over it, the photos shown least recently go first,
// and never one a display is showing now. Synchronous on purpose, like the
// special day art files: writing a file, noting it in the database and
// evicting happen in one go, with nothing awaited between, so two photos can't
// interleave between "is this file still used?" and "delete it".

/** The folder under the data directory that holds the photos. */
export const PHOTO_DIR_NAME = 'photos'

/** The only names the photo folder holds, and the only ones that are served or deleted: no paths get in. */
export const PHOTO_FILE_NAME = /^[0-9a-f]{64}\.(?:webp|mp4)$/

/** The folder inside the photo folder where originals are downloaded and frames are cut while transcoding. Emptied at start-up. */
export const WORK_DIR_NAME = '.work'

/** The name a file with these bytes is stored under: their SHA-256 and the extension (`webp` unless it is a video's `mp4`). */
export function photoFileName(data: Buffer, ext: 'webp' | 'mp4' = 'webp'): string {
  return `${createHash('sha256').update(data).digest('hex')}.${ext}`
}

/** What is known about a stored file besides its bytes, noted on the asset: for a video, the source's upright size. */
export interface StoredFileRecord {
  width: number
  height: number
  orientation: PhotoOrientation
}

export interface PhotoCacheOptions {
  db: Db
  dir: string
  /** The size cap in bytes. */
  maxBytes: number
  /** The cache files that must stay: those on a display now, and those about to be. Asked afresh at every eviction. */
  protect: () => ReadonlySet<string>
  /**
   * Whether a transcode is running: its temporary output and its work folder are
   * then left alone by `sweep`, which would otherwise delete them from under it.
   * Default: never.
   */
  busy?: () => boolean
  /** For tests. Default: the real time. */
  now?: () => Date
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn' | 'error'>
}

export interface EvictedRendition {
  id: string
  rendition: CacheRendition
}

export interface PhotoCache {
  /** Whether the file is on disk. */
  has: (file: string) => boolean
  /** Stores a rendered photo for the asset in this rendition, notes it in the database, and evicts if that put the cache over its cap. Returns the file name. */
  store: (assetId: string, rendition: CacheRendition, rendered: RenderedPhoto) => string
  /**
   * Stores a file that is already on disk, such as a transcoded video: `tempPath` must be inside the cache folder
   * and named like `.<something>.tmp` (so a crash leaves nothing `sweep` won't remove). It is hashed by streaming,
   * which is the only thing awaited: it is then renamed into place, recorded, the replaced file released and the
   * cache evicted, all in one go. Returns the file name. The temp file is deleted if this fails.
   */
  storeFile: (assetId: string, rendition: CacheRendition, tempPath: string, record: StoredFileRecord) => Promise<string>
  /** Where originals are downloaded and frames cut while transcoding. Made when asked for; emptied by `sweep`. */
  workDir: () => string
  /** Evicts, least recently shown first, until the cache is under its cap. Returns the renditions evicted. */
  evict: () => EvictedRendition[]
  /** Deletes those of `files` that no rendition refers to and that are not protected. */
  release: (files: Iterable<string>) => void
  /** Deletes files nothing refers to, leftover temporary files and everything in the work folder (the last two not while a transcode is running, see `busy`). */
  sweep: () => void
  /** The bytes the cached files take (a file shared by several renditions counts once). */
  bytes: () => number
}

export function createPhotoCache(options: PhotoCacheOptions): PhotoCache {
  const { db, dir, maxBytes, protect, busy = () => false, now = () => new Date(), log = console } = options

  /** Each file in use, with its size and how many renditions refer to it. */
  function usage() {
    const files = new Map<string, { bytes: number, refs: number }>()
    for (const row of cachedRenditions(db)) {
      const entry = files.get(row.cacheFile) ?? { bytes: row.cacheBytes, refs: 0 }
      entry.refs++
      files.set(row.cacheFile, entry)
    }
    return files
  }

  function remove(file: string): void {
    if (!PHOTO_FILE_NAME.test(file)) return
    try {
      unlinkSync(join(dir, file))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  const cache: PhotoCache = {
    has: file => PHOTO_FILE_NAME.test(file) && existsSync(join(dir, file)),

    store(assetId, rendition, rendered) {
      const file = photoFileName(rendered.data)
      mkdirSync(dir, { recursive: true })
      // Written under a temporary name and renamed, so a crash never leaves half a photo under a real name.
      // Always written, even if the file is there: eviction may have taken it between the check and now.
      const temp = join(dir, `.${file}.${randomBytes(6).toString('hex')}.tmp`)
      try {
        writeFileSync(temp, rendered.data)
        renameSync(temp, join(dir, file))
      } catch (error) {
        rmSync(temp, { force: true })
        throw error
      }
      const before = getRendition(db, assetId, rendition)?.cacheFile
      recordCached(db, assetId, rendition, {
        cacheFile: file,
        cacheBytes: rendered.data.length,
        width: rendered.width,
        height: rendered.height,
        orientation: rendered.orientation,
      }, now())
      // Rendered again to something different: the old file may be nobody's now.
      if (before && before !== file) cache.release([before])
      cache.evict()
      return file
    },

    async storeFile(assetId, rendition, tempPath, record) {
      let file: string
      let bytes: number
      try {
        const hash = createHash('sha256')
        for await (const chunk of createReadStream(tempPath)) hash.update(chunk as Buffer)
        file = `${hash.digest('hex')}.${rendition === 'video' ? 'mp4' : 'webp'}`
        bytes = statSync(tempPath).size
      } catch (error) {
        rmSync(tempPath, { force: true })
        throw error
      }
      // From here to the end nothing is awaited, so no other photo can slip in between "is this file used?" and "delete it".
      try {
        renameSync(tempPath, join(dir, file))
      } catch (error) {
        rmSync(tempPath, { force: true })
        throw error
      }
      const before = getRendition(db, assetId, rendition)?.cacheFile
      recordCached(db, assetId, rendition, { cacheFile: file, cacheBytes: bytes, ...record }, now())
      if (before && before !== file) cache.release([before])
      cache.evict()
      return file
    },

    workDir() {
      const work = join(dir, WORK_DIR_NAME)
      mkdirSync(work, { recursive: true })
      return work
    },

    evict() {
      const files = usage()
      let total = 0
      for (const { bytes } of files.values()) total += bytes
      if (total <= maxBytes) return []

      const keep = protect()
      // Least recently shown first. A rendition never shown counts from when it was fetched.
      const rows = cachedRenditions(db).sort((a, b) => {
        const when = (row: typeof a) => (row.lastShownAt ?? row.fetchedAt).getTime()
        return when(a) - when(b) || a.assetId.localeCompare(b.assetId) || a.rendition.localeCompare(b.rendition)
      })
      const evicted: EvictedRendition[] = []
      for (const row of rows) {
        if (total <= maxBytes) break
        const file = row.cacheFile
        if (keep.has(file)) continue
        clearCached(db, row.assetId, row.rendition)
        evicted.push({ id: row.assetId, rendition: row.rendition })
        const entry = files.get(file)!
        // A file shared with another rendition stays until the last of them goes.
        if (--entry.refs === 0) {
          remove(file)
          total -= entry.bytes
        }
      }
      if (total > maxBytes) {
        log.warn(`[photos] the cache is over its ${Math.round(maxBytes / (1024 * 1024))} MB cap, but what is left is on a display; it will be trimmed when they move on`)
      }
      return evicted
    },

    release(names) {
      const used = new Set(usage().keys())
      const keep = protect()
      for (const file of names) {
        if (!used.has(file) && !keep.has(file)) remove(file)
      }
    },

    sweep() {
      if (!existsSync(dir)) return
      const used = new Set(usage().keys())
      const keep = protect()
      // A running transcode has files that no row refers to yet: its download and frames, and its output under a temporary name.
      const working = busy()
      for (const name of readdirSync(dir)) {
        if (name === WORK_DIR_NAME) {
          // Nothing in it survives a restart: a job that was running is not resumed.
          if (!working) rmSync(join(dir, name), { recursive: true, force: true })
          continue
        }
        const orphan = PHOTO_FILE_NAME.test(name) ? !used.has(name) && !keep.has(name) : !working && name.startsWith('.') && name.endsWith('.tmp')
        if (!orphan) continue
        try {
          unlinkSync(join(dir, name))
        } catch (error) {
          log.warn(`[photos] could not delete ${name}: ${(error as NodeJS.ErrnoException).code ?? 'unknown error'}`)
        }
      }
    },

    bytes() {
      let total = 0
      for (const { bytes } of usage().values()) total += bytes
      return total
    },
  }
  return cache
}
