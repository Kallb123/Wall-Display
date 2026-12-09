import { copyFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Db } from '../db/client'
import { PhotoProviderError } from '../photos/types'
import type { PhotoListing, PhotoProvider } from '../photos/types'
import { sharedClipName, sharedFileName } from './files'
import { getShared, listShared } from './store'

// The Shared feed (PR W.1): the photos people shared to the wall are a photo source
// like any other, so they are rendered, cached, shown and noted in the history by the
// same pipeline. The listing is the `shared_photos` table and a photo's own id is its
// SHA-256, so the asset id is `shared:<sha256>`. The caption is the photo's credit.
// A video's poster is its stored WebP, and an animation's is its animated WebP (PR W.3); a video's MP4 comes from `fetchClip`.

/** The feed id, which is also the source's name. */
export const SHARED_FEED_ID = 'shared'

export interface SharedProviderOptions {
  db: Db
  /** The folder the files are kept in (`<dir>/<sha256>.webp`). */
  dir: string
}

export function createSharedProvider({ db, dir }: SharedProviderOptions): PhotoProvider {
  return {
    id: SHARED_FEED_ID,
    source: 'shared',
    name: 'Shared',

    list: async (): Promise<PhotoListing[]> => listShared(db).map((row): PhotoListing => ({
      providerAssetId: row.id,
      width: row.width,
      height: row.height,
      takenAt: row.takenAt,
      credit: row.caption ?? null,
      details: row.caption ? { description: row.caption } : null,
      kind: row.kind,
      // The id is a hash of the bytes, so it changes whenever the picture does.
      version: row.id,
    })),

    fetch: async (providerAssetId: string): Promise<Buffer> => {
      const name = sharedFileName(providerAssetId)
      if (!name) throw new PhotoProviderError(SHARED_FEED_ID, 'Not a shared photo')
      try {
        return await readFile(join(dir, name))
      } catch {
        throw new PhotoProviderError(SHARED_FEED_ID, 'The shared photo is no longer stored')
      }
    },

    // A shared video was made into a display-ready MP4 when it was uploaded, so the photo service stores it as it is.
    fetchClip: async (providerAssetId: string, dest: string): Promise<void> => {
      const name = sharedClipName(providerAssetId)
      if (!name || getShared(db, providerAssetId)?.kind !== 'video') throw new PhotoProviderError(SHARED_FEED_ID, 'Not a shared video')
      try {
        await copyFile(join(dir, name), dest)
      } catch {
        throw new PhotoProviderError(SHARED_FEED_ID, 'The shared video is no longer stored')
      }
    },
  }
}
