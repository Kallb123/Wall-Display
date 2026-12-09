import { SHARED_PHOTO_ID_PATTERN } from '../../shared/display'
import type { Command } from '../../shared/display'
import type { SharedPhotosStatus } from '../../shared/sharing'
import type { ShareConfig } from '../config/schema'
import type { DisplayControl } from '../control/service'
import type { Db } from '../db/client'
import type { CleanedPhoto } from './clean'
import { removeSharedFile, sharedFileExists, writeSharedFile } from './files'
import { photosToPrune } from './keep'
import { sharedPhotosStatus } from './status'
import { deleteShared, getShared, upsertShared } from './store'

// Shared photos as the routes and the photo plugin use them (PR W.1): what happens
// when a share arrives, a photo is deleted, the keep rules run, and the server starts.
// The image work is in clean.ts and the table in store.ts; this puts them together
// with the display control (which holds the share) and the photo service (which
// lists the Shared feed). Nothing here logs a caption or says who shared a photo.

export interface SharingServiceOptions {
  db: Db
  /** The folder the files are kept in. */
  dir: string
  /** The `share` config, asked each time. */
  config: () => ShareConfig
  control: Pick<DisplayControl, 'applyCommand' | 'getState'>
  /** Every display's id. */
  displayIds: () => readonly string[]
  /** Has the photo service list the Shared feed now, and resolves when it has. */
  refreshFeed: () => Promise<void>
  /** For tests. Default: the real time. */
  now?: () => Date
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn'>
}

/** What a share takes. */
export interface ShareRequest {
  displayId: string
  /** Every picture of the upload, cleaned. */
  photos: readonly CleanedPhoto[]
  /** The caption, already trimmed (null for none). */
  caption: string | null
  /** The hold in minutes, null to hold until someone changes the wall, or undefined for the config's. */
  minutes: number | null | undefined
}

export interface SharingService {
  /** Stores the photos, lists the feed, tidies up and puts the share on the display. Answers the stored photos in upload order, without repeats. */
  share: (request: ShareRequest) => Promise<{ id: string, width: number, height: number }[]>
  /** Deletes a photo everywhere: the table, the file, the feed and every display's share. False if there was no such photo. */
  remove: (id: string) => Promise<boolean>
  /** Deletes what is past `keep_days` or over `max_mb`, never a photo a display's share holds nor any in `protect`. Returns the ids deleted. */
  prune: (protect?: Iterable<string>) => Promise<string[]>
  /** At boot: makes every display forget shared photos that are no longer stored. */
  forgetMissing: () => void
  status: () => SharedPhotosStatus
}

export function createSharingService(options: SharingServiceOptions): SharingService {
  const { db, dir, control, refreshFeed, now = () => new Date(), log = console } = options

  /** The ids a display's share holds now, over every display. */
  const held = (): Set<string> => {
    const ids = new Set<string>()
    for (const displayId of options.displayIds()) {
      for (const id of control.getState(displayId).shared?.photos ?? []) ids.add(id)
    }
    return ids
  }

  async function remove(id: string): Promise<boolean> {
    if (!SHARED_PHOTO_ID_PATTERN.test(id) || !deleteShared(db, id)) return false
    removeSharedFile(dir, id)
    // The displays first, so a wall moves on to the share's next photo; then the feed drops the photo and releases its files.
    for (const displayId of options.displayIds()) {
      if (!control.getState(displayId).shared?.photos.includes(id)) continue
      try {
        control.applyCommand(displayId, { type: 'shared_forget', photo: id })
      } catch (error) {
        log.warn(`[share] ${displayId}: could not take a deleted photo off the wall: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    await refreshFeed()
    return true
  }

  async function prune(protect: Iterable<string> = []): Promise<string[]> {
    const config = options.config()
    const due = photosToPrune({ db, keepDays: config.keep_days, maxBytes: config.max_mb * 1024 * 1024, protect: new Set([...protect, ...held()]), now: now() })
    for (const id of due) await remove(id)
    if (due.length > 0) log.info(`[share] ${due.length} old shared ${due.length === 1 ? 'photo' : 'photos'} deleted`)
    return due
  }

  return {
    async share({ displayId, photos, caption, minutes }) {
      const stored = new Map<string, CleanedPhoto>()
      for (const photo of photos) {
        if (!stored.has(photo.id)) stored.set(photo.id, photo)
      }
      const at = now()
      for (const photo of stored.values()) {
        writeSharedFile(dir, photo.id, photo.data)
        upsertShared(db, { id: photo.id, bytes: photo.data.length, width: photo.width, height: photo.height, orientation: photo.orientation, takenAt: photo.takenAt, caption, displayId, now: at })
      }
      await refreshFeed()
      try {
        await prune(stored.keys())
      } catch (error) {
        log.warn(`[share] could not delete old shared photos: ${error instanceof Error ? error.message : String(error)}`)
      }
      const command: Command = { type: 'show_shared', photos: [...stored.keys()], wake: true, ...(minutes === undefined ? {} : { minutes }) }
      control.applyCommand(displayId, command)
      log.info(`[share] ${displayId}: ${stored.size} ${stored.size === 1 ? 'photo' : 'photos'} shared, held ${minutes === undefined ? `${options.config().hold_minutes} min` : minutes === null ? 'until changed' : `${minutes} min`}`)
      return [...stored.values()].map(({ id, width, height }) => ({ id, width, height }))
    },

    remove,
    prune,

    forgetMissing() {
      for (const displayId of options.displayIds()) {
        for (const id of control.getState(displayId).shared?.photos ?? []) {
          if (getShared(db, id) && sharedFileExists(dir, id)) continue
          try {
            control.applyCommand(displayId, { type: 'shared_forget', photo: id })
          } catch (error) {
            log.warn(`[share] ${displayId}: could not take a missing photo off the wall: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
    },

    status() {
      return sharedPhotosStatus({ db, config: options.config(), onShow: held() })
    },
  }
}
