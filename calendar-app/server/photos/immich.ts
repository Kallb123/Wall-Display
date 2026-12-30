import { rm } from 'node:fs/promises'
import { z } from 'zod'
import type { ImmichConfig } from '../config/schema'
import { discard, errorCode } from '../sources/http'
import type { PhotoDetails } from '../../shared/photoHistory'
import { readBytes, writeBody } from './http'
import { cleanText, compactDetails, joinText } from './text'
import { isAnimated } from './transcode'
import { PhotoProviderError } from './types'
import type { PhotoListing, PhotoProvider } from './types'

// The Immich provider (architecture §5.2). It lists the pool by album, at
// random, or from today's memories, and fetches `thumbnail?size=preview` of a
// photo: a display-sized image, never the original. With `videos`, `live_photos`
// or `animations` set it also lists videos, Live Photos and GIFs as items that
// move (PR 4.8), and downloads what plays: a video's playback file, the motion
// part of a Live Photo, or a GIF's original. The API key goes in the
// `x-api-key` header and nowhere else. Every message is written here as plain
// text and never built from the request, the response or the error that was
// caught, because those can quote the address and Node's can carry the whole URL.

export interface ImmichProviderOptions {
  /** The feed id this provider is. Default: `immich`, the source's own. */
  id?: string
  /** The feed's name for the settings page. */
  name?: string
  /** For tests. Default: the global `fetch`. */
  fetch?: typeof fetch
  /** For each request, the body included. Default 30 000. */
  timeoutMs?: number
  /** For the download of a video or a GIF, which is far bigger than a preview. Default 300 000 (five minutes). */
  videoTimeoutMs?: number
  /** For tests. Default: the real time. */
  now?: () => Date
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn'>
}

type Settings = Pick<ImmichConfig, 'url' | 'api_key' | 'mode' | 'album_ids' | 'random' | 'videos' | 'live_photos' | 'animations'>

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_VIDEO_TIMEOUT_MS = 5 * 60_000
/** The largest JSON answer accepted: a page of 1000 assets with their EXIF is a few MB. */
const MAX_JSON_BYTES = 64 * 1024 * 1024
/** The largest preview accepted. They are a few hundred KB. */
const MAX_IMAGE_BYTES = 32 * 1024 * 1024
/** The largest video accepted: the playback file is already transcoded by Immich, but a long one is big. */
const MAX_VIDEO_BYTES = 2048 * 1024 * 1024
/** The largest GIF original accepted. */
const MAX_GIF_BYTES = 64 * 1024 * 1024
/** What the search asks for per page, which is the most Immich gives. */
const PAGE_SIZE = 1000
/** A stop for a server whose paging never ends: 500 pages is half a million photos in one album. */
const MAX_PAGES = 500
/** How many photos shown from earlier random batches stay in the pool, so that the cache is not thrown away at every listing. */
const KEEP_SHOWN = 100

const GONE = 'That photo is no longer in Immich'
const VIDEO_GONE = 'That video is no longer in Immich'
const STILL_GIF = 'That GIF has only one frame, so it is shown as a photo'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Only what the pool needs, and anything of the wrong type in a field that is
// only a nicety is dropped rather than failing the asset. Keys we don't use are ignored.
const optional = <T extends z.ZodType>(schema: T) => schema.nullish().catch(undefined)
const asset = z.object({
  id: z.string(),
  type: z.string(),
  isTrashed: optional(z.boolean()),
  isArchived: optional(z.boolean()),
  visibility: optional(z.string()),
  localDateTime: optional(z.string()),
  fileCreatedAt: optional(z.string()),
  originalFileName: optional(z.string()),
  originalMimeType: optional(z.string()),
  // A base64 SHA-1 of the file: it changes when the file does.
  checksum: optional(z.string()),
  // "H:MM:SS.ffffff", and "0:00:00.00000" for a photo.
  duration: optional(z.string()),
  // The motion part of a Live Photo: a separate video asset, hidden from the timeline.
  livePhotoVideoId: optional(z.string()),
  // The people Immich has recognised in it; only the named ones are kept (see `detailsOf`).
  people: optional(z.array(z.object({ name: optional(z.string()) }).catch({}))),
  exifInfo: optional(z.object({
    exifImageWidth: optional(z.number()),
    exifImageHeight: optional(z.number()),
    // Immich keeps the EXIF number as text ("6"); an older server may send a number.
    orientation: optional(z.union([z.string(), z.number()])),
    dateTimeOriginal: optional(z.string()),
    city: optional(z.string()),
    state: optional(z.string()),
    country: optional(z.string()),
    description: optional(z.string()),
    make: optional(z.string()),
    model: optional(z.string()),
    lensModel: optional(z.string()),
  })),
})
type ImmichAsset = z.output<typeof asset>

const searchPage = z.object({
  assets: z.object({
    items: z.array(z.unknown()),
    nextPage: z.union([z.string(), z.number()]).nullish(),
  }),
})
const memories = z.array(z.object({ assets: z.array(z.unknown()).default([]) }))

const date = (value: string | null | undefined): Date | null => {
  if (!value) return null
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/**
 * The camera as one line: the make and model, without repeating the make when
 * the model already starts with it (Immich often has "Canon" and "Canon EOS R5"),
 * and the lens after a dot if it is known.
 */
function cameraOf(exif: NonNullable<ImmichAsset['exifInfo']>): string | null {
  const make = cleanText(exif.make, 80)
  const model = cleanText(exif.model, 80)
  const body = make && model
    ? (model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`)
    : (model ?? make)
  const lens = cleanText(exif.lensModel, 120)
  return joinText([body, lens], ' · ')
}

/**
 * The address of a photo in Immich's web app, or undefined when it can't be
 * given safely: the configured address is not valid, or has a user name or
 * password in it, which must never be shown or linked.
 */
function webUrl(baseUrl: string | undefined, id: string): string | undefined {
  if (!baseUrl) return undefined
  try {
    const url = new URL(baseUrl)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '') return undefined
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/photos/${id.toLowerCase()}`
    url.search = ''
    url.hash = ''
    return url.href
  } catch {
    return undefined
  }
}

/** What Immich says about an asset, or null if it says nothing. */
function detailsOf(item: ImmichAsset, baseUrl: string | undefined): PhotoDetails | null {
  const exif = item.exifInfo
  const people = (item.people ?? []).map(person => cleanText(person.name, 80)).filter((name): name is string => name !== null)
  return compactDetails<PhotoDetails>({
    description: cleanText(exif?.description),
    location: joinText([exif?.city, exif?.state, exif?.country], ', '),
    camera: exif ? cameraOf(exif) : null,
    file_name: cleanText(item.originalFileName),
    people: [...new Set(people)],
    source_url: webUrl(baseUrl, item.id) ?? null,
  })
}

/** What to list besides still photos. All off lists photos only. */
export interface ListingRules {
  /** List videos. */
  videos: boolean
  /** List a Live Photo as its motion part (`motion`) or as a photo (`still`). */
  live: 'still' | 'motion'
  /** List a GIF as an animation. */
  animations: boolean
}

const PHOTOS_ONLY: ListingRules = { videos: false, live: 'still', animations: false }

/** What a download of an item that moves is: a video's playback file, a Live Photo's motion part, or a GIF's original. */
interface Media {
  source: 'video' | 'live' | 'gif'
  /** The asset to download for a Live Photo: its motion part. */
  videoId?: string
  checksum?: string
}

/** What to ask Immich for to get an item's file, and what its answer has to be. */
interface FileRequest {
  path: string
  accept: string
  maxBytes: number
  /** What the answer's content type starts with, and the error for another. */
  type: string
  wrong: string
  notFound: string
}

function fileRequest(id: string, { source, videoId }: Media): FileRequest {
  if (source === 'gif') {
    return {
      path: `/assets/${id}/original`,
      accept: 'image/*',
      maxBytes: MAX_GIF_BYTES,
      type: 'image/',
      wrong: 'Immich did not send an image',
      notFound: 'That animation is no longer in Immich',
    }
  }
  return {
    path: `/assets/${source === 'live' ? videoId!.toLowerCase() : id}/video/playback`,
    accept: 'video/*',
    maxBytes: MAX_VIDEO_BYTES,
    type: 'video/',
    wrong: 'Immich did not send a video',
    notFound: VIDEO_GONE,
  }
}

/** Whether an error says the item was taken out of Immich since it was listed. */
const isGone = (error: unknown): boolean => error instanceof PhotoProviderError && error.message.endsWith('is no longer in Immich (HTTP 404)')

/** A video's length in milliseconds from Immich's "H:MM:SS.ffffff", or null when it is zero, missing or not that. */
function durationOf(text: string | null | undefined): number | null {
  const match = /^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(text?.trim() ?? '')
  if (!match) return null
  const ms = Math.round((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000)
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

const isGif = (item: ImmichAsset): boolean =>
  item.originalMimeType ? item.originalMimeType.toLowerCase() === 'image/gif' : /\.gif$/i.test(item.originalFileName ?? '')

/** Whether an asset is something to show: an image (or a video, if they are wanted) that is not in the bin, archived or hidden (the motion part of a Live Photo is), with an id that can be fetched. */
function isShown(item: ImmichAsset, rules: ListingRules): boolean {
  const isWanted = item.type === 'IMAGE' || (item.type === 'VIDEO' && rules.videos)
  const isPutAway = item.isTrashed === true || item.isArchived === true || (item.visibility ?? 'timeline') !== 'timeline'
  return isWanted && !isPutAway && UUID.test(item.id)
}

/**
 * The size an asset is shown at, or nothing when Immich doesn't know it. The EXIF
 * size is the size as stored. Immich's previews are turned upright already, so a
 * photo saved on its side (orientation 5 to 8) is shown the other way round.
 */
function sizeOf(exif: ImmichAsset['exifInfo']): Pick<PhotoListing, 'width' | 'height'> {
  const width = exif?.exifImageWidth ?? 0
  const height = exif?.exifImageHeight ?? 0
  if (!(width > 0 && height > 0)) return {}
  const isTurned = [5, 6, 7, 8].includes(Number(exif?.orientation))
  return isTurned ? { width: Math.round(height), height: Math.round(width) } : { width: Math.round(width), height: Math.round(height) }
}

/** How an asset that moves is listed, and what to download for it, or null for a still photo. */
function movingPart(item: ImmichAsset, rules: ListingRules): { listed: Pick<PhotoListing, 'kind' | 'durationMs' | 'version'>, media: Media } | null {
  const checksum = item.checksum || undefined
  const checked = checksum === undefined ? {} : { checksum }
  const version = checksum === undefined ? {} : { version: checksum }
  if (item.type === 'VIDEO') {
    return { listed: { kind: 'video', durationMs: durationOf(item.duration), ...version }, media: { source: 'video', ...checked } }
  }
  // The motion part is learnt when it is transcoded, so its length isn't known here. It is listed
  // under the photo's own id, so that the details, the link and the history stay the photo's.
  const videoId = item.livePhotoVideoId
  if (rules.live === 'motion' && videoId && UUID.test(videoId)) {
    return { listed: { kind: 'video', durationMs: null, version: `${checksum ?? ''}:${videoId}` }, media: { source: 'live', videoId, ...checked } }
  }
  if (rules.animations && isGif(item)) {
    return { listed: { kind: 'animation', ...version }, media: { source: 'gif', ...checked } }
  }
  return null
}

/**
 * The listing for an asset, and what to download for it if it moves, or null if
 * it isn't something to show. `baseUrl` is the configured Immich address, for the
 * link to the photo in its web app.
 */
function classify(item: ImmichAsset, baseUrl: string | undefined, rules: ListingRules): { listing: PhotoListing, media?: Media } | null {
  if (!isShown(item, rules)) return null
  const listing: PhotoListing = {
    providerAssetId: item.id,
    takenAt: date(item.exifInfo?.dateTimeOriginal) ?? date(item.localDateTime) ?? date(item.fileCreatedAt),
    details: detailsOf(item, baseUrl),
    ...sizeOf(item.exifInfo),
  }
  const moving = movingPart(item, rules)
  return moving ? { listing: { ...listing, ...moving.listed }, media: moving.media } : { listing }
}

/** The listing for an asset, or null if it isn't one to show. By default only photos are shown. */
export function toListing(item: ImmichAsset, baseUrl?: string, rules: ListingRules = PHOTOS_ONLY): PhotoListing | null {
  return classify(item, baseUrl, rules)?.listing ?? null
}

/** The assets in `items` that are photos to show. Anything that isn't shaped like an asset is skipped, not an error: one odd asset shouldn't empty the frame. */
function listings(items: readonly unknown[], baseUrl: string | undefined, rules: ListingRules, media?: Map<string, Media>): PhotoListing[] {
  const found: PhotoListing[] = []
  for (const item of items) {
    const parsed = asset.safeParse(item)
    const classified = parsed.success ? classify(parsed.data, baseUrl, rules) : null
    if (!classified) continue
    found.push(classified.listing)
    if (classified.media) media?.set(classified.listing.providerAssetId, classified.media)
  }
  return found
}

function unique(items: readonly PhotoListing[]): PhotoListing[] {
  const seen = new Set<string>()
  return items.filter(item => !seen.has(item.providerAssetId) && seen.add(item.providerAssetId))
}

export function createImmichProvider(settings: Settings, options: ImmichProviderOptions = {}): PhotoProvider {
  const feedId = options.id ?? 'immich'
  const fetchFn = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const videoTimeoutMs = options.videoTimeoutMs ?? DEFAULT_VIDEO_TIMEOUT_MS
  const now = options.now ?? (() => new Date())
  const log = options.log ?? console
  const rules: ListingRules = { videos: settings.videos, live: settings.live_photos, animations: settings.animations }
  // Videos are only asked for when wanted: the request of a config without them is what it always was.
  const typeFilter = settings.videos ? {} : { type: 'IMAGE' }

  /** `<url>/api/<path>`, whether or not the base has a trailing slash or a path of its own. */
  function endpoint(path: string, search = ''): string {
    let url: URL
    try {
      url = new URL(settings.url)
    } catch {
      throw new PhotoProviderError(feedId, 'The Immich address is not valid')
    }
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/api${path}`
    url.search = search
    url.hash = ''
    return url.href
  }

  /** One request, answered when Immich says it is fine; the body is left for the caller to read. */
  async function request(path: string, search: string, body: unknown, accept: string, limitMs: number, notFound?: string): Promise<Response> {
    const headers: Record<string, string> = { 'x-api-key': settings.api_key, 'Accept': accept }
    // Not followed: a redirect would send the key on to wherever it points.
    const init: RequestInit = { headers, redirect: 'manual', signal: AbortSignal.timeout(limitMs) }
    if (body !== undefined) {
      init.method = 'POST'
      init.body = JSON.stringify(body)
      headers['Content-Type'] = 'application/json'
    }
    const url = endpoint(path, search)

    let response: Response
    try {
      response = await fetchFn(url, init)
    } catch (error) {
      throw unreachable(error, limitMs)
    }

    if (!response.ok) {
      await discard(response)
      throw refused(response.status, notFound)
    }
    return response
  }

  /** One request, answered with its body read up to `maxBytes`. */
  async function send(path: string, search: string, body: unknown, accept: string, maxBytes: number, notFound?: string): Promise<{ bytes: Buffer, type: string }> {
    const response = await request(path, search, body, accept, timeoutMs, notFound)
    try {
      return { bytes: await readBytes(response, maxBytes, feedId, 'Immich'), type: response.headers.get('content-type') ?? '' }
    } catch (error) {
      if (error instanceof PhotoProviderError) throw error
      throw unreachable(error, timeoutMs)
    }
  }

  /** One request, answered with its body written to `dest` (and nothing left there if it fails) and its content type checked. */
  async function download({ path, accept, maxBytes, type, wrong, notFound }: FileRequest, dest: string): Promise<void> {
    const response = await request(path, '', undefined, accept, videoTimeoutMs, notFound)
    if (!(response.headers.get('content-type') ?? '').toLowerCase().startsWith(type)) {
      await discard(response)
      throw new PhotoProviderError(feedId, wrong)
    }
    let written: number
    try {
      written = await writeBody(response, dest, maxBytes, feedId, 'Immich')
    } catch (error) {
      if (error instanceof PhotoProviderError) throw error
      throw unreachable(error, videoTimeoutMs)
    }
    if (written === 0) {
      await rm(dest, { force: true })
      throw new PhotoProviderError(feedId, wrong)
    }
  }

  function unreachable(error: unknown, limitMs: number): PhotoProviderError {
    const name = error instanceof Error ? error.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      return new PhotoProviderError(feedId, `Immich could not be reached (no answer within ${+(limitMs / 1000).toFixed(2)} s)`)
    }
    const code = errorCode(error)
    return new PhotoProviderError(feedId, code ? `Immich could not be reached (${code})` : 'Immich could not be reached')
  }

  function refused(status: number, notFound?: string): PhotoProviderError {
    if (status === 401 || status === 403) return new PhotoProviderError(feedId, `Immich refused the API key (HTTP ${status})`)
    if (status >= 300 && status < 400) return new PhotoProviderError(feedId, `Immich sent the request somewhere else (HTTP ${status}); use the address it redirects to in photos.immich.url`)
    if (status === 400) return new PhotoProviderError(feedId, 'Immich did not accept the request (HTTP 400); check photos.immich')
    if (status === 404 && notFound) return new PhotoProviderError(feedId, `${notFound} (HTTP 404)`)
    if (status === 404) return new PhotoProviderError(feedId, 'Immich has nothing at that address (HTTP 404); check photos.immich.url')
    if (status >= 500) return new PhotoProviderError(feedId, `Immich could not be reached: it answered with an error (HTTP ${status})`)
    return new PhotoProviderError(feedId, `Immich answered with an unexpected status (HTTP ${status})`)
  }

  async function json<Schema extends z.ZodType>(path: string, schema: Schema, options: { search?: string, body?: unknown, notFound?: string } = {}): Promise<z.output<Schema>> {
    const { bytes } = await send(path, options.search ?? '', options.body, 'application/json', MAX_JSON_BYTES, options.notFound)
    let parsed: unknown
    try {
      parsed = JSON.parse(bytes.toString('utf8'))
    } catch {
      throw new PhotoProviderError(feedId, 'Immich did not answer with JSON; check photos.immich.url')
    }
    const result = schema.safeParse(parsed)
    if (!result.success) throw new PhotoProviderError(feedId, 'Immich answered in a form that was not understood')
    return result.data
  }

  // -------------------------------------------------------------------------
  // The three modes

  /** Every photo in an album, a page of 1000 at a time. */
  async function albumPhotos(albumId: string): Promise<PhotoListing[]> {
    const found: PhotoListing[] = []
    let page = 1
    for (let pages = 0; pages < MAX_PAGES; pages++) {
      const answer = await json('/search/metadata', searchPage, {
        body: { albumIds: [albumId], ...typeFilter, page, size: PAGE_SIZE, withExif: true, withPeople: true },
      })
      found.push(...listings(answer.assets.items, settings.url, rules, fresh))
      const next = answer.assets.nextPage == null ? null : Number(answer.assets.nextPage)
      if (next === null) return found
      // A page that doesn't move on would ask for ever.
      if (!Number.isInteger(next) || next <= page) throw new PhotoProviderError(feedId, 'Immich answered in a form that was not understood')
      page = next
    }
    log.warn(`[photos] immich: stopped reading an album after ${MAX_PAGES} pages`)
    return found
  }

  async function fromAlbums(): Promise<PhotoListing[]> {
    const found: PhotoListing[] = []
    // One after the other: a big album is already a lot to ask of a small server.
    for (const albumId of settings.album_ids) found.push(...await albumPhotos(albumId))
    return unique(found)
  }

  async function fromRandom(): Promise<PhotoListing[]> {
    const { count, person_ids: personIds, taken_after: takenAfter, taken_before: takenBefore } = settings.random
    const body: Record<string, unknown> = { size: count, ...typeFilter, withExif: true, withPeople: true }
    if (personIds.length > 0) body.personIds = personIds
    if (takenAfter) body.takenAfter = takenAfter
    if (takenBefore) body.takenBefore = takenBefore
    // The answer is a plain list of assets.
    return unique(listings(await json('/search/random', z.array(z.unknown()), { body }), settings.url, rules, fresh))
  }

  async function fromMemories(): Promise<PhotoListing[]> {
    const answer = await json('/memories', memories, { search: new URLSearchParams({ for: now().toISOString() }).toString() })
    return unique(answer.flatMap(memory => listings(memory.assets, settings.url, rules, fresh)))
  }

  // -------------------------------------------------------------------------

  /** What was found out about the items that move in the listing being made, by id. */
  let fresh = new Map<string, Media>()
  /** What each item that moves is, and so what to download for it: everything listed last time and the photos shown from earlier batches. */
  let media = new Map<string, Media>()
  /** GIFs found to have one frame, by id, with the checksum they had: they are listed as photos until the file changes. */
  const stills = new Map<string, string | undefined>()
  /** Everything listed last time and the photos kept from before, by id, for the size and date of a photo fetched. */
  const known = new Map<string, PhotoListing>()
  /** Photos shown from earlier random batches, oldest first. */
  const shown = new Map<string, PhotoListing>()
  /** Whether the last listing in memories mode found no memories, so that the fallback is only logged when it starts or stops. */
  let noMemories = false

  /**
   * A random pick is a new batch at every listing, so on its own the pool would
   * lose the photos in the cache every 10 minutes, and with Immich down only
   * the few shown from the latest batch would be left to rotate. The photos
   * shown lately stay in the pool for that.
   */
  async function randomPool(): Promise<PhotoListing[]> {
    return unique([...await fromRandom(), ...shown.values()])
  }

  async function pool(): Promise<PhotoListing[]> {
    if (settings.mode === 'albums') return fromAlbums()
    if (settings.mode === 'random') return randomPool()
    const memoryPhotos = await fromMemories()
    if (memoryPhotos.length > 0) {
      if (noMemories) log.info('[photos] immich: there are memories again')
      noMemories = false
      return memoryPhotos
    }
    // No memories today: a random pick, so the frame is never empty.
    if (!noMemories) log.info('[photos] immich: no memories today, so random photos are shown instead')
    noMemories = true
    return randomPool()
  }

  /** What is known of an item that moves. One not listed since this started (or not any more) is asked about. */
  async function mediaOf(providerAssetId: string): Promise<Media> {
    const listed = media.get(providerAssetId)
    if (listed) return listed
    const found = await json(`/assets/${providerAssetId.toLowerCase()}`, asset, { notFound: VIDEO_GONE }).catch((error: unknown) => {
      if (isGone(error)) shown.delete(providerAssetId)
      throw error
    })
    const record = classify(found, undefined, rules)?.media
    if (!record) throw new PhotoProviderError(feedId, 'That is not a video or an animation in Immich')
    media.set(providerAssetId, record)
    return record
  }

  return {
    id: feedId,
    source: 'immich',
    ...(options.name === undefined ? {} : { name: options.name }),

    async list() {
      fresh = new Map()
      const found = await pool()
      const kept = new Map<string, Media>()
      const listing = found.map((item) => {
        const id = item.providerAssetId
        const record = fresh.get(id) ?? media.get(id)
        if (record) kept.set(id, record)
        if (record?.source !== 'gif' || !stills.has(id)) return item
        // A GIF with one frame stays a photo for as long as it is the same file.
        if (stills.get(id) !== record.checksum) {
          stills.delete(id)
          return item
        }
        const { kind, durationMs, version, ...photo } = item
        return photo
      })
      media = kept
      known.clear()
      for (const item of listing) known.set(item.providerAssetId, item)
      for (const id of stills.keys()) if (!kept.has(id)) stills.delete(id)
      return listing
    },

    async fetch(providerAssetId) {
      // Checked before it goes into the address, so no id can add a path or a query.
      if (!UUID.test(providerAssetId)) throw new PhotoProviderError(feedId, 'That is not a photo in Immich')
      let image: { bytes: Buffer, type: string }
      try {
        image = await send(`/assets/${providerAssetId.toLowerCase()}/thumbnail`, '?size=preview', undefined, 'image/*', MAX_IMAGE_BYTES, GONE)
      } catch (error) {
        // Taken out of Immich since it was listed: not worth keeping in the pool until the next listing.
        if (isGone(error)) shown.delete(providerAssetId)
        throw error
      }
      if (!image.type.toLowerCase().startsWith('image/') || image.bytes.length === 0) {
        throw new PhotoProviderError(feedId, 'Immich did not send an image')
      }
      const listing = known.get(providerAssetId)
      if (listing && (settings.mode === 'random' || noMemories)) {
        shown.delete(providerAssetId)
        shown.set(providerAssetId, listing)
        for (const oldest of shown.keys()) {
          if (shown.size <= KEEP_SHOWN) break
          shown.delete(oldest)
        }
      }
      return image.bytes
    },

    async fetchFile(providerAssetId, dest) {
      if (!UUID.test(providerAssetId)) throw new PhotoProviderError(feedId, 'That is not a photo in Immich')
      if (stills.has(providerAssetId)) throw new PhotoProviderError(feedId, STILL_GIF)

      const record = await mediaOf(providerAssetId)
      try {
        await download(fileRequest(providerAssetId.toLowerCase(), record), dest)
      } catch (error) {
        if (isGone(error)) {
          shown.delete(providerAssetId)
          media.delete(providerAssetId)
        }
        throw error
      }
      if (record.source === 'gif' && !await isAnimated(dest)) {
        // One frame is a photo. The next listing says so, and the store turns the item into one.
        await rm(dest, { force: true })
        stills.set(providerAssetId, record.checksum)
        throw new PhotoProviderError(feedId, STILL_GIF)
      }
    },
  }
}
