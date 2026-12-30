import { z } from 'zod'
import type {
  ImmichMode,
  ImmichSourceSettings,
  PhotoFeedSettings,
  PhotoSourceSettings,
  UnsplashSourceSettings,
} from '../../shared/settings'
import type { AppConfig } from '../config/schema'
import { secretRef } from '../config/load'
import type { RawConfig } from '../config/stored'
import { photoFeedIdsOf } from '../photos/feeds'
import { secretName, secretState } from './connections'
import type { Environment } from './connections'
import { isRecord, parseSettingsBody, refusalFromProblems, SettingsRefusedError, UnknownItemError } from './refusal'
import type { SettingsChange } from './refusal'

// The photo sources and sharing, as the Photos tab edits them (issue 207): the
// frame (`photos.interval_seconds`, `match_orientation`, `cache_max_mb`, `video`), Immich, Unsplash,
// the local folder, `photos.feeds` and `share`. Pure, like features.ts: the
// routes hand in the stored config as written (`ConfigStore.raw()`) and save
// what comes back, and the store checks the whole config (ranges, ids, a feed
// whose source has no block). The Immich address and both keys are write-only:
// only the Immich host, and whether each key is set, are read back.
//
// The layouts, schedules and pools in the database can name a feed, and a pool
// can use the Immich and Unsplash blocks. A save that would take away a feed or
// a block one of them still uses is refused, naming them (`PhotoUses`).

type Entry = Record<string, unknown>

const IMMICH_MODES = ['albums', 'random', 'memories'] as const
const ORIENTATIONS = ['landscape', 'portrait', 'squarish'] as const
const LIVE_PHOTOS = ['still', 'motion'] as const
const PICKS = ['random', 'fixed'] as const
const FILTERS = ['low', 'high'] as const

// Bodies ----------------------------------------------------------------------
//
// Only the shapes are read here: the config's own checks give the ranges, and
// their problems are sorted back into the body's fields.

const unsplashId = z.union([z.string(), z.number()])

/** `PUT /api/settings/photos`. */
export const photoFrameBodySchema = z.strictObject({
  interval_seconds: z.number().optional(),
  match_orientation: z.boolean(),
  cache_max_mb: z.number(),
  video: z.strictObject({
    max_seconds: z.number().optional(),
    long: z.enum(['trim', 'skip']).optional(),
    loop_short: z.boolean().optional(),
    max_height: z.number().optional(),
  }).optional(),
})

const immichRandomBody = z.strictObject({
  count: z.number().optional(),
  person_ids: z.array(z.string()).optional(),
  taken_after: z.string().optional(),
  taken_before: z.string().optional(),
})

/** `PUT /api/settings/photos/immich`. */
export const immichBodySchema = z.strictObject({
  url: z.string().optional(),
  api_key: z.string().trim().min(1, 'must not be empty').optional(),
  mode: z.enum(IMMICH_MODES).nullable().optional(),
  album_ids: z.array(z.string()).optional(),
  random: immichRandomBody.optional(),
  videos: z.boolean().optional(),
  live_photos: z.enum(LIVE_PHOTOS).optional(),
  animations: z.boolean().optional(),
})

const unsplashPoolBody = {
  query: z.string().optional(),
  collections: z.array(unsplashId).optional(),
  topics: z.array(unsplashId).optional(),
  orientation: z.enum(ORIENTATIONS).optional(),
  content_filter: z.enum(FILTERS).optional(),
  count: z.number().optional(),
  pick: z.enum(PICKS).optional(),
  refresh_minutes: z.number().optional(),
}

/** `PUT /api/settings/photos/unsplash`. */
export const unsplashBodySchema = z.strictObject({
  access_key: z.string().trim().min(1, 'must not be empty').optional(),
  ...unsplashPoolBody,
})

/** `PUT /api/settings/photos/local`. */
export const localBodySchema = z.strictObject({
  path: z.string(),
  videos: z.boolean().optional(),
  animations: z.boolean().optional(),
})

/** `PUT /api/settings/photos/feeds/:id`: the feed without its id. */
export const photoFeedBodySchema = z.strictObject({
  name: z.string().optional(),
  immich: z.strictObject({
    mode: z.enum(IMMICH_MODES).optional(),
    album_ids: z.array(z.string()).optional(),
    random: immichRandomBody.optional(),
    videos: z.boolean().optional(),
    live_photos: z.enum(LIVE_PHOTOS).optional(),
    animations: z.boolean().optional(),
  }).optional(),
  unsplash: z.strictObject(unsplashPoolBody).optional(),
  local: localBodySchema.optional(),
})

/** `POST /api/settings/photos/feeds`. */
export const photoFeedCreateSchema = z.strictObject({
  id: z.string(),
  ...photoFeedBodySchema.shape,
})

/** `PUT /api/settings/share`. */
export const shareBodySchema = z.strictObject({
  enabled: z.boolean(),
  hold_minutes: z.number(),
  keep_days: z.number(),
  max_mb: z.number(),
  max_video_seconds: z.number(),
})

// What else names a feed ------------------------------------------------------

/** What in the database names a photo feed, or needs a source's block. Names are as people see them. */
export interface PhotoUses {
  layouts: readonly { name: string, feed: string | null }[]
  schedules: readonly { name: string, feeds: readonly string[] }[]
  pools: readonly { name: string, feeds: readonly string[], sources: readonly ('immich' | 'unsplash')[] }[]
}

export const NO_PHOTO_USES: PhotoUses = { layouts: [], schedules: [], pools: [] }

/** The feed ids a stored config sets up, as `photoFeedIdsOf` reads them, from the config as written. */
function feedIdsOf(raw: RawConfig): string[] {
  const photos = isRecord(raw.photos) ? raw.photos : undefined
  const share = { enabled: !(isRecord(raw.share) && raw.share.enabled === false) }
  return photoFeedIdsOf(photos ? { immich: photos.immich, local: photos.local, unsplash: photos.unsplash, feeds: entries(photos.feeds).map(feed => ({ id: String(feed.id) })) } : undefined, share)
}

/** The source blocks a pool's own sources may need, that `raw` has. */
function blocksOf(raw: RawConfig): ('immich' | 'unsplash')[] {
  const photos = isRecord(raw.photos) ? raw.photos : {}
  return (['immich', 'unsplash'] as const).filter(source => photos[source] !== undefined)
}

/** Why `after` may not be saved: a feed or block it drops that something in the database still uses. Empty when it may. */
export function lostPhotoUses(before: RawConfig, after: RawConfig, uses: PhotoUses): string[] {
  const kept = new Set(feedIdsOf(after))
  const lost = feedIdsOf(before).filter(id => !kept.has(id))
  const keptBlocks = new Set(blocksOf(after))
  const lostBlocks = blocksOf(before).filter(source => !keptBlocks.has(source))
  const ofFeeds = lost.flatMap(feed => [
    ...uses.layouts.filter(layout => layout.feed === feed).map(({ name }) => `The feed ${feed} is still shown by the layout ${name}`),
    ...uses.schedules.filter(schedule => schedule.feeds.includes(feed)).map(({ name }) => `The feed ${feed} is still shown by the schedule ${name}`),
    ...uses.pools.filter(pool => pool.feeds.includes(feed)).map(({ name }) => `The feed ${feed} is still a source of the pool ${name}`),
  ])
  const ofBlocks = lostBlocks.flatMap(source => uses.pools
    .filter(pool => pool.sources.includes(source))
    .map(({ name }) => `${source === 'immich' ? 'Immich' : 'Unsplash'} is still a source of the pool ${name}`))
  return [...ofFeeds, ...ofBlocks]
}

/** Refuses a change that takes away something still in use; otherwise passes it on. */
function checked(before: RawConfig, change: SettingsChange, uses: PhotoUses): SettingsChange {
  const problems = lostPhotoUses(before, change.raw, uses)
  if (problems.length > 0) throw new SettingsRefusedError({ fields: {}, problems })
  return change
}

// Reading ---------------------------------------------------------------------

/** `host:port` of an address, and nothing else. */
function hostOf(address: string): string | null {
  try {
    return new URL(address).host || null
  } catch {
    return null
  }
}

const isMode = (value: unknown): value is ImmichMode => (IMMICH_MODES as readonly unknown[]).includes(value)

/** The `photos` block of the config in force. */
type PhotosInForce = NonNullable<AppConfig['photos']>

/** A feed as written, with what it leaves out left out. */
function feedSettings(feed: PhotosInForce['feeds'][number]): PhotoFeedSettings {
  const copy = JSON.parse(JSON.stringify(feed)) as PhotoFeedSettings
  return { ...copy, source: feed.immich ? 'immich' : feed.unsplash ? 'unsplash' : 'local' }
}

/** The `photos.immich` block as the config in force has it, with what was `written` for it. */
function immichSettings(immich: NonNullable<PhotosInForce['immich']>, written: Entry, env: Environment): ImmichSourceSettings {
  return {
    where: hostOf(immich.url),
    api_key: secretState(written.api_key, env),
    mode: isMode(written.mode) ? written.mode : null,
    album_ids: [...immich.album_ids],
    random: {
      count: immich.random.count,
      person_ids: [...immich.random.person_ids],
      taken_after: immich.random.taken_after ?? null,
      taken_before: immich.random.taken_before ?? null,
    },
    videos: immich.videos,
    live_photos: immich.live_photos,
    animations: immich.animations,
  }
}

/** The `photos.unsplash` block as the config in force has it, with what was `written` for it. */
function unsplashSettings(unsplash: NonNullable<PhotosInForce['unsplash']>, written: Entry, env: Environment): UnsplashSourceSettings {
  // A block that names none of the three is a search for "landscape": shown as none chosen, so a save keeps it that way.
  const chosen = ['query', 'collections', 'topics'].some(key => written[key] !== undefined)
  return {
    access_key: secretState(written.access_key, env),
    query: chosen ? unsplash.query ?? null : null,
    collections: unsplash.collections ? [...unsplash.collections] : null,
    topics: unsplash.topics ? [...unsplash.topics] : null,
    orientation: unsplash.orientation ?? null,
    content_filter: unsplash.content_filter,
    count: unsplash.count,
    pick: unsplash.pick,
    refresh_minutes: unsplash.refresh_minutes,
  }
}

/** The photo sources and sharing as the config in force has them, with what was written for each from `raw`. No address or key. */
export function photoSourceSettings(config: Pick<AppConfig, 'photos' | 'share'>, raw: RawConfig, env: Environment): PhotoSourceSettings {
  const { photos, share } = config
  const written = photosOf(raw)
  const blockOf = (source: 'immich' | 'unsplash'): Entry => {
    const block = written[source]
    return isRecord(block) ? block : {}
  }
  return {
    photos: photos
      ? {
          interval_seconds: photos.interval_seconds,
          // `landscape_only` is the older name of the same switch.
          match_orientation: photos.match_orientation || photos.landscape_only,
          cache_max_mb: photos.cache_max_mb,
          video: { max_seconds: photos.video.max_seconds, long: photos.video.long, loop_short: photos.video.loop_short, max_height: photos.video.max_height },
          immich: photos.immich ? immichSettings(photos.immich, blockOf('immich'), env) : null,
          unsplash: photos.unsplash ? unsplashSettings(photos.unsplash, blockOf('unsplash'), env) : null,
          local: photos.local ? { path: photos.local.path, videos: photos.local.videos, animations: photos.local.animations } : null,
          feeds: photos.feeds.map(feedSettings),
        }
      : null,
    share: { enabled: share.enabled, hold_minutes: share.hold_minutes, keep_days: share.keep_days, max_mb: share.max_mb, max_video_seconds: share.max_video_seconds },
  }
}

// Writing ---------------------------------------------------------------------

function entries(value: unknown): Entry[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

/** Only the keys that are set, so a key the body left out takes the config's default. */
function defined(entry: Entry): Entry {
  return Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined))
}

/** Like `defined`, and undefined when nothing is left. */
function definedOrNone(entry: Entry | undefined): Entry | undefined {
  if (entry === undefined) return undefined
  const kept = defined(entry)
  return Object.keys(kept).length > 0 ? kept : undefined
}

function without(entry: Entry, key: string): Entry {
  const copy = { ...entry }
  Reflect.deleteProperty(copy, key)
  return copy
}

/** The `photos` block as written, or a new one. */
function photosOf(raw: RawConfig): Entry {
  return isRecord(raw.photos) ? { ...raw.photos } : {}
}

function withPhotos(raw: RawConfig, photos: Entry): RawConfig {
  return { ...raw, photos }
}

/** Sets the frame: how long each photo stays (left out, it is kept as it is), whether photos of the other shape are left out, the cache's size and how videos are made. Makes the `photos` block if there is none. */
export function applyPhotoFrame(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(photoFrameBodySchema, input)
  const photos = without(photosOf(raw), 'landscape_only')
  const video = definedOrNone(body.video)
  const interval = body.interval_seconds === undefined ? {} : { interval_seconds: body.interval_seconds }
  const next = defined({ ...photos, ...interval, match_orientation: body.match_orientation, cache_max_mb: body.cache_max_mb, video })
  if (video === undefined) Reflect.deleteProperty(next, 'video')
  return { raw: withPhotos(raw, next), secrets: {}, refusal: problems => refusalFromProblems(problems, 'photos') }
}

/** The feeds of `photos.feeds` that take their photos from `source`. */
function feedsUsing(raw: RawConfig, source: 'immich' | 'unsplash'): string[] {
  return entries(photosOf(raw).feeds).filter(feed => feed[source] !== undefined).map(feed => String(feed.id))
}

/** Sets up Immich, or changes it. The address and key left out keep the saved ones; with none saved they are needed. */
export function applyImmich(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(immichBodySchema, input)
  const photos = photosOf(raw)
  const current = isRecord(photos.immich) ? photos.immich : undefined
  const fields: Record<string, string> = {}
  const url = body.url?.trim() || (typeof current?.url === 'string' ? current.url : undefined)
  if (url === undefined) fields.url = 'is needed, as none is saved yet'
  const secrets: Record<string, string | null> = {}
  let apiKey: unknown = current?.api_key
  if (body.api_key !== undefined) {
    const name = secretName(current?.api_key, 'immich_api_key', raw)
    secrets[name] = body.api_key
    apiKey = secretRef(name)
  } else if (apiKey === undefined) {
    fields.api_key = 'is needed, as none is saved yet'
  }
  if (Object.keys(fields).length > 0) throw new SettingsRefusedError({ fields, problems: [] })
  const immich = defined({
    url,
    api_key: apiKey,
    mode: body.mode ?? undefined,
    album_ids: body.album_ids && body.album_ids.length > 0 ? body.album_ids : undefined,
    random: definedOrNone(body.random),
    videos: body.videos,
    live_photos: body.live_photos,
    animations: body.animations,
  })
  return { raw: withPhotos(raw, { ...photos, immich }), secrets, refusal: problems => refusalFromProblems(problems, 'photos.immich') }
}

/** Sets up Unsplash, or changes it. The key left out keeps the saved one; with none saved it is needed. */
export function applyUnsplash(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(unsplashBodySchema, input)
  const photos = photosOf(raw)
  const current = isRecord(photos.unsplash) ? photos.unsplash : undefined
  const secrets: Record<string, string | null> = {}
  let accessKey: unknown = current?.access_key
  if (body.access_key !== undefined) {
    const name = secretName(current?.access_key, 'unsplash_access_key', raw)
    secrets[name] = body.access_key
    accessKey = secretRef(name)
  } else if (accessKey === undefined) {
    throw new SettingsRefusedError({ fields: { access_key: 'is needed, as none is saved yet' }, problems: [] })
  }
  const { access_key: _key, ...rest } = body
  const unsplash = defined({ access_key: accessKey, ...rest, query: rest.query?.trim() || undefined })
  return { raw: withPhotos(raw, { ...photos, unsplash }), secrets, refusal: problems => refusalFromProblems(problems, 'photos.unsplash') }
}

/** Sets the local folder, or changes it. */
export function applyLocal(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(localBodySchema, input)
  const photos = photosOf(raw)
  return { raw: withPhotos(raw, { ...photos, local: defined({ ...body }) }), secrets: {}, refusal: problems => refusalFromProblems(problems, 'photos.local') }
}

const SOURCE_LABELS = { immich: 'Immich', unsplash: 'Unsplash', local: 'The local folder' } as const

/**
 * Takes a source's block away. Refused while a feed of `photos.feeds` takes its
 * key or address from it, or while something in the database shows its feed.
 * A saved key goes when nothing names it any more.
 */
export function removePhotoSource(raw: RawConfig, source: 'immich' | 'unsplash' | 'local', uses: PhotoUses): SettingsChange {
  const photos = photosOf(raw)
  if (photos[source] === undefined) return { raw, secrets: {} }
  if (source !== 'local') {
    const feeds = feedsUsing(raw, source)
    if (feeds.length > 0) throw new SettingsRefusedError({ fields: {}, problems: feeds.map(feed => `${SOURCE_LABELS[source]} is still the source of the feed ${feed}`) })
  }
  return checked(raw, { raw: withPhotos(raw, without(photos, source)), secrets: {} }, uses)
}

/** A feed as written: a name left out is left out, and so is what the source leaves out. */
function feedEntry(id: string, body: z.output<typeof photoFeedBodySchema>): Entry {
  const tidy = (source: Entry | undefined): Entry | undefined => {
    if (source === undefined) return undefined
    const kept = defined({ ...source, random: isRecord(source.random) ? definedOrNone(source.random) : undefined })
    return kept
  }
  const unsplash = body.unsplash ? tidy({ ...body.unsplash, query: body.unsplash.query?.trim() || undefined }) : undefined
  return defined({ id, name: body.name?.trim() || undefined, immich: tidy(body.immich), unsplash, local: tidy(body.local) })
}

/** Adds a feed at the end of `photos.feeds`. */
export function applyPhotoFeedCreate(raw: RawConfig, input: unknown): SettingsChange {
  const { id, ...body } = parseSettingsBody(photoFeedCreateSchema, input)
  const photos = photosOf(raw)
  const feeds = entries(photos.feeds)
  if (feeds.some(feed => feed.id === id)) throw new SettingsRefusedError({ fields: { id: 'is already the id of a feed' }, problems: [] })
  return {
    raw: withPhotos(raw, { ...photos, feeds: [...feeds, feedEntry(id, body)] }),
    secrets: {},
    refusal: problems => refusalFromProblems(problems, `photos.feeds[${feeds.length}]`),
  }
}

/** Replaces a feed. Its id stays. */
export function applyPhotoFeedUpdate(raw: RawConfig, id: string, input: unknown): SettingsChange {
  const photos = photosOf(raw)
  const feeds = entries(photos.feeds)
  const index = feeds.findIndex(feed => feed.id === id)
  if (index === -1) throw new UnknownItemError('photo feed', id)
  const body = parseSettingsBody(photoFeedBodySchema, input)
  const next = feedEntry(id, body)
  return {
    raw: withPhotos(raw, { ...photos, feeds: feeds.map((feed, i) => i === index ? next : feed) }),
    secrets: {},
    refusal: problems => refusalFromProblems(problems, `photos.feeds[${index}]`),
  }
}

/** Removes a feed, unless a layout, schedule or pool still shows it (or a display starts on it: the config's own check). */
export function applyPhotoFeedRemove(raw: RawConfig, id: string, uses: PhotoUses): SettingsChange {
  const photos = photosOf(raw)
  const feeds = entries(photos.feeds)
  if (!feeds.some(feed => feed.id === id)) throw new UnknownItemError('photo feed', id)
  const rest = feeds.filter(feed => feed.id !== id)
  return checked(raw, { raw: withPhotos(raw, rest.length > 0 ? { ...photos, feeds: rest } : without(photos, 'feeds')), secrets: {} }, uses)
}

/** Sets sharing. Turning it off is refused while something shows the Shared feed. */
export function applyShare(raw: RawConfig, input: unknown, uses: PhotoUses): SettingsChange {
  const body = parseSettingsBody(shareBodySchema, input)
  return checked(raw, { raw: { ...raw, share: { ...body } }, secrets: {}, refusal: problems => refusalFromProblems(problems, 'share') }, uses)
}
