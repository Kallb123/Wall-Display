import { z } from 'zod'
import { photoInfoSchema } from '../../shared/photos'
import type { PhotoInfo } from '../../shared/photos'

// The photos the wall showed last, so the photo view can go on turning through
// them while the server is out of reach (docs/schedules-plan.md §4.2, PR P.7).
// The display's service worker keeps the files themselves (`wall-photos` in
// public/display-sw.js, the same number of them); this keeps what the view
// needs to show one again: its info (with its credit and date) and the shape of
// box it was rendered for. Kept in `localStorage`, one list per display, newest
// last. Like displayCache.ts, every access is guarded and a bad entry is the
// same as none. Pure: the storage is passed in.

/** How many photos are kept: the service worker keeps as many files. */
export const MAX_KEPT_PHOTOS = 40

/** How long a kept photo stays up offline when no answer from the server has said. */
export const KEPT_PHOTO_DEFAULT_SECONDS = 60

const keptPhotoSchema = z.object({
  orientation: z.enum(['landscape', 'portrait']),
  photo: photoInfoSchema,
})
export type KeptPhoto = z.infer<typeof keptPhotoSchema>

export interface KeptPhotos {
  photos: KeptPhoto[]
  /** The server's photo interval, as of the last answer that said, or null. */
  interval_seconds: number | null
}

const key = (displayId: string) => `wallcal:photos:${displayId}`

/** The display's kept photos. Entries that no longer parse are left out. */
export function loadKeptPhotos(storage: Storage | null | undefined, displayId: string): KeptPhotos {
  try {
    const raw = storage?.getItem(key(displayId))
    if (!raw) return { photos: [], interval_seconds: null }
    const data: unknown = JSON.parse(raw)
    if (typeof data !== 'object' || data === null) return { photos: [], interval_seconds: null }
    const record = data as Record<string, unknown>
    const photos = Array.isArray(record.photos)
      ? record.photos.flatMap((entry) => {
          const parsed = keptPhotoSchema.safeParse(entry)
          return parsed.success ? [parsed.data] : []
        })
      : []
    const interval = typeof record.interval_seconds === 'number' && record.interval_seconds > 0 ? record.interval_seconds : null
    return { photos, interval_seconds: interval }
  } catch {
    return { photos: [], interval_seconds: null }
  }
}

/** Whether a photo can be shown again offline: a still, not a video or an animation, whose file is large and left to the network. */
export function keepable(photo: PhotoInfo): boolean {
  return photo.kind === undefined || photo.kind === 'photo'
}

/**
 * Adds a photo the wall has just shown as the newest, dropping an older entry
 * of the same file and the oldest past `MAX_KEPT_PHOTOS`. A video or an
 * animation is not kept. Returns whether it was saved.
 */
export function keepPhoto(storage: Storage | null | undefined, displayId: string, kept: KeptPhoto, intervalSeconds?: number): boolean {
  if (!storage || !keepable(kept.photo)) return false
  const current = loadKeptPhotos(storage, displayId)
  const photos = [...current.photos.filter(entry => entry.photo.url !== kept.photo.url), { orientation: kept.orientation, photo: kept.photo }].slice(-MAX_KEPT_PHOTOS)
  const data: KeptPhotos = { photos, interval_seconds: intervalSeconds ?? current.interval_seconds }
  try {
    storage.setItem(key(displayId), JSON.stringify(data))
    return true
  } catch {
    return false
  }
}

/**
 * The kept photos to try after `shownUrl` (the one on show, or null), in
 * turn: those of the right shape, from the one after it round to the one
 * before it, the oldest after the newest. The one on show is left out.
 */
export function keptPhotosAfter(kept: readonly KeptPhoto[], orientation: 'landscape' | 'portrait', shownUrl: string | null): PhotoInfo[] {
  const fitting = kept.filter(entry => entry.orientation === orientation).map(entry => entry.photo)
  const at = shownUrl === null ? -1 : fitting.findIndex(photo => photo.url === shownUrl)
  return [...fitting.slice(at + 1), ...fitting.slice(0, Math.max(at, 0))].filter(photo => photo.url !== shownUrl)
}
