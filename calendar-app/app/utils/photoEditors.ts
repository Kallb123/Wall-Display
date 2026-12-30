import type {
  ImmichFeedOverrides,
  ImmichMode,
  ImmichSourceSettings,
  ImmichUpdate,
  LocalSourceSettings,
  LocalUpdate,
  PhotoFeedBody,
  PhotoFeedSettings,
  PhotoFrameUpdate,
  PhotoSourceSettings,
  ShareSettings,
  ShareUpdate,
  UnsplashFeedOverrides,
  UnsplashOrientation,
  UnsplashSourceSettings,
  UnsplashUpdate,
} from '../../shared/settings'
import { keptSecret, secretChange } from './connections'
import type { SecretDraft } from './connections'
import { typedNumber } from './setupEditors'

// The drafts of the Photos tab's photo editors (issue 207): the frame, Immich,
// Unsplash, the local folder, the feeds and sharing, and the bodies they send.
// Pure, like setupEditors.ts: a component keeps a draft, compares the body it
// makes with the one the saved settings make to know whether there is anything
// to save, and sends it. Numbers are drafted as typed, so the server's message
// says what is wrong with one. Lists of ids are typed as text, one per line or
// separated by commas.

const numberText = (value: number | null | undefined): string => value === null || value === undefined ? '' : String(value)

/** Ids typed one per line or with commas between them. */
export function idList(text: string): string[] {
  return text.split(/[\s,]+/).map(id => id.trim()).filter(id => id !== '')
}

/** A list of ids as the box shows it. */
export const idText = (ids: readonly string[] | null | undefined): string => (ids ?? []).join(', ')

// The frame -------------------------------------------------------------------

export interface PhotoFrameDraft {
  intervalSeconds: string
  matchOrientation: boolean
  cacheMaxMb: string
  maxSeconds: string
  long: 'trim' | 'skip'
  loopShort: boolean
  maxHeight: string
}

/** The frame as saved, or the config's defaults when there is no `photos` block. */
export function photoFrameDraftFrom(photos: PhotoSourceSettings['photos']): PhotoFrameDraft {
  return {
    intervalSeconds: numberText(photos?.interval_seconds ?? 60),
    matchOrientation: photos?.match_orientation ?? false,
    cacheMaxMb: numberText(photos?.cache_max_mb ?? 2048),
    maxSeconds: numberText(photos?.video.max_seconds ?? 60),
    long: photos?.video.long ?? 'trim',
    loopShort: photos?.video.loop_short ?? false,
    maxHeight: numberText(photos?.video.max_height ?? 1080),
  }
}

export function photoFrameBody(draft: PhotoFrameDraft): PhotoFrameUpdate {
  return {
    interval_seconds: typedNumber(draft.intervalSeconds) as number,
    match_orientation: draft.matchOrientation,
    cache_max_mb: typedNumber(draft.cacheMaxMb) as number,
    video: {
      max_seconds: typedNumber(draft.maxSeconds) as number,
      long: draft.long,
      loop_short: draft.loopShort,
      max_height: typedNumber(draft.maxHeight) as number,
    },
  }
}

// Immich ----------------------------------------------------------------------

export const IMMICH_MODE_CHOICES: readonly { value: '' | ImmichMode, label: string }[] = [
  { value: '', label: 'Albums, else random' },
  { value: 'albums', label: 'Albums' },
  { value: 'random', label: 'Random' },
  { value: 'memories', label: 'Memories (on this day)' },
]

export interface ImmichDraft {
  /** Blank keeps the saved address. */
  url: string
  apiKey: SecretDraft
  mode: '' | ImmichMode
  albumIds: string
  count: string
  personIds: string
  takenAfter: string
  takenBefore: string
  videos: boolean
  livePhotos: 'still' | 'motion'
  animations: boolean
}

export function immichDraftFrom(saved: ImmichSourceSettings | null): ImmichDraft {
  return {
    url: '',
    apiKey: keptSecret(),
    mode: saved?.mode ?? '',
    albumIds: idText(saved?.album_ids),
    count: numberText(saved?.random.count ?? 200),
    personIds: idText(saved?.random.person_ids),
    takenAfter: saved?.random.taken_after ?? '',
    takenBefore: saved?.random.taken_before ?? '',
    videos: saved?.videos ?? false,
    livePhotos: saved?.live_photos ?? 'still',
    animations: saved?.animations ?? true,
  }
}

export function immichBody(saved: ImmichSourceSettings | null, draft: ImmichDraft): ImmichUpdate {
  const url = draft.url.trim()
  const apiKey = secretChange(saved?.api_key ?? 'not_set', draft.apiKey)
  return {
    ...(url === '' ? {} : { url }),
    // The key can be replaced, never cleared: Immich can't be read without one.
    ...(typeof apiKey === 'string' ? { api_key: apiKey } : {}),
    mode: draft.mode === '' ? null : draft.mode,
    album_ids: idList(draft.albumIds),
    random: {
      count: typedNumber(draft.count) as number,
      person_ids: idList(draft.personIds),
      ...(draft.takenAfter === '' ? {} : { taken_after: draft.takenAfter }),
      ...(draft.takenBefore === '' ? {} : { taken_before: draft.takenBefore }),
    },
    videos: draft.videos,
    live_photos: draft.livePhotos,
    animations: draft.animations,
  }
}

// Unsplash --------------------------------------------------------------------

export type UnsplashWhat = 'default' | 'query' | 'collections' | 'topics'

export const UNSPLASH_WHAT_CHOICES: readonly { value: UnsplashWhat, label: string }[] = [
  { value: 'default', label: 'Landscapes' },
  { value: 'query', label: 'A search' },
  { value: 'collections', label: 'Collections' },
  { value: 'topics', label: 'Topics' },
]

export const UNSPLASH_ORIENTATION_CHOICES: readonly { value: '' | UnsplashOrientation, label: string }[] = [
  { value: '', label: 'Any shape' },
  { value: 'landscape', label: 'Landscape' },
  { value: 'portrait', label: 'Portrait' },
  { value: 'squarish', label: 'Square' },
]

export interface UnsplashDraft {
  accessKey: SecretDraft
  what: UnsplashWhat
  query: string
  collections: string
  topics: string
  orientation: '' | UnsplashOrientation
  contentFilter: 'low' | 'high'
  count: string
  pick: 'random' | 'fixed'
  refreshMinutes: string
}

/** What a block or a feed shows: a search, collections, topics, or none chosen. */
function unsplashWhatOf(settings: { query?: string | null, collections?: string[] | null, topics?: string[] | null } | null | undefined): UnsplashWhat {
  if (settings?.collections) return 'collections'
  if (settings?.topics) return 'topics'
  if (settings?.query) return 'query'
  return 'default'
}

export function unsplashDraftFrom(saved: UnsplashSourceSettings | null): UnsplashDraft {
  return {
    accessKey: keptSecret(),
    what: unsplashWhatOf(saved),
    query: saved?.query ?? '',
    collections: idText(saved?.collections),
    topics: idText(saved?.topics),
    orientation: saved?.orientation ?? '',
    contentFilter: saved?.content_filter ?? 'high',
    count: numberText(saved?.count ?? 60),
    pick: saved?.pick ?? 'random',
    refreshMinutes: numberText(saved?.refresh_minutes ?? 60),
  }
}

/** The search, collections or topics a draft chose, as a body has them. */
function unsplashWhatBody(draft: Pick<UnsplashDraft, 'what' | 'query' | 'collections' | 'topics'>): Pick<UnsplashUpdate, 'query' | 'collections' | 'topics'> {
  if (draft.what === 'query') return { query: draft.query.trim() }
  if (draft.what === 'collections') return { collections: idList(draft.collections) }
  if (draft.what === 'topics') return { topics: idList(draft.topics) }
  return {}
}

export function unsplashBody(saved: UnsplashSourceSettings | null, draft: UnsplashDraft): UnsplashUpdate {
  const accessKey = secretChange(saved?.access_key ?? 'not_set', draft.accessKey)
  return {
    ...(typeof accessKey === 'string' ? { access_key: accessKey } : {}),
    ...unsplashWhatBody(draft),
    ...(draft.orientation === '' ? {} : { orientation: draft.orientation }),
    content_filter: draft.contentFilter,
    count: typedNumber(draft.count) as number,
    pick: draft.pick,
    refresh_minutes: typedNumber(draft.refreshMinutes) as number,
  }
}

// The local folder ------------------------------------------------------------

export interface LocalDraft {
  path: string
  videos: boolean
  animations: boolean
}

export function localDraftFrom(saved: LocalSourceSettings | null): LocalDraft {
  return { path: saved?.path ?? '', videos: saved?.videos ?? false, animations: saved?.animations ?? true }
}

export function localBody(draft: LocalDraft): LocalUpdate {
  return { path: draft.path.trim(), videos: draft.videos, animations: draft.animations }
}

// Sharing ---------------------------------------------------------------------

export interface ShareDraft {
  enabled: boolean
  holdMinutes: string
  keepDays: string
  maxMb: string
  maxVideoSeconds: string
}

export function shareDraftFrom(saved: ShareSettings): ShareDraft {
  return {
    enabled: saved.enabled,
    holdMinutes: numberText(saved.hold_minutes),
    keepDays: numberText(saved.keep_days),
    maxMb: numberText(saved.max_mb),
    maxVideoSeconds: numberText(saved.max_video_seconds),
  }
}

export function shareBody(draft: ShareDraft): ShareUpdate {
  return {
    enabled: draft.enabled,
    hold_minutes: typedNumber(draft.holdMinutes) as number,
    keep_days: typedNumber(draft.keepDays) as number,
    max_mb: typedNumber(draft.maxMb) as number,
    max_video_seconds: typedNumber(draft.maxVideoSeconds) as number,
  }
}

// Feeds -----------------------------------------------------------------------
//
// A feed lays some settings over its source's block; what it leaves out
// follows the block. The form edits the settings people change most, and a
// save keeps the rest of what the feed was written with (Immich's random
// filters, say), unless the source changed.

export type PhotoFeedSource = PhotoFeedSettings['source']

/** A switch a feed may leave to its source: '' follows the block. */
export type FollowSwitch = '' | 'on' | 'off'

export const FEED_SOURCE_LABELS: Record<PhotoFeedSource, string> = { immich: 'Immich', unsplash: 'Unsplash', local: 'A folder' }

const switchOf = (value: boolean | undefined): FollowSwitch => value === undefined ? '' : value ? 'on' : 'off'
const switchValue = (value: FollowSwitch): boolean | undefined => value === '' ? undefined : value === 'on'

export interface PhotoFeedDraft {
  name: string
  source: PhotoFeedSource
  immichMode: '' | ImmichMode
  albumIds: string
  unsplashWhat: UnsplashWhat
  query: string
  collections: string
  topics: string
  orientation: '' | UnsplashOrientation
  count: string
  path: string
  videos: FollowSwitch
  animations: FollowSwitch
}

/** The first source with a block that is set up, else a folder. */
function firstSource(photos: PhotoSourceSettings['photos']): PhotoFeedSource {
  if (photos?.immich) return 'immich'
  return photos?.unsplash ? 'unsplash' : 'local'
}

/** A feed's draft. A new one takes its source from the first block that is set up, else a folder. */
export function photoFeedDraftFrom(feed: PhotoFeedSettings | null, photos: PhotoSourceSettings['photos'] = null): PhotoFeedDraft {
  const immich: ImmichFeedOverrides = feed?.immich ?? {}
  const unsplash: UnsplashFeedOverrides = feed?.unsplash ?? {}
  const local: Partial<NonNullable<PhotoFeedSettings['local']>> = feed?.local ?? {}
  return {
    name: feed?.name ?? '',
    source: feed?.source ?? firstSource(photos),
    immichMode: immich.mode ?? '',
    albumIds: idText(immich.album_ids),
    unsplashWhat: unsplashWhatOf(unsplash),
    query: unsplash.query ?? '',
    collections: idText(unsplash.collections),
    topics: idText(unsplash.topics),
    orientation: unsplash.orientation ?? '',
    count: numberText(unsplash.count),
    path: local.path ?? '',
    videos: switchOf(immich.videos ?? local.videos),
    animations: switchOf(immich.animations ?? local.animations),
  }
}

/** Sets `key` to `value`, or takes it out when `value` is undefined. */
function put<T extends object, K extends keyof T>(target: T, key: K, value: T[K] | undefined): void {
  if (value === undefined) Reflect.deleteProperty(target, key)
  else target[key] = value
}

export function photoFeedBody(saved: PhotoFeedSettings | null, draft: PhotoFeedDraft): PhotoFeedBody {
  const name = draft.name.trim()
  const body: PhotoFeedBody = name === '' ? {} : { name }
  // What else the feed was written with is kept, while its source stays the same.
  const kept = <T>(value: T | undefined): T => JSON.parse(JSON.stringify(saved?.source === draft.source && value ? value : {})) as T
  if (draft.source === 'immich') {
    const immich = kept<ImmichFeedOverrides>(saved?.immich)
    put(immich, 'mode', draft.immichMode === '' ? undefined : draft.immichMode)
    const albums = idList(draft.albumIds)
    put(immich, 'album_ids', albums.length > 0 ? albums : undefined)
    put(immich, 'videos', switchValue(draft.videos))
    put(immich, 'animations', switchValue(draft.animations))
    body.immich = immich
  } else if (draft.source === 'unsplash') {
    const unsplash = kept<UnsplashFeedOverrides>(saved?.unsplash)
    for (const key of ['query', 'collections', 'topics'] as const) Reflect.deleteProperty(unsplash, key)
    Object.assign(unsplash, unsplashWhatBody({ what: draft.unsplashWhat, query: draft.query, collections: draft.collections, topics: draft.topics }))
    put(unsplash, 'orientation', draft.orientation === '' ? undefined : draft.orientation)
    put(unsplash, 'count', typedNumber(draft.count) ?? undefined)
    body.unsplash = unsplash
  } else {
    body.local = { path: draft.path.trim() }
    put(body.local, 'videos', switchValue(draft.videos))
    put(body.local, 'animations', switchValue(draft.animations))
  }
  return body
}

/** What a feed's line in the list says about it. */
export function photoFeedSummary(feed: PhotoFeedSettings): string {
  if (feed.local) return `${FEED_SOURCE_LABELS.local} · ${feed.local.path}`
  if (feed.unsplash) {
    const what = feed.unsplash.collections
      ? `collections ${feed.unsplash.collections.join(', ')}`
      : feed.unsplash.topics ? `topics ${feed.unsplash.topics.join(', ')}` : feed.unsplash.query ? `search "${feed.unsplash.query}"` : 'as the Unsplash source'
    return `${FEED_SOURCE_LABELS.unsplash} · ${what}`
  }
  const immich = feed.immich ?? {}
  const albums = immich.album_ids?.length ?? 0
  const mode = immich.mode ?? (albums > 0 ? 'albums' : undefined)
  return `${FEED_SOURCE_LABELS.immich} · ${mode === 'albums' ? `${albums} ${albums === 1 ? 'album' : 'albums'}` : mode ?? 'as the Immich source'}`
}
