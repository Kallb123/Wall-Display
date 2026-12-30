import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { extname, join } from 'node:path'
import type { PhotoSource } from '../../shared/display'
import { PHOTO_SOURCES } from '../../shared/display'
import { photoDetailsSchema } from '../../shared/photoHistory'
import type { PhotoHistoryEntry } from '../../shared/photoHistory'
import { coversBox, PHOTO_SOURCE_NAMES, photoUrl } from '../../shared/photos'
import type { CacheRendition, MediaCounts, MediaKind, PhotoBox, PhotoInfo, PhotoRendition, StageRendition } from '../../shared/photos'
import type { Db } from '../db/client'
import { MAX_UNPLAYABLE_LISTED } from '../../shared/settings'
import type { PhotoMediaItem, PhotoTranscodingStatus, PhotoUnplayableItem } from '../../shared/settings'
import type { PhotoVideoConfig } from '../config/schema'
import type { PhotoAssetRow } from '../db/schema'
import { createPhotoCache } from './cache'
import { isOnShow, listHistory, recordShown } from './history'
import { peek, take } from './playlist'
import type { Random } from './playlist'
import type { PhotoGroup } from './pools'
import { PhotoRenderError } from './render'
import type { RenderedPhoto } from './render'
import { cacheBytesByKind, cachedRenditions, countKinds, getAsset, getRendition, listPool, listUnplayable, loadPlaylist, markShown, markUnplayable, mediaItemName, savePlaylist, syncListing } from './store'
import { createTranscodeQueue, MediaError } from './transcode'
import type { MediaInfo, Transcoder } from './transcode'
import { PhotoProviderError, safePhotoError } from './types'
import type { PhotoProvider } from './types'

// The photo frame's engine (architecture §5.1). It lists each configured
// provider now and then and keeps the pool in the database, and answers
// "what does this display show next?" from a shuffled playlist: the photo is
// fetched and rendered on demand, the one after it is prepared in the
// background, and the cache keeps to its size cap without ever evicting a
// photo that is on a display. A photo is rendered to the shape of the stage that
// asks for it, so the cache holds a landscape and a portrait file per photo, as
// they are wanted. A display that also says the size of the box it draws the
// photo in gets the `cover` rendition (the plain photo, see render.ts) when the
// photo's own shape is close to the box's (`coversBox`), and the composite of
// its stage otherwise. A photo whose size isn't known yet is first rendered as a
// composite, which finds it out, and then judged. The held photos, `markShown`
// and the cache all go by the rendition actually served, so a cover file is
// kept, shown-stamped and evicted like any other. If a provider is down, the
// photos already cached keep rotating. A feed that a display asks for may also
// be a group: a photo pool a person made, which is the union of the photos of
// several providers (see pools.ts). A group has a playlist of its own, keyed by
// its id, and each photo in it is fetched and credited by the provider it
// belongs to. The pools can change while the server runs (`setPools`), which adds
// and removes the providers made for them. Each photo handed out is also noted in
// the photo history (history.ts), which `history` reads back for the remote; a
// failure to note it is logged and never stops the photo being shown.
//
// An item can also move (PR 4.6): a video, or an animated GIF, WebP or PNG when
// ffmpeg is there. It is turned once into a small silent MP4 by a queue that
// runs one transcode at a time, and is shown only once that file is in the
// cache: until then the playlist passes it over (it keeps its place) and asks for
// its transcode, so a display never waits for one. Its still image, the poster
// that `url` carries, is cut from the MP4 for a video and rendered from the
// original for an animation, and goes through the same renditions as a photo.
// The answer says the item's kind, the MP4's address, how long it plays and
// whether it loops. A clip that ffmpeg can't read is marked unplayable and left
// out of the pool until its source changes; one that fails because the provider
// is down is tried again a little later. A video of a provider that can hand out
// a clip that is ready (`fetchClip`, the Shared feed's) is stored as it is, after
// a probe for its length, and not transcoded again. A share shows an item that
// moves by making its clip first, ahead of the rotation's own (`prepareClip`, on
// the same queue), and plays a video once, whatever `loop_short` says. Everything it touches comes in through
// the options, so a test uses a fake provider, a fake transcoder, fake timers and an in-memory database.

export interface PhotoServiceOptions {
  db: Db
  /** The photo cache folder. */
  dir: string
  /** The providers that are set up in the config. Pool providers come later, with `setPools`. */
  providers: readonly PhotoProvider[]
  /** The cache's size cap in bytes. */
  maxBytes: number
  /** Show a display only photos of its own shape (`photos.match_orientation`, or the older `landscape_only`). */
  matchOrientation: boolean
  /** Turns the bytes of a photo into the image to cache, drawn for the shape of stage. Injected so the service doesn't load sharp until a photo needs it. */
  render: (input: Buffer, rendition: PhotoRendition) => Promise<RenderedPhoto>
  /** How a video is made fit to play (`photos.video`). Default: the config's own defaults. */
  video?: PhotoVideoConfig
  /** The current seconds between photos, which decides whether a short video loops. Default: 15. */
  intervalSeconds?: () => number
  /**
   * The tools that make videos and animations play, or undefined while ffmpeg is
   * not known to be there: videos are then left out of the pool and an animation
   * is shown as its first frame. Asked each time, so it can become available after boot.
   */
  transcoder?: () => Transcoder | undefined
  /** The time between listings of each provider's pool. Default: 10 minutes. */
  refreshIntervalMs?: number
  /** For tests. Default: `Math.random`. */
  random?: Random
  /** For tests. Default: the real time. */
  now?: () => Date
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn' | 'error'>
}

/** How a provider is doing, for the settings page. Neither message holds a URL or a key. */
export interface PhotoProviderStatus {
  /** The feed id. */
  id: string
  source: PhotoSource
  /** The feed's name, or the source's own name when it has none. */
  name: string
  /** Photos in the pool, as last listed. */
  photos: number
  /** The same, by kind: stills, animations and videos. */
  kinds: MediaCounts
  /** How many of them are in the cache now, in at least one rendition. */
  cached: number
  last_success_at: string | null
  last_error: string | null
}

/** What the settings page shows besides the providers: the cache by kind, the transcoding queue and the items that can't be played. */
export interface PhotoServiceStatus {
  providers: PhotoProviderStatus[]
  cache_bytes: number
  cache_by_kind: MediaCounts
  transcoding: PhotoTranscodingStatus
  /** The first `MAX_UNPLAYABLE_LISTED`, by feed name then item name. */
  unplayable: PhotoUnplayableItem[]
  unplayable_count: number
}

export interface PhotoService {
  /** Prepares the cache folder and lists every provider, without waiting for the answer. */
  start: () => void
  /** Cancels the next listing and ignores whatever is still in flight. */
  stop: () => void
  /** The providers that are set up. */
  configured: () => PhotoSource[]
  /**
   * Lists one provider now, whatever its interval says, and resolves when its pool
   * in the database is up to date: the Shared feed after a photo was added or
   * deleted. An unknown feed does nothing. Never rejects.
   */
  refreshFeed: (feedId: string) => Promise<void>
  /**
   * Hands a display one named photo (the one a share is on) the way `next` hands
   * the next one: rendered and cached for the stage's `rendition` (and `box`), noted
   * in the photo history, and held so it isn't evicted. It touches no playlist. Null
   * when the photo isn't in the pool (it was deleted) or can't be shown. Asking again
   * for the photo the display already has on show adds no second history entry.
   * Never rejects.
   */
  showShared: (displayId: string, assetId: string, rendition?: StageRendition, box?: PhotoBox) => Promise<PhotoInfo | null>
  /**
   * Runs `job` on the transcoding queue, so there is still only one transcode at a
   * time on the whole server, ahead of every clip being made for the rotation
   * (someone is waiting for it), and resolves with what it returns. For a video
   * shared to the wall, turned into its clip as it is uploaded (PR W.3). Rejects
   * with a `MediaError` coded `unavailable` when there is no ffmpeg, `aborted`
   * when the service stops before or while it runs, and with whatever `job` throws.
   */
  runTranscode: <T>(job: (tools: Transcoder, signal: AbortSignal) => Promise<T>) => Promise<T>
  /**
   * Makes sure an item that moves (a video, or an animation while ffmpeg is there)
   * has its clip in the cache, making it now, ahead of the clips being made for the
   * rotation, if it isn't. Resolves true once it is there, false when it can't be
   * (not an item that moves, no ffmpeg, a file that can't be played, the provider
   * down, or the service stopped). Never rejects.
   */
  prepareClip: (assetId: string) => Promise<boolean>
  /**
   * Lists the providers that are due now. Never rejects. If a listing is under
   * way it waits for that one. With `force` every provider is listed, whatever
   * its own interval says (the settings page's button).
   */
  refresh: (options?: { force?: boolean }) => Promise<void>
  /**
   * Moves the display on to its next photo and answers it, or null if there is
   * nothing to show. The feed is the first of `preferred` (most specific first:
   * a schedule window's, the layout's, the display's own) that is set up (a
   * provider's id, or a group's with at least one member running), otherwise the
   * first source that is. The image is rendered for the `rendition` of stage the display
   * has (landscape unless it says otherwise), or, if `box` (the size of what it
   * is drawn in) is given and the photo is close to its shape, as the plain
   * photo to be cropped to the box. Never rejects.
   */
  next: (displayId: string, preferred: string | readonly string[], rendition?: StageRendition, box?: PhotoBox) => Promise<PhotoInfo | null>
  /**
   * Replaces the providers run for photo pools, and the groups (the pools
   * themselves). A provider whose id is already running keeps its instance, and
   * its state with it. New ones are listed at once (only they, not everything),
   * and the promise resolves when that is done. Removed ones have their photos
   * dropped from the database and their files released, unless the id is also
   * one of the providers the service was made with.
   */
  setPools: (pools: { providers: readonly PhotoProvider[], groups: readonly PhotoGroup[] }) => Promise<void>
  /**
   * The photos a display was handed lately, newest first, as the remote lists
   * them. A photo's image is given only while its file is still in the cache,
   * and the feed's name only while the feed is still set up.
   */
  history: (displayId: string, limit: number) => PhotoHistoryEntry[]
  status: () => PhotoServiceStatus
  /** Resolves when the background preparation of next photos has finished. For tests. */
  idle: () => Promise<void>
}

export const REFRESH_INTERVAL_MS = 10 * 60 * 1000

/** Places on the transcoding queue: an upload someone is waiting on goes first, then a clip a share is about to show, then the rotation's own (0). */
const UPLOAD_PRIORITY = 20
const SHARE_CLIP_PRIORITY = 10

/** How long a clip that failed for want of its provider is left alone before it is tried again. */
const TRANSCODE_RETRY_MS = 60 * 1000

const DEFAULT_VIDEO: PhotoVideoConfig = { max_seconds: 60, long: 'trim', loop_short: false, max_height: 1080 }

/** Why a photo can't be had when a listing took it out of the pool while it was being chosen: not a failure of the provider. */
const LEFT_THE_POOL = new Error('The photo is no longer in the pool')

/** A video's still was asked for before its clip was in the cache (or after it was evicted): not a failure of anyone. */
const NOT_READY = new Error('The clip is not in the cache yet')

/** Whether an item could not be shown for a reason of its own, which says nothing of its provider. */
const isPassedOver = (error: unknown): boolean => error === LEFT_THE_POOL || error === NOT_READY

/** A provider whose videos are clips already. */
type ClipProvider = PhotoProvider & Required<Pick<PhotoProvider, 'fetchClip'>>
const hasClips = (provider: PhotoProvider): provider is ClipProvider => provider.fetchClip !== undefined

/** What a clip was made from, and how long it plays. */
interface MadeClip {
  info: MediaInfo
  playedMs: number
}

/** How many photos `next` tries before it gives up: a few bad ones in a row shouldn't blank the frame, but a pool of bad ones shouldn't spin. */
const MAX_ATTEMPTS = 8

/** A photo a display has or is about to have, in one rendition, and the file it was in the cache as. */
interface Held {
  id: string
  rendition: CacheRendition
  file: string | null
}

/** A photo in the cache in one rendition. */
interface Cached {
  asset: PhotoAssetRow
  file: string
  /** The rendition the file is of: the one asked for, or `cover` if the photo is close to the box's shape. */
  rendition: PhotoRendition
}

/** What `choose` settles on: the playlist's key, and the providers the photos come from. */
interface Chosen {
  key: string
  members: PhotoProvider[]
}

interface ProviderState {
  lastSuccessAt: Date | null
  lastError: string | null
  /** The failure last logged, so the same one is not logged at every listing. */
  loggedError: string | null
}

export function createPhotoService(options: PhotoServiceOptions): PhotoService {
  const { db, providers: staticProviders, matchOrientation, render, refreshIntervalMs = REFRESH_INTERVAL_MS, random = Math.random, now = () => new Date(), log = console, video = DEFAULT_VIDEO, intervalSeconds = () => 15, transcoder = () => undefined } = options
  let started = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let refreshing: Promise<void> | undefined

  /** The providers run for photo pools, which `setPools` replaces. The ones set up in the config are `staticProviders`. */
  let poolProviders: PhotoProvider[] = []
  let groups: readonly PhotoGroup[] = []
  const everyProvider = (): PhotoProvider[] => [...staticProviders, ...poolProviders]
  const providerById = (id: string): PhotoProvider | undefined => everyProvider().find(provider => provider.id === id)
  const newState = (): ProviderState => ({ lastSuccessAt: null, lastError: null, loggedError: null })
  const states = new Map(staticProviders.map(provider => [provider.id, newState()]))
  /** Listings of providers added by `setPools` that are under way. */
  const listingNew = new Set<Promise<void>>()
  /**
   * The photo each display shows now, and the one it will be shown next (being
   * prepared): neither may be evicted. The file is kept too, because the photo
   * can leave the pool (and its row go) while it is still on the display. Keyed
   * by display and rendition, because a wall and a phone of another shape on
   * one display each have a photo of their own.
   */
  const shown = new Map<string, Held>()
  const upcoming = new Map<string, Held>()
  /** Photos being fetched and rendered right now, by `${id}:${rendition}`. */
  const working = new Map<string, Held>()
  /** Photos that could not be rendered, left out until the server restarts. */
  const broken = new Set<string>()
  const fetching = new Map<string, Promise<Cached>>()
  const background = new Set<Promise<unknown>>()
  const queues = new Map<string, Promise<unknown>>()

  /** Why clips could not be transcoded, noted so the same failure is logged once; and when a clip whose provider failed may be tried again. */
  const loggedTranscodes = new Set<string>()
  const retryAfter = new Map<string, number>()
  /** How long a video plays when its source didn't say, learnt from the transcoded file. Only kept in memory. */
  const playedLength = new Map<string, number>()
  /** The clips waiting to be made or being made, so whoever needs one can wait for it (`prepareClip`). Settled when the job ends. */
  const clipJobs = new Map<string, { promise: Promise<void>, settle: () => void }>()
  /** The uploads waiting on the queue, each the way to reject its caller if the service stops before it runs. */
  const uploadJobs = new Set<() => void>()
  // Every failure a job expects is handled in the job; this is for the one it doesn't.
  const queue = createTranscodeQueue({
    onError: (key, error) => {
      if (!stopped) log.error(`[photos] ${key}: transcoding failed unexpectedly: ${safePhotoError(error)}`)
    },
  })

  const held = () => [...shown.values(), ...upcoming.values()]
  const cache = createPhotoCache({
    db,
    dir: options.dir,
    maxBytes: options.maxBytes,
    now,
    log,
    // The running job's download, frames and temporary output are not on any row yet.
    busy: () => queue.current() !== null,
    protect: () => {
      const files = new Set<string>()
      for (const { id, rendition, file } of [...held(), ...working.values()]) {
        // For a photo being rendered right now, the file it has is the one about to be replaced.
        if (file) files.add(file)
        const current = getRendition(db, id, rendition)?.cacheFile
        if (current) files.add(current)
        // An item that moves is shown from its clip as well as its poster, and a transcode in progress replaces the clip.
        const clip = getRendition(db, id, 'video')?.cacheFile
        if (clip) files.add(clip)
      }
      return files
    },
  })

  /** Whether an item is shown as a clip: a video always, an animation when there is something to turn it into one. */
  const moves = (row: PhotoAssetRow): boolean => row.kind === 'video' || (row.kind === 'animation' && transcoder() !== undefined)

  /** How long a video plays, in ms: its length, cut to `max_seconds` when long clips are trimmed. Null when not known. */
  function playedMs(row: PhotoAssetRow): number | null {
    if (row.kind !== 'video') return null
    if (row.durationMs === null) return playedLength.get(row.id) ?? null
    return video.long === 'trim' && row.durationMs > video.max_seconds * 1000 ? video.max_seconds * 1000 : row.durationMs
  }

  /**
   * What a display gets: the first of `preferred` that is set up, otherwise the
   * first provider of the first source that is. A provider is a feed of its own
   * (a pool of its photos); a group is the union of its running members. The key
   * names the playlist.
   */
  function choose(preferred: string | readonly string[]): Chosen | undefined {
    const wanted: readonly string[] = typeof preferred === 'string' ? [preferred] : preferred
    for (const id of wanted) {
      const found = providerById(id)
      if (found) return { key: found.id, members: [found] }
      const group = groups.find(candidate => candidate.id === id)
      const members = group?.members.map(member => providerById(member)).filter((member): member is PhotoProvider => member !== undefined) ?? []
      if (group && members.length > 0) return { key: group.id, members }
    }
    const first = PHOTO_SOURCES.map(source => staticProviders.find(provider => provider.source === source)).find(Boolean)
    return first && { key: first.id, members: [first] }
  }

  /** The id of the provider a photo belongs to: asset ids are `<provider>:<its own id>`, and a provider id has no colon. */
  const providerIdOf = (assetId: string): string => assetId.slice(0, assetId.indexOf(':'))

  /**
   * The photos that may be shown from these providers now (one, or the members of
   * a group). Photos of the other shape are not taken out (`fits` passes them
   * over instead), so they keep their place in the playlist for a display of
   * their own shape.
   */
  function poolOf(members: readonly PhotoProvider[]): string[] {
    const tools = transcoder()
    // A clip that can't be played (or is too long, with `long: skip`) is left out; so are all videos while there is no ffmpeg.
    const playable = (row: PhotoAssetRow): boolean => {
      if (broken.has(row.id) || row.unplayable !== null) return false
      if (row.kind !== 'video') return true
      return !!tools && !(video.long === 'skip' && row.durationMs !== null && row.durationMs > video.max_seconds * 1000)
    }
    return members.flatMap(provider => listPool(db, provider.id)).filter(playable).map(row => row.id)
  }

  /** Whether a photo may be shown on a stage of this shape: always, unless the shapes are to match. */
  const fits = (id: string, rendition: StageRendition): boolean => {
    if (!matchOrientation) return true
    const row = getAsset(db, id)
    // A photo whose size isn't known yet is tried, and judged once it has been rendered.
    return !!row && (row.width === 0 || row.orientation === rendition)
  }

  const isCached = (id: string, rendition: PhotoRendition): boolean => {
    const file = getRendition(db, id, rendition)?.cacheFile
    return !!file && cache.has(file)
  }

  /** Whether the item's clip is in the cache. */
  const clipFile = (id: string): string | null => {
    const file = getRendition(db, id, 'video')?.cacheFile
    return file && cache.has(file) ? file : null
  }

  /**
   * Whether an item can be shown now. A still always can; an item that moves only once its clip is
   * cached, and otherwise its transcode is asked for (at most `allowance` of them for one
   * look through the playlist, so a pool of clips is not all queued by one pick). The playlist passes
   * over the ones that are not ready and they keep their place.
   */
  function clipsReady(allowance = 2): (id: string) => boolean {
    let left = allowance
    return (id) => {
      const row = getAsset(db, id)
      if (!row || !moves(row) || clipFile(id)) return true
      if (left > 0) {
        left--
        requestClip(id)
      }
      return false
    }
  }

  /**
   * The rendition to show a photo in: `cover` if its shape is close to the box's,
   * otherwise the stage's. Null when that can't be said yet because its size isn't
   * known. Without a box it is always the stage's, as for an older page.
   */
  function variantOf(id: string, rendition: StageRendition, box: PhotoBox | undefined): PhotoRendition | null {
    if (!box) return rendition
    const row = getAsset(db, id)
    if (!row) return rendition
    if (row.width === 0) return null
    return coversBox(row, box) ? 'cover' : rendition
  }

  /**
   * Whether a file this photo can be shown from is in the cache already: its
   * `cover` file if it is close to the box's shape, or else the stage's composite,
   * which serves just as well when the cover file can't be made (an unknown size
   * counts as no, unless the stage's file is, which has told its size).
   */
  const isReady = (id: string, rendition: StageRendition, box: PhotoBox | undefined): boolean => {
    const variant = variantOf(id, rendition, box)
    return isCached(id, rendition) || (variant !== null && isCached(id, variant))
  }

  /** The photo's composite for the stage, if it is in the cache: what is shown when its cover file can't be had. */
  function cachedComposite(id: string, rendition: StageRendition): Cached | null {
    const row = getAsset(db, id)
    const file = getRendition(db, id, rendition)?.cacheFile
    return row && file && cache.has(file) ? { asset: row, file, rendition } : null
  }

  // -------------------------------------------------------------------------
  // Listing

  /**
   * Lists one provider, unless its last successful listing is newer than the
   * interval it asks for (a rate-limited source such as Unsplash is not listed at
   * every tick). Nothing is skipped on the first listing, which has no success
   * yet, nor after a failure, which is retried at the next tick.
   */
  async function refreshProvider(provider: PhotoProvider, force: boolean): Promise<void> {
    const state = states.get(provider.id)!
    if (!force && provider.refreshIntervalMs !== undefined && state.lastSuccessAt && now().getTime() - state.lastSuccessAt.getTime() < provider.refreshIntervalMs) return
    try {
      const listing = await provider.list()
      // A provider taken away by `setPools` while it was listed must not bring its photos back.
      if (stopped || !everyProvider().includes(provider)) return
      const result = syncListing(db, provider.id, listing, now())
      // Files of photos that have gone, and any a display was still showing, go once it moves on.
      cache.release(result.files)
      state.lastSuccessAt = now()
      state.lastError = null
      if (state.loggedError !== null) log.info(`[photos] ${provider.id}: working again`)
      state.loggedError = null
      if (result.added > 0 || result.removed > 0) {
        log.info(`[photos] ${provider.id}: ${listing.length} ${listing.length === 1 ? 'photo' : 'photos'} (${result.added} new, ${result.removed} gone)`)
      }
    } catch (error) {
      if (stopped || !everyProvider().includes(provider)) return
      const message = safePhotoError(error)
      state.lastError = message
      // The pool in the database stays as it was, so the cache keeps rotating.
      if (message !== state.loggedError) {
        state.loggedError = message
        log.warn(`[photos] ${provider.id}: ${message}; the photos already known are kept`)
      }
    }
  }

  /** Deletes files nothing refers to now, such as the one a display was showing when its photo left the pool. */
  function tidy(): void {
    if (stopped) return
    try {
      cache.sweep()
    } catch (error) {
      log.warn(`[photos] could not tidy the cache folder: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function refresh({ force = false }: { force?: boolean } = {}): Promise<void> {
    if (stopped) return Promise.resolve()
    if (refreshing) return refreshing
    const current = Promise.all(everyProvider().map(provider => refreshProvider(provider, force))).then(tidy).finally(() => {
      if (refreshing === current) refreshing = undefined
      if (started && !stopped) {
        clearTimeout(timer)
        timer = setTimeout(() => void refresh(), refreshIntervalMs)
      }
    })
    refreshing = current
    return current
  }

  // -------------------------------------------------------------------------
  // Picking

  /** A frame cut from the video's cached clip, to be rendered as its still. */
  async function posterOf(row: PhotoAssetRow, provider: PhotoProvider): Promise<Buffer> {
    const tools = transcoder()
    const clip = clipFile(row.id)
    if (!tools || !clip) throw NOT_READY
    try {
      return await tools.extractPoster(join(options.dir, clip), { durationMs: playedMs(row) ?? undefined })
    } catch (error) {
      if (error instanceof MediaError && (error.code === 'unreadable' || error.code === 'timeout')) {
        log.warn(`[photos] ${provider.id}: ${row.id} can't be shown (${error.message}); it is skipped`)
        broken.add(row.id)
        throw new PhotoRenderError(error.message)
      }
      throw error
    }
  }

  /** Asks for the clip of an item that moves to be made, unless it is being made, or its provider failed a moment ago. */
  function requestClip(id: string): void {
    const tools = transcoder()
    if (!tools || stopped || queue.has(id) || (retryAfter.get(id) ?? 0) > now().getTime()) return
    void startClip(id, tools, 0)
  }

  /**
   * Puts the making of an item's clip on the queue, or raises the job already
   * there to `priority`, and resolves when that job has ended, however it ended
   * (also when the service stops first).
   */
  function startClip(id: string, tools: Transcoder, priority: number): Promise<void> {
    const pending = clipJobs.get(id)
    if (pending) {
      queue.raise(id, priority)
      return pending.promise
    }
    let settle!: () => void
    const promise = new Promise<void>((resolvePromise) => {
      settle = resolvePromise
    })
    const job = { promise, settle }
    // Settled when the queue has let go of the key, so a caller that asks again at once can queue the clip again.
    const accepted = queue.enqueue(id, signal => makeClip(id, tools, signal), priority, () => {
      clipJobs.delete(id)
      settle()
    })
    if (!accepted) {
      settle()
      return promise
    }
    clipJobs.set(id, job)
    return promise
  }

  async function prepareClip(id: string): Promise<boolean> {
    const tools = transcoder()
    const row = getAsset(db, id)
    if (stopped || !tools || !row || !moves(row) || row.unplayable !== null || broken.has(id)) return false
    if (clipFile(id)) return true
    // A provider that failed a moment ago is asked again: someone is waiting for this one.
    retryAfter.delete(id)
    await startClip(id, tools, SHARE_CLIP_PRIORITY)
    return !stopped && clipFile(id) !== null
  }

  function runTranscode<T>(job: (tools: Transcoder, signal: AbortSignal) => Promise<T>): Promise<T> {
    const tools = transcoder()
    if (!tools) return Promise.reject(new MediaError('ffmpeg is not available', 'unavailable'))
    if (stopped) return Promise.reject(new MediaError('stopped', 'aborted'))
    return new Promise<T>((resolvePromise, reject) => {
      // Dropped from the queue unrun if the service stops first: then it is rejected here.
      const abandon = () => reject(new MediaError('stopped', 'aborted'))
      uploadJobs.add(abandon)
      const accepted = queue.enqueue(`upload:${randomBytes(8).toString('hex')}`, async (signal) => {
        uploadJobs.delete(abandon)
        try {
          resolvePromise(await job(tools, signal))
        } catch (error) {
          reject(error)
        }
      }, UPLOAD_PRIORITY)
      if (!accepted) {
        uploadJobs.delete(abandon)
        abandon()
      }
    })
  }

  /** Has the item's original turned into a clip at `output`. Null when the job was stopped first. */
  async function transcode(row: PhotoAssetRow, provider: PhotoProvider, output: string, tools: Transcoder, signal: AbortSignal): Promise<MadeClip | null> {
    const workDir = await mkdtemp(join(cache.workDir(), 'job-'))
    try {
      const source = join(workDir, `source${extname(row.providerAssetId).toLowerCase().replace(/[^.a-z0-9]/g, '')}`)
      if (provider.fetchFile) await provider.fetchFile(row.providerAssetId, source)
      else await writeFile(source, await provider.fetch(row.providerAssetId))
      if (signal.aborted) return null
      const info = await tools.probe(source, { signal })
      const settings = { maxHeight: video.max_height, maxSeconds: video.max_seconds, signal, workDir, info }
      const made = row.kind === 'video'
        ? await tools.transcodeVideo(source, output, settings)
        : await tools.transcodeAnimation(source, output, settings)
      return { info, playedMs: made.durationMs }
    } finally {
      await rm(workDir, { recursive: true, force: true })
    }
  }

  /** Stores the provider's own video at `output`: it is already a clip the display can play (the Shared feed made it when it was uploaded). Null when the job was stopped first. */
  async function copyClip(row: PhotoAssetRow, provider: ClipProvider, output: string, tools: Transcoder, signal: AbortSignal): Promise<MadeClip | null> {
    await mkdir(options.dir, { recursive: true })
    await provider.fetchClip(row.providerAssetId, output)
    if (signal.aborted) return null
    const info = await tools.probe(output, { signal })
    return { info, playedMs: info.durationMs }
  }

  /** Downloads the original, turns it into the clip and stores it. Failures are dealt with here: a bad file is marked, a provider that is down is tried again later. */
  async function makeClip(id: string, tools: Transcoder, signal: AbortSignal): Promise<void> {
    const key = `${id}:video`
    working.set(key, { id, rendition: 'video', file: null })
    const output = join(options.dir, `.${randomBytes(8).toString('hex')}.tmp`)
    try {
      const row = getAsset(db, id)
      const provider = row && providerById(row.provider)
      if (!row || !provider || !moves(row) || clipFile(id)) return
      const made = row.kind === 'video' && hasClips(provider)
        ? await copyClip(row, provider, output, tools, signal)
        : await transcode(row, provider, output, tools, signal)
      // The listing may have changed or removed it while it was being made: then the clip is of nothing.
      if (!made || stopped || signal.aborted || !getAsset(db, id)) {
        await rm(output, { force: true })
        return
      }
      const { width, height } = made.info
      // The photo's size stays the source's, upright: the poster is judged by it, not by the clip's.
      await cache.storeFile(id, 'video', output, { width, height, orientation: height > width ? 'portrait' : 'landscape' })
      if (row.kind === 'video') playedLength.set(id, made.playedMs)
      retryAfter.delete(id)
    } catch (error) {
      await rm(output, { force: true })
      reportClipFailure(id, error)
    } finally {
      working.delete(key)
    }
  }

  function reportClipFailure(id: string, error: unknown): void {
    if (stopped) return
    if (error instanceof MediaError) {
      if (error.code === 'aborted') return
      if (error.code === 'unreadable' || error.code === 'timeout') {
        // A short reason with no path in it: the settings page shows it.
        markUnplayable(db, id, error.message)
        log.warn(`[photos] ${id} can't be played (${error.message}); it is left out`)
        return
      }
    }
    // The provider is down, or ffmpeg is gone: nothing wrong with the file, so try again later.
    const message = error instanceof MediaError ? 'ffmpeg is not available' : safePhotoError(error)
    retryAfter.set(id, now().getTime() + TRANSCODE_RETRY_MS)
    const logged = `${id}:${message}`
    if (!loggedTranscodes.has(logged)) {
      loggedTranscodes.add(logged)
      log.warn(`[photos] ${id} can't be turned into a clip now (${message}); it is tried again later`)
    }
  }

  /** Makes sure the photo has a rendered file in the cache for this shape of stage, fetching and rendering it if not. Many callers for the same photo and shape share one fetch. */
  function ensureCached(id: string, rendition: PhotoRendition): Promise<Cached> {
    const row = getAsset(db, id)
    // A photo of a provider that has been taken away is as good as gone.
    const provider = row && providerById(row.provider)
    if (!row || !provider) return Promise.reject(LEFT_THE_POOL)
    const file = getRendition(db, id, rendition)?.cacheFile
    if (file && cache.has(file)) return Promise.resolve({ asset: row, file, rendition })

    const key = `${id}:${rendition}`
    const running = fetching.get(key)
    if (running) return running
    working.set(key, { id, rendition, file: null })
    const job = (async () => {
      // The original is fetched again for each shape: it is not kept, only what is drawn from it.
      // A video's still is a frame of its clip, which is already here.
      const bytes = row.kind === 'video' ? await posterOf(row, provider) : await provider.fetch(row.providerAssetId)
      let rendered: RenderedPhoto
      try {
        rendered = await render(bytes, rendition)
      } catch (error) {
        // Noted here, before the job ends, so nothing can ask for the photo again in between.
        if (error instanceof PhotoRenderError) {
          log.warn(`[photos] ${provider.id}: ${id} can't be shown (${error.message}); it is skipped`)
          broken.add(id)
        }
        throw error
      }
      if (stopped) throw new Error('stopped')
      // A listing may have taken it out of the pool while it was being fetched (a random pick from
      // Immich replaces the pool at every listing). It is not stored: nothing would refer to the file.
      const current = getAsset(db, id)
      if (!current) throw LEFT_THE_POOL
      // A video's still is drawn from its clip, which may be smaller than the source: the size the
      // asset already has (the source's, upright) is kept, so it doesn't change with every poster.
      const stored = cache.store(id, rendition, current.kind === 'video' && current.width > 0
        ? { ...rendered, width: current.width, height: current.height, orientation: current.orientation }
        : rendered)
      return { asset: getAsset(db, id)!, file: stored, rendition }
    })().finally(() => {
      working.delete(key)
      fetching.delete(key)
    })
    fetching.set(key, job)
    return job
  }

  /**
   * Makes sure the photo has the file it is to be shown from: its `cover` file if
   * it is close to the box's shape, otherwise its composite for the stage. A photo
   * of unknown size gets the composite first, which records the size, and is then
   * judged; if it turns out close, the cover file is made as well.
   */
  async function ensureShown(id: string, rendition: StageRendition, box: PhotoBox | undefined): Promise<Cached> {
    // A cover file that can't be made (the provider is down, say) falls back to the composite if there is one.
    const cover = async (): Promise<Cached> => {
      try {
        return await ensureCached(id, 'cover')
      } catch (error) {
        const composite = error === LEFT_THE_POOL ? null : cachedComposite(id, rendition)
        if (composite) return composite
        throw error
      }
    }
    const variant = variantOf(id, rendition, box)
    if (variant === 'cover') return cover()
    if (variant) return ensureCached(id, variant)
    const composite = await ensureCached(id, rendition)
    return variantOf(id, rendition, box) === 'cover' ? cover() : composite
  }

  /**
   * What is handed out for an item: the poster in `url`, as for a photo, and the
   * fields of a clip. `clip` is the MP4's file name when the item is shown as a
   * clip. An animation with no clip (no ffmpeg) is a still, as it always was.
   * `once` is for a share: its video is played once in its turn, never looped.
   */
  function toInfo(row: PhotoAssetRow, file: string, source: PhotoSource, clip: string | null, once = false): PhotoInfo {
    const kind: MediaKind = clip ? row.kind : 'photo'
    const played = clip ? playedMs(row) : null
    return {
      id: row.id,
      url: photoUrl(file),
      width: row.width,
      height: row.height,
      orientation: row.orientation,
      taken_at: row.takenAt?.toISOString() ?? null,
      provider: source,
      credit: row.credit ?? null,
      kind,
      video_url: clip ? photoUrl(clip) : null,
      duration_ms: played,
      loop: kind === 'animation' || (kind === 'video' && !once && video.loop_short && played !== null && played < intervalSeconds() * 1000),
    }
  }

  /** Notes in the photo history that the display is now showing this photo. The history must never stop the frame, so a failure is only logged. */
  function noteShown(displayId: string, rendition: StageRendition, feed: string, cached: Cached, source: PhotoSource, info: PhotoInfo): void {
    try {
      const row = getAsset(db, cached.asset.id)
      if (!row) return
      recordShown(db, { displayId, rendition, asset: row, feed, source, cacheFile: cached.file, kind: info.kind ?? 'photo', durationMs: info.duration_ms ?? null, now: now() })
    } catch (error) {
      log.warn(`[photos] could not note a photo in the history: ${error instanceof Error ? error.name : 'unknown error'}`)
    }
  }

  /** The name of a feed as the settings page shows it: a provider's, or a pool's. Null once it is no longer set up. */
  function feedName(feed: string): string | null {
    const provider = providerById(feed)
    if (provider) return provider.name ?? PHOTO_SOURCE_NAMES[provider.source]
    return groups.find(group => group.id === feed)?.name ?? null
  }

  /** An item as the settings page names it, under the name of the feed that lists it (the feed's id if that is gone). Holds no URL or key. */
  function mediaItemOf(row: PhotoAssetRow): PhotoMediaItem {
    return { id: row.id, kind: row.kind, name: mediaItemName(row), feed: row.provider, feed_name: feedName(row.provider) ?? row.provider }
  }

  /** Starts preparing the photo after this one, in the same rendition and for the same box, so the next request is answered from the cache. */
  function prepare(heldKey: string, id: string | null, rendition: StageRendition, box: PhotoBox | undefined): void {
    if (!id) {
      upcoming.delete(heldKey)
      return
    }
    const entry: Held = { id, rendition: variantOf(id, rendition, box) ?? rendition, file: null }
    // A clip is asked for here already, when it is chosen as the next item (see `clipsReady`).
    upcoming.set(heldKey, entry)
    const job = ensureShown(id, rendition, box).then((cached) => {
      entry.rendition = cached.rendition
      entry.file = cached.file
    }, () => {
      // Tried again when it is asked for, and handled there if it fails again.
    }).finally(() => background.delete(job))
    background.add(job)
  }

  /** Waits for the listing that is running, if one is. */
  async function currentListing(): Promise<void> {
    if (refreshing) await refreshing
    else if (listingNew.size > 0) await Promise.all(listingNew)
  }

  /** Notes that a provider could not give a photo, in the log once for each new message. Returns its id. */
  function noteDown(owner: string, error: unknown): string {
    const message = safePhotoError(error)
    const state = states.get(owner)
    if (state) {
      state.lastError = message
      if (message !== state.loggedError) log.warn(`[photos] ${owner}: ${message}; showing cached photos`)
      state.loggedError = message
    }
    return owner
  }

  /** The clip an item that moves is shown from, or null when it has none or is a still. */
  const clipOf = (row: PhotoAssetRow): string | null => moves(row) ? clipFile(row.id) : null

  /** Marks the files an item is shown from as just used, so the cache keeps them. */
  function markUsed({ asset, rendition }: Cached, clip: string | null): void {
    markShown(db, asset.id, rendition, now())
    if (clip) markShown(db, asset.id, 'video', now())
  }

  /**
   * What may be shown now: an item of the display's shape whose clip is made, if
   * it moves (else it is passed over and keeps its place). Of a provider that is
   * `down`, only what is already cached. The check of the clip comes last so only
   * an item that would otherwise be shown has its clip asked for.
   */
  function acceptable(rendition: StageRendition, box: PhotoBox | undefined, down: ReadonlySet<string>): (id: string) => boolean {
    const ready = clipsReady()
    return id => fits(id, rendition) && (!down.has(providerIdOf(id)) || isReady(id, rendition, box)) && ready(id)
  }

  /**
   * Gets an item taken from the playlist ready to show. If it can't be, `skip`
   * says whether it has had its turn; if not, the playlist goes back to where it
   * was, so the photos passed over are still to come. A provider that failed is
   * added to `down`.
   */
  async function readied(id: string, rendition: StageRendition, box: PhotoBox | undefined, down: Set<string>): Promise<{ cached: Cached } | { skip: boolean }> {
    try {
      const cached = await ensureShown(id, rendition, box)
      // Its true shape is known only now it has been rendered.
      return matchOrientation && cached.asset.orientation !== rendition ? { skip: true } : { cached }
    } catch (error) {
      // Already noted as broken, so it is not in the pool next time.
      if (error instanceof PhotoRenderError) return { skip: true }
      if (!isPassedOver(error)) down.add(noteDown(providerIdOf(id), error))
      return { skip: false }
    }
  }

  async function pick(displayId: string, preferred: string | readonly string[], rendition: StageRendition, box: PhotoBox | undefined): Promise<PhotoInfo | null> {
    const chosen = choose(preferred)
    if (!chosen) return null
    const { key, members } = chosen

    const heldKey = `${displayId}:${rendition}`
    if (poolOf(members).length === 0) await currentListing()
    let playlist = loadPlaylist(db, displayId, key)
    // Once a provider has failed, only its photos already cached are candidates.
    const down = new Set<string>()
    const accepts = () => acceptable(rendition, box, down)

    for (let attempt = 0; attempt < MAX_ATTEMPTS && !stopped; attempt++) {
      const pool = poolOf(members)
      const taken = take(playlist, pool, random, accepts())
      if (!taken.id) {
        savePlaylist(db, displayId, key, taken.playlist, now())
        return null
      }

      const outcome = await readied(taken.id, rendition, box, down)
      if ('skip' in outcome) {
        if (outcome.skip) playlist = taken.playlist
        continue
      }
      const { cached } = outcome

      // The clip of an item that moves; it may have been evicted since the item was chosen.
      const clip = clipOf(cached.asset)
      if (cached.asset.kind === 'video' && !clip) continue
      const source = providerById(cached.asset.provider)?.source ?? members[0]!.source
      markUsed(cached, clip)
      const info = toInfo(getAsset(db, cached.asset.id)!, cached.file, source, clip)
      noteShown(displayId, rendition, key, cached, source, info)
      shown.set(heldKey, { id: cached.asset.id, rendition: cached.rendition, file: cached.file })
      savePlaylist(db, displayId, key, taken.playlist, now())
      cache.evict()
      prepare(heldKey, peek(taken.playlist, poolOf(members), random, accepts()), rendition, box)
      return info
    }
    return null
  }

  /** Shows one shared photo: see `PhotoService.showShared`. */
  async function showOne(displayId: string, id: string, rendition: StageRendition, box: PhotoBox | undefined): Promise<PhotoInfo | null> {
    const row = getAsset(db, id)
    const provider = row && providerById(row.provider)
    if (!row || !provider || provider.source !== 'shared' || broken.has(id)) return null
    // An item that moves is shown from its clip, made now if it isn't there (not through `inTurn`: this runs inside it).
    if (moves(row) && !clipFile(id)) await prepareClip(id)
    const clip = clipOf(row)
    if (row.kind === 'video' && !clip) {
      if (!stopped && !loggedTranscodes.has(`${id}:share`)) {
        loggedTranscodes.add(`${id}:share`)
        log.warn(`[photos] ${provider.id}: a shared video has no clip to play; the feed is shown instead`)
      }
      return null
    }
    let cached: Cached
    try {
      cached = await ensureShown(id, rendition, box)
    } catch (error) {
      // Gone from the pool while it was fetched, or can't be drawn (already noted as broken): the caller falls back to the feed.
      if (error !== LEFT_THE_POOL && !(error instanceof PhotoRenderError)) log.warn(`[photos] ${provider.id}: could not show a shared photo: ${safePhotoError(error)}`)
      return null
    }
    markUsed(cached, clip)
    // In a share a video is played once in its turn and an animation loops for it.
    const info = toInfo(getAsset(db, id)!, cached.file, provider.source, clip, true)
    // The wall asks again at every tick while a share rests on its last photo, and may ask twice as a share starts: one entry for as long as it is on show.
    if (!isOnShow(db, displayId, rendition, id)) noteShown(displayId, rendition, provider.id, cached, provider.source, info)
    shown.set(`${displayId}:${rendition}`, { id, rendition: cached.rendition, file: cached.file })
    cache.evict()
    return info
  }

  /** Runs `job` after the display's earlier requests, so two at once don't both start from the same place in the playlist. */
  function inTurn<T>(displayId: string, job: () => Promise<T>): Promise<T> {
    const run = (queues.get(displayId) ?? Promise.resolve()).then(job, job)
    const tail = run.catch(() => {})
    queues.set(displayId, tail)
    void tail.then(() => {
      if (queues.get(displayId) === tail) queues.delete(displayId)
    })
    return run
  }

  return {
    start() {
      if (started || stopped) return
      started = true
      void refresh()
    },

    stop() {
      stopped = true
      clearTimeout(timer)
      timer = undefined
      queue.stop()
      for (const abandon of uploadJobs) abandon()
      uploadJobs.clear()
      for (const job of clipJobs.values()) job.settle()
      clipJobs.clear()
    },

    // The Shared feed counts only while it has a photo in it, so a wall with nothing shared shows no photo views.
    configured: () => [...new Set(staticProviders.filter(provider => provider.source !== 'shared' || listPool(db, provider.id).length > 0).map(provider => provider.source))],

    refresh,

    async refreshFeed(feedId) {
      const provider = providerById(feedId)
      if (stopped || !provider) return
      await refreshProvider(provider, true)
      tidy()
    },

    runTranscode,
    prepareClip,

    showShared(displayId, assetId, rendition = 'landscape', box) {
      if (stopped) return Promise.resolve(null)
      return inTurn(displayId, () => showOne(displayId, assetId, rendition, box)).catch((error) => {
        log.error(`[photos] could not show the shared photo: ${safePhotoError(error)}`)
        return null
      })
    },

    next(displayId, preferred, rendition = 'landscape', box) {
      if (stopped) return Promise.resolve(null)
      return inTurn(displayId, () => pick(displayId, preferred, rendition, box)).catch((error) => {
        log.error(`[photos] could not choose the next photo: ${error instanceof PhotoProviderError ? error.message : safePhotoError(error)}`)
        return null
      })
    },

    async setPools(next) {
      if (stopped) return
      const running = new Map(poolProviders.map(provider => [provider.id, provider]))
      const staticIds = new Set(staticProviders.map(provider => provider.id))
      const kept: PhotoProvider[] = []
      const added: PhotoProvider[] = []
      for (const provider of next.providers) {
        if (staticIds.has(provider.id) || kept.some(candidate => candidate.id === provider.id)) continue
        const existing = running.get(provider.id)
        if (existing) {
          kept.push(existing)
        } else {
          kept.push(provider)
          added.push(provider)
        }
      }
      const removed = poolProviders.filter(provider => !kept.some(candidate => candidate.id === provider.id))
      poolProviders = kept
      groups = [...next.groups]
      for (const provider of added) states.set(provider.id, newState())
      for (const provider of removed) {
        states.delete(provider.id)
        cache.release(syncListing(db, provider.id, [], now()).files)
      }
      if (removed.length > 0) tidy()
      // Before start() the first listing covers them; afterwards only the new ones are listed now.
      if (!started || added.length === 0) return
      const listing = Promise.all(added.map(provider => refreshProvider(provider, true))).then(tidy).finally(() => listingNew.delete(listing))
      listingNew.add(listing)
      await listing
    },

    history(displayId, limit) {
      const files = new Set(cachedRenditions(db).map(row => row.cacheFile))
      return listHistory(db, displayId, limit).map((row): PhotoHistoryEntry => {
        // Stored as JSON, so read tolerantly: odd details are dropped, never an error.
        const details = photoDetailsSchema.safeParse(row.details ?? {})
        return {
          id: row.id,
          photo_id: row.assetId,
          feed: row.feed,
          feed_name: feedName(row.feed),
          provider: row.source,
          rendition: row.rendition,
          shown_at: row.shownAt.toISOString(),
          ended_at: row.endedAt?.toISOString() ?? null,
          image_url: row.cacheFile && files.has(row.cacheFile) ? photoUrl(row.cacheFile) : null,
          width: row.width,
          height: row.height,
          orientation: row.orientation,
          taken_at: row.takenAt?.toISOString() ?? null,
          credit: row.credit,
          details: details.success ? details.data : {},
          kind: row.kind,
          duration_ms: row.durationMs,
        }
      })
    },

    status() {
      const running = queue.current()
      const transcoding = running === null ? undefined : getAsset(db, running)
      const unplayable = listUnplayable(db)
        .map((row): PhotoUnplayableItem => ({ ...mediaItemOf(row), reason: row.unplayable ?? '' }))
        .sort((a, b) => a.feed_name.localeCompare(b.feed_name) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      const withFiles = new Set(cachedRenditions(db).map(row => row.assetId))
      return {
        providers: everyProvider().map((provider) => {
          const state = states.get(provider.id)!
          const rows = listPool(db, provider.id)
          return {
            id: provider.id,
            source: provider.source,
            name: provider.name ?? PHOTO_SOURCE_NAMES[provider.source],
            photos: rows.length,
            kinds: countKinds(rows),
            cached: rows.filter(row => withFiles.has(row.id)).length,
            last_success_at: state.lastSuccessAt?.toISOString() ?? null,
            last_error: state.lastError,
          }
        }),
        cache_bytes: cache.bytes(),
        cache_by_kind: cacheBytesByKind(db),
        transcoding: {
          available: transcoder() !== undefined,
          waiting: queue.size(),
          current: transcoding ? mediaItemOf(transcoding) : null,
        },
        unplayable: unplayable.slice(0, MAX_UNPLAYABLE_LISTED),
        unplayable_count: unplayable.length,
      }
    },

    async idle() {
      // The clips being made are waited for too, and what is prepared once they are.
      while (background.size > 0 || listingNew.size > 0 || queue.current() !== null || queue.size() > 0) {
        await Promise.allSettled([...background, ...listingNew, queue.idle()])
      }
    },
  }
}
