import { rmSync } from 'node:fs'
import { SHARED_PHOTO_ID_PATTERN } from '../../shared/display'
import type { Command } from '../../shared/display'
import { SHARE_LIMITS } from '../../shared/sharing'
import type { MediaKind } from '../../shared/photos'
import type { SharedPhotosStatus } from '../../shared/sharing'
import type { ShareConfig } from '../config/schema'
import type { DisplayControl } from '../control/service'
import type { Db } from '../db/client'
import type { PhotoService } from '../photos/service'
import type { Transcoder } from '../photos/transcode'
import { SHARED_FEED_ID } from './provider'
import { cleanSharedPhoto, sniff } from './clean'
import type { CleanedPhoto } from './clean'
import { ShareError } from './errors'
import { emptyWorkFolder, makeWorkFolder, moveSharedClip, removeSharedFile, sharedFileExists, writeSharedFile } from './files'
import { photosToPrune } from './keep'
import { sharedPhotosStatus } from './status'
import { deleteShared, getShared, upsertShared } from './store'
import { inspectVideo, transcodeVideoUpload } from './video'
import type { CleanedVideo, StoredVideo, VideoDeps } from './video'

// Shared photos as the routes and the photo plugin use them (PR W.1): what happens
// when a share arrives, a photo is deleted, the keep rules run, and the server starts.
// The image work is in clean.ts, the video work in video.ts and the table in store.ts;
// this puts them together with the display control (which holds the share) and the
// photo service (which lists the Shared feed and transcodes). An upload is taken in two
// steps (PR W.3): `prepare` does everything that can refuse it, in order of cost, and
// only then transcodes the videos, so a bad file never costs a transcode; `share` stores
// what `prepare` made and puts it on the wall. Nothing here logs a caption or says who shared a photo.

const megabytes = (bytes: number): string => `${Math.round(bytes / (1024 * 1024))} MB`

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
  /** The transcoding tools, or undefined while ffmpeg isn't known to be there. */
  transcoder: () => Transcoder | undefined
  /** Runs a job on the photo service's transcoding queue. */
  runTranscode: PhotoService['runTranscode']
  /** Has the photo service make an item's clip now, and resolves true once it is in the cache. */
  prepareClip: (assetId: string) => Promise<boolean>
  /** `photos.video.max_height`, asked each time. */
  videoMaxHeight: () => number
  /** For tests. Default: the real time. */
  now?: () => Date
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn'>
}

/** One item of an upload, made ready to store: a picture, an animation or a video. */
export type PreparedItem = CleanedPhoto | CleanedVideo

/** What `prepare` made of an upload. */
export interface PreparedShare {
  /** The items in upload order. */
  items: PreparedItem[]
  /** Removes the work folders the videos were made in. Always called when the share is over, whether it worked or not. */
  discard: () => void
}

/** What a share takes. */
export interface ShareRequest {
  displayId: string
  /** Every item of the upload, prepared. */
  items: readonly PreparedItem[]
  /** The caption, already trimmed (null for none). */
  caption: string | null
  /** The hold in minutes, null to hold until someone changes the wall, or undefined for the config's. */
  minutes: number | null | undefined
}

export interface SharingService {
  /**
   * Checks and makes ready the files of an upload: sizes by kind, then every picture
   * cleaned, then every video written and probed, and only then the videos transcoded,
   * one at a time in upload order. The first problem refuses the whole upload with a
   * `ShareError`, before any transcode if it is one of the first three kinds.
   */
  prepare: (files: readonly Buffer[]) => Promise<PreparedShare>
  /**
   * Stores the items, lists the feed, tidies up and puts the share on the display once
   * every video and animation has its clip. Answers the stored items in upload order,
   * without repeats. A video that can't be made playable is left out; if none is left it is a 415.
   */
  share: (request: ShareRequest) => Promise<{ id: string, width: number, height: number, kind: MediaKind }[]>
  /** Deletes a photo everywhere: the table, the file, the feed and every display's share. False if there was no such photo. */
  remove: (id: string) => Promise<boolean>
  /** Deletes what is past `keep_days` or over `max_mb`, never a photo a display's share holds nor any in `protect`. Returns the ids deleted. */
  prune: (protect?: Iterable<string>) => Promise<string[]>
  /** At boot: makes every display forget shared photos that are no longer stored. */
  forgetMissing: () => void
  /** At boot: removes what uploads left in the work folder when the server stopped in the middle of one. */
  emptyWork: () => void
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

  /** A video stored already, with both its files, as video.ts wants to know of it. */
  const storedVideo = (id: string): StoredVideo | null => {
    const row = getShared(db, id)
    if (row?.kind !== 'video' || row.durationMs === null || !sharedFileExists(dir, id, 'video')) return null
    return { bytes: row.bytes, width: row.width, height: row.height, orientation: row.orientation, takenAt: row.takenAt, durationMs: row.durationMs }
  }
  const videoDeps: VideoDeps = {
    transcoder: options.transcoder,
    runTranscode: options.runTranscode,
    maxHeight: options.videoMaxHeight,
    maxSeconds: () => options.config().max_video_seconds,
    stored: storedVideo,
  }

  async function prepare(files: readonly Buffer[]): Promise<PreparedShare> {
    // (a) What each file is, and the limits of its kind, before anything is decoded.
    const videos = files.map(file => sniff(file) === 'video')
    let pictureBytes = 0
    let totalBytes = 0
    files.forEach((file, index) => {
      totalBytes += file.length
      if (videos[index]) {
        if (file.length > SHARE_LIMITS.videoBytes) throw new ShareError(413, `That video is too big. The most is ${megabytes(SHARE_LIMITS.videoBytes)}`)
        return
      }
      if (file.length > SHARE_LIMITS.fileBytes) throw new ShareError(413, `That picture is too large. The most is ${megabytes(SHARE_LIMITS.fileBytes)}`)
      pictureBytes += file.length
    })
    if (pictureBytes > SHARE_LIMITS.totalBytes) throw new ShareError(413, `Those pictures are too large together. The most is ${megabytes(SHARE_LIMITS.totalBytes)}`)
    if (totalBytes > SHARE_LIMITS.videoTotalBytes) throw new ShareError(413, `That upload is too large. The most is ${megabytes(SHARE_LIMITS.videoTotalBytes)}`)

    const folders: string[] = []
    const discard = () => {
      for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
    }
    try {
      // (b) Every picture cleaned, then (c) every video written and probed.
      const items: (PreparedItem | undefined)[] = []
      for (const [index, file] of files.entries()) {
        if (!videos[index]) items[index] = await cleanSharedPhoto(file)
      }
      const inspected = new Map<number, Awaited<ReturnType<typeof inspectVideo>>>()
      for (const [index, file] of files.entries()) {
        if (!videos[index]) continue
        const folder = makeWorkFolder(dir)
        folders.push(folder)
        inspected.set(index, await inspectVideo(file, folder, videoDeps))
      }
      // (d) Only now the work that takes long, one video at a time. The same video twice is made once.
      const made = new Map<string, CleanedVideo>()
      for (const [index, video] of inspected) {
        let done = made.get(video.id)
        if (!done) {
          done = await transcodeVideoUpload(video, videoDeps)
          made.set(video.id, done)
        }
        items[index] = done
      }
      return { items: items as PreparedItem[], discard }
    } catch (error) {
      discard()
      throw error
    }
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

  /** Writes an item's files, and its row. */
  function store(item: PreparedItem, share: { caption: string | null, displayId: string, now: Date }): void {
    const { id, width, height, orientation, takenAt } = item
    const row = { id, width, height, orientation, takenAt, ...share }
    if (item.kind !== 'video') {
      writeSharedFile(dir, id, item.data)
      upsertShared(db, { ...row, bytes: item.data.length, kind: item.kind, durationMs: null })
      return
    }
    // The MP4 is moved in by a rename and the poster written beside it. A video stored before has neither to give.
    if (item.clip !== null) moveSharedClip(dir, id, item.clip)
    if (item.poster !== null) writeSharedFile(dir, id, item.poster)
    upsertShared(db, { ...row, bytes: item.bytes, kind: 'video', durationMs: item.durationMs })
  }

  /** Makes the clip of an item that moves, and says whether the item can be shown. An animation with no clip (no ffmpeg) is shown as its first frame; a video has nothing to show without one. */
  async function canShow({ id, kind }: PreparedItem): Promise<boolean> {
    if (kind === 'photo') return true
    const isPlayable = await options.prepareClip(`${SHARED_FEED_ID}:${id}`)
    return isPlayable || kind === 'animation'
  }

  /** How long a share is held, for the log. */
  function holdLabel(minutes: number | null | undefined): string {
    if (minutes === null) return 'until changed'
    return `${minutes ?? options.config().hold_minutes} min`
  }

  return {
    prepare,

    async share({ displayId, items, caption, minutes }) {
      // The first of each id, in upload order.
      const stored = items.filter((item, index) => items.findIndex(other => other.id === item.id) === index)
      const at = now()
      for (const item of stored) store(item, { caption, displayId, now: at })
      await refreshFeed()
      try {
        await prune(stored.map(item => item.id))
      } catch (error) {
        log.warn(`[share] could not delete old shared photos: ${error instanceof Error ? error.message : String(error)}`)
      }
      // The wall is told once every item that moves has its clip, so the first one is ready when it is shown. A video that can't be played is left out.
      const ready: PreparedItem[] = []
      for (const item of stored) {
        if (await canShow(item)) ready.push(item)
        else log.warn(`[share] ${displayId}: a shared video could not be made ready to play and is left out`)
      }
      if (ready.length === 0) throw new ShareError(415, "That video can't be played")
      const command: Command = { type: 'show_shared', photos: ready.map(item => item.id), wake: true, ...(minutes === undefined ? {} : { minutes }) }
      control.applyCommand(displayId, command)
      log.info(`[share] ${displayId}: ${ready.length} ${ready.length === 1 ? 'item' : 'items'} shared, held ${holdLabel(minutes)}`)
      return ready.map(({ id, width, height, kind }) => ({ id, width, height, kind }))
    },

    remove,
    prune,

    forgetMissing() {
      for (const displayId of options.displayIds()) {
        for (const id of control.getState(displayId).shared?.photos ?? []) {
          const row = getShared(db, id)
          if (row && sharedFileExists(dir, id, row.kind)) continue
          try {
            control.applyCommand(displayId, { type: 'shared_forget', photo: id })
          } catch (error) {
            log.warn(`[share] ${displayId}: could not take a missing photo off the wall: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
    },

    emptyWork: () => emptyWorkFolder(dir),

    status() {
      return sharedPhotosStatus({ db, config: options.config(), onShow: held() })
    },
  }
}
