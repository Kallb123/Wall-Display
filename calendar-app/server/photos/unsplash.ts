import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { UnsplashConfig } from '../config/schema'
import type { PhotoDetails } from '../../shared/photoHistory'
import { discard, errorCode } from '../sources/http'
import { readBytes } from './http'
import { cleanText, compactDetails, joinText } from './text'
import { PhotoProviderError } from './types'
import type { PhotoListing, PhotoProvider } from './types'

// The Unsplash provider. It lists a pool of photos from a search, from some
// collections or from some topics, a page of 30 at a time, and fetches an
// image of each from Unsplash's image host at a display's size, never the
// full-size original. The access key goes in the `Authorization: Client-ID`
// header of requests to api.unsplash.com and nowhere else: the image host is
// sent no credentials at all, and the one other address that is followed (the
// `download_location` Unsplash asks to be pinged when a photo is used) is only
// called if it is on api.unsplash.com over https. Every message is written
// here as plain text and never built from the request, the response or the
// error that was caught, because those can quote the address.
//
// Unsplash allows a demo key 50 requests an hour. A listing costs one request
// per page of 30 (a pool of 60 is two), the photos themselves come from the
// image host, which is not counted, and the service lists this provider only
// every `refresh_minutes` (see `refreshIntervalMs`), so a listing alone stays
// far from the limit. The other thing that costs requests is the ping Unsplash's
// API guidelines ask for when a photo is used (its `download_location`): one per
// new photo shown, which for a frame that changes photo every minute would be
// 60 an hour, more than the whole allowance. So every answer from the API says
// how many requests are left (`X-Ratelimit-Remaining`), and the pings are
// skipped while that is below a reserve, so the listings keep their budget. If
// the limit is reached all the same, the photos already known keep rotating.
//
// The pick is either `fixed` (the search, collection or topic is read page by
// page, which gives the same photos until they change on Unsplash) or `random`
// (each listing asks `/photos/random`, which gives new photos every time; the
// ones shown lately stay in the pool, as Immich's random mode does).
//
// The hourly limit belongs to the access key, not to a provider: a pool can run
// several searches on one key. So what the API last said is left is kept per key
// (see `budgetFor`) and shared by every provider using it.

export interface UnsplashProviderOptions {
  /** The feed id this provider is. Default: `unsplash`, the source's own. */
  id?: string
  /** The feed's name for the settings page. */
  name?: string
  /** For tests. Default: the global `fetch`. */
  fetch?: typeof fetch
  /** For each request, the body included. Default 30 000. */
  timeoutMs?: number
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn'>
}

type Settings = Pick<UnsplashConfig, 'access_key' | 'query' | 'collections' | 'topics' | 'orientation' | 'content_filter' | 'count' | 'pick' | 'refresh_minutes'>

const API = 'https://api.unsplash.com'
const API_HOST = 'api.unsplash.com'
const IMAGE_HOST = 'images.unsplash.com'

const DEFAULT_TIMEOUT_MS = 30_000
/** The largest JSON answer accepted: a page of 30 photos is some tens of KB. */
const MAX_JSON_BYTES = 8 * 1024 * 1024
/** The largest image accepted. At 2560 px they are a few hundred KB. */
const MAX_IMAGE_BYTES = 32 * 1024 * 1024
/** How much of a 403's body is read to tell a rate limit from a refused key. */
const MAX_ERROR_BYTES = 64 * 1024
/** What a page asks for, which is Unsplash's default and most of what it gives for a search. */
const PAGE_SIZE = 30
/** The most `/photos/random` gives in one request. */
const RANDOM_MAX = 30
/** How many photos shown from earlier random listings stay in the pool, so that the cache is not thrown away at every listing. */
const KEEP_SHOWN = 100
/** The requests left in the hour below which a download ping is not worth one of them. */
const RESERVE = 10
/** The longest side asked of the image host: the stage is 2560 px, so this is never upscaled. */
const IMAGE_SIDE = 2560
/** The longest credit kept, so an odd name can't fill the frame. */
const MAX_CREDIT_NAME = 80
/**
 * What Unsplash's API guidelines ask every link back to it to carry
 * (`?utm_source=<app>&utm_medium=referral`), so that it can tell where visits
 * come from.
 */
export const UNSPLASH_UTM_SOURCE = 'wall_display'
/** A user name as Unsplash writes it: what may go in the path of the photographer's page. */
const USERNAME = /^[\w.-]+$/

/** What may be put in a path: a collection id or a topic slug (or topic id). */
const PATH_ID = /^[A-Za-z0-9_-]{1,64}$/
/** The id of a photo: what Unsplash uses in its own addresses. */
const PHOTO_ID = /^[A-Za-z0-9_-]{1,64}$/

/** What the API last said about a key's hourly budget, shared by every provider that uses the key. */
interface Budget {
  /** The requests left this hour as the last answer from the API said, or null before any has. */
  remaining: number | null
  /** Whether download pings are being skipped, so that it is only logged when that starts or stops. */
  skipping: boolean
}

const budgets = new Map<string, Budget>()

/** The budget of an access key. Keyed by a hash, so the key itself is not held as a map key. */
function budgetFor(accessKey: string): Budget {
  const key = createHash('sha256').update(accessKey).digest('hex')
  let budget = budgets.get(key)
  if (!budget) {
    budget = { remaining: null, skipping: false }
    budgets.set(key, budget)
  }
  return budget
}

/** Forgets every key's budget. For tests. */
export function resetUnsplashBudgets(): void {
  budgets.clear()
}

const GONE = 'That photo is no longer on Unsplash'

// Only what the pool needs. A photo that lacks any of it is skipped (see
// `listings`), but keys we don't use are ignored.
const photo = z.object({
  id: z.string(),
  width: z.number().nullish().catch(undefined),
  height: z.number().nullish().catch(undefined),
  urls: z.object({ raw: z.string() }),
  user: z.object({
    name: z.string(),
    username: z.string().nullish().catch(undefined),
  }),
  links: z.object({ download_location: z.string(), html: z.string().nullish().catch(undefined) }),
  // Niceties for the photo history: a photo is never skipped for lacking or mangling them.
  description: z.string().nullish().catch(undefined),
  alt_description: z.string().nullish().catch(undefined),
  location: z.object({
    name: z.string().nullish().catch(undefined),
    city: z.string().nullish().catch(undefined),
    country: z.string().nullish().catch(undefined),
  }).nullish().catch(undefined),
  exif: z.object({
    make: z.string().nullish().catch(undefined),
    model: z.string().nullish().catch(undefined),
  }).nullish().catch(undefined),
})
type UnsplashPhoto = z.output<typeof photo>

const searchPage = z.object({
  results: z.array(z.unknown()),
  total_pages: z.number().nullish().catch(undefined),
})
const photoPage = z.array(z.unknown())

/** A listed photo and what is kept of it until it is fetched. */
interface Entry {
  listing: PhotoListing
  known: Known
}

/** What is kept of a listed photo until it is fetched. */
interface Known {
  /** The image address, already checked and with the size asked for. */
  image: string
  /** Where to report that the photo was used, or null if it isn't an address we will call. */
  download: string | null
}

/**
 * `raw` as an address on Unsplash's image host asking for a display-sized
 * JPEG, or null if it is anything else (another host, plain http, credentials
 * in it). It keeps the parameters Unsplash put on it (`ixid`, which its
 * statistics use) and sets the size, the format and the quality over them.
 */
export function imageUrl(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.hostname !== IMAGE_HOST || url.port !== '' || url.username !== '' || url.password !== '') return null
  url.hash = ''
  url.searchParams.set('w', String(IMAGE_SIDE))
  url.searchParams.set('h', String(IMAGE_SIDE))
  url.searchParams.set('fit', 'max')
  url.searchParams.set('fm', 'jpg')
  url.searchParams.set('q', '85')
  return url.href
}

/** `address` if it is on api.unsplash.com over https and carries no credentials, otherwise null. */
function apiAddress(address: string): string | null {
  try {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.hostname !== API_HOST || url.port !== '' || url.username !== '' || url.password !== '') return null
    url.hash = ''
    return url.href
  } catch {
    return null
  }
}

/** The credit to show: the photographer's name with anything unprintable taken out, or null if nothing is left. */
function creditFor(name: string): string | null {
  const clean = name.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_CREDIT_NAME).trim()
  return clean === '' ? null : `Photo by ${clean} on Unsplash`
}

/** `address` with the referral parameters Unsplash asks for added. */
function withReferral(url: URL): string {
  url.search = ''
  url.hash = ''
  url.searchParams.set('utm_source', UNSPLASH_UTM_SOURCE)
  url.searchParams.set('utm_medium', 'referral')
  return url.href
}

/** The photographer's page on Unsplash, from their user name, or null if it isn't one. */
function photographerUrl(username: string | null | undefined): string | null {
  if (!username || !USERNAME.test(username)) return null
  return withReferral(new URL(`https://unsplash.com/@${username}`))
}

/** The photo's page, if `address` is an https address on unsplash.com with no credentials in it, else null. */
function photoPageUrl(address: string | null | undefined): string | null {
  if (!address) return null
  try {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.hostname !== 'unsplash.com' || url.port !== '' || url.username !== '' || url.password !== '') return null
    return withReferral(url)
  } catch {
    return null
  }
}

/** What Unsplash says about a photo beyond its credit, or null if it says nothing. */
function detailsOf(item: UnsplashPhoto): PhotoDetails | null {
  const camera = joinText([item.exif?.make, item.exif?.model], ' ')
  return compactDetails<PhotoDetails>({
    description: cleanText(item.description) ?? cleanText(item.alt_description),
    location: cleanText(item.location?.name) ?? joinText([item.location?.city, item.location?.country], ', '),
    photographer: cleanText(item.user.name, MAX_CREDIT_NAME),
    photographer_url: photographerUrl(item.user.username),
    source_url: photoPageUrl(item.links.html),
    camera,
  })
}

/** The listing for a photo and what to keep of it, or null if it isn't one to show: no usable id, address or photographer. */
export function toListing(item: UnsplashPhoto): Entry | null {
  if (!PHOTO_ID.test(item.id)) return null
  const image = imageUrl(item.urls.raw)
  const credit = creditFor(item.user.name)
  if (!image || !credit) return null
  const listing: PhotoListing = {
    providerAssetId: item.id,
    // Unsplash's created_at is when it was uploaded, not when it was taken.
    takenAt: null,
    credit,
    details: detailsOf(item),
  }
  if (item.width && item.height && item.width > 0 && item.height > 0) {
    listing.width = Math.round(item.width)
    listing.height = Math.round(item.height)
  }
  return { listing, known: { image, download: apiAddress(item.links.download_location) } }
}

/** Up to `count` entries, dealt from each list in turn, each photo once. */
function deal(lists: readonly Entry[][], count: number): Entry[] {
  const dealt = new Map<string, Entry>()
  const longest = Math.max(...lists.map(list => list.length))
  for (let i = 0; i < longest; i++) {
    for (const entry of lists.flatMap(list => list[i] ?? [])) {
      if (dealt.size === count) return [...dealt.values()]
      const id = entry.listing.providerAssetId
      if (!dealt.has(id)) dealt.set(id, entry)
    }
  }
  return [...dealt.values()]
}

export function createUnsplashProvider(settings: Settings, options: UnsplashProviderOptions = {}): PhotoProvider {
  const feedId = options.id ?? 'unsplash'
  const fetchFn = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const log = options.log ?? console

  /** What was listed last time and the photos kept from before, by photo id, for fetching one. */
  const known = new Map<string, Entry>()
  /** Photos shown from earlier random listings, oldest first. */
  const shown = new Map<string, Entry>()
  const budget = budgetFor(settings.access_key)
  /** The photos already reported as used since the server started: once each is what Unsplash asks. */
  const reported = new Set<string>()

  const headers = (accept: string): Record<string, string> => ({
    'Authorization': `Client-ID ${settings.access_key}`,
    'Accept-Version': 'v1',
    'Accept': accept,
  })

  function unreachable(error: unknown): PhotoProviderError {
    const name = error instanceof Error ? error.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      return new PhotoProviderError(feedId, `Unsplash could not be reached (no answer within ${+(timeoutMs / 1000).toFixed(2)} s)`)
    }
    const code = errorCode(error)
    return new PhotoProviderError(feedId, code ? `Unsplash could not be reached (${code})` : 'Unsplash could not be reached')
  }

  /**
   * Takes note of how many requests an answer from the API says are left. The
   * header is on every answer, a refused one too; an answer without it (or with
   * something that is not a number) changes nothing. This is also where pings
   * are seen to be allowed again: the limit is per hour, so a later listing
   * shows the budget has come back.
   */
  function noteRemaining(response: Response): void {
    const value = response.headers.get('x-ratelimit-remaining')
    if (value === null || !/^\d{1,9}$/.test(value.trim())) return
    setRemaining(Number(value))
  }

  function setRemaining(left: number): void {
    budget.remaining = left
    if (budget.skipping && left >= RESERVE) {
      budget.skipping = false
      log.info(`[photos] ${feedId}: Unsplash has requests to spare again, so photos shown are reported to it again`)
    }
  }

  /** The error for a status that means the same whatever was asked for. */
  function unexpected(status: number): PhotoProviderError {
    if (status >= 300 && status < 400) return new PhotoProviderError(feedId, `Unsplash sent the request somewhere else (HTTP ${status})`)
    if (status >= 500) return new PhotoProviderError(feedId, `Unsplash could not be reached: it answered with an error (HTTP ${status})`)
    return new PhotoProviderError(feedId, `Unsplash answered with an unexpected status (HTTP ${status})`)
  }

  /** Whether a 403 or a 429 is the hourly limit: a 403 is Unsplash's way of saying both "that key is not allowed" and "too many requests this hour". Done with the body afterwards. */
  async function isLimitReached(response: Response): Promise<boolean> {
    if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') {
      await discard(response)
      return true
    }
    try {
      return /rate limit/i.test((await readBytes(response, MAX_ERROR_BYTES, feedId, 'Unsplash')).toString('utf8'))
    } catch {
      // Not readable: taken as a refusal of the key.
      return false
    }
  }

  /** The error for a failed answer from the API. `notFound` says what a 404 means for this request. */
  async function refused(response: Response, notFound: string): Promise<PhotoProviderError> {
    const { status } = response
    if (status === 403 || status === 429) {
      if (!await isLimitReached(response)) return new PhotoProviderError(feedId, `Unsplash refused the access key (HTTP ${status})`)
      // A 403 that says the limit is reached means none are left, whatever a header might not say.
      setRemaining(0)
      return new PhotoProviderError(feedId, `Unsplash's hourly request limit was reached (HTTP ${status}); photos already known are kept`)
    }
    await discard(response)
    if (status === 401) return new PhotoProviderError(feedId, 'Unsplash refused the access key (HTTP 401)')
    if (status === 404) return new PhotoProviderError(feedId, `${notFound} (HTTP 404)`)
    return unexpected(status)
  }

  async function json<Schema extends z.ZodType>(path: string, params: Record<string, string>, schema: Schema, notFound: string): Promise<z.output<Schema>> {
    const url = new URL(path, API)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)

    let response: Response
    try {
      // Not followed: a redirect would send the key on to wherever it points.
      response = await fetchFn(url.href, { headers: headers('application/json'), redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      throw unreachable(error)
    }
    noteRemaining(response)
    if (!response.ok) throw await refused(response, notFound)

    let parsed: unknown
    try {
      parsed = JSON.parse((await readBytes(response, MAX_JSON_BYTES, feedId, 'Unsplash')).toString('utf8'))
    } catch (error) {
      if (error instanceof PhotoProviderError) throw error
      if (error instanceof SyntaxError) throw new PhotoProviderError(feedId, 'Unsplash did not answer with JSON')
      throw unreachable(error)
    }
    const result = schema.safeParse(parsed)
    if (!result.success) throw new PhotoProviderError(feedId, 'Unsplash answered in a form that was not understood')
    return result.data
  }

  /** The photos of `items` that are ones to show. Anything that isn't shaped like a photo is skipped, not an error: one odd photo shouldn't empty the frame. */
  function usable(items: readonly unknown[]): Entry[] {
    const found: Entry[] = []
    for (const item of items) {
      const parsed = photo.safeParse(item)
      const entry = parsed.success ? toListing(parsed.data) : null
      if (entry) found.push(entry)
    }
    return found
  }

  /**
   * Up to `limit` photos from an endpoint, a page of 30 at a time. It stops
   * when enough are had, at a page that is short (the last one), or after the
   * last page a search says it has.
   */
  async function paged(path: string, params: Record<string, string>, limit: number, notFound: string): Promise<Entry[]> {
    const found: Entry[] = []
    const pages = Math.ceil(limit / PAGE_SIZE)
    for (let page = 1; page <= pages && found.length < limit; page++) {
      const query = { ...params, per_page: String(PAGE_SIZE), page: String(page) }
      let items: readonly unknown[]
      let last = false
      if (path === '/search/photos') {
        const answer = await json(path, query, searchPage, notFound)
        items = answer.results
        last = answer.total_pages != null && page >= answer.total_pages
      } else {
        items = await json(path, query, photoPage, notFound)
      }
      found.push(...usable(items))
      if (last || items.length < PAGE_SIZE) break
    }
    return found
  }

  /** The collections or topics the config picks from, or null for a search. Throws for an id that can't go in an address. */
  function chosenLists(): { kind: 'collections' | 'topics', ids: readonly string[] } | null {
    const { collections = [], topics = [] } = settings
    if (collections.length > 0) {
      if (!collections.every(id => PATH_ID.test(id))) throw new PhotoProviderError(feedId, 'photos.unsplash.collections has an id that is not valid')
      return { kind: 'collections', ids: collections }
    }
    if (topics.length === 0) return null
    if (!topics.every(id => PATH_ID.test(id))) throw new PhotoProviderError(feedId, 'photos.unsplash.topics has a topic that is not valid')
    return { kind: 'topics', ids: topics }
  }

  /** What the `fixed` pick reads: a request path for each collection or topic, or the search. */
  function fixedSources(): { path: string, params: Record<string, string>, notFound: string }[] {
    const common: Record<string, string> = settings.orientation ? { orientation: settings.orientation } : {}
    const lists = chosenLists()
    if (lists) {
      const notFound = `Unsplash has no such ${lists.kind === 'collections' ? 'collection' : 'topic'}`
      // Their photos can't be filtered by content_filter: only the search takes it.
      return lists.ids.map(id => ({ path: `/${lists.kind}/${id}/photos`, params: common, notFound }))
    }
    return [{
      path: '/search/photos',
      params: { query: settings.query ?? 'landscape', content_filter: settings.content_filter, ...common },
      notFound: 'Unsplash found nothing at that address',
    }]
  }

  /**
   * The `fixed` pick: the search's, collections' or topics' photos, a page at a
   * time, each photo once. Collections and topics each give a share of `count`,
   * rounded up, and the result is dealt out one from each in turn so that
   * cutting it to `count` doesn't leave out the last ones altogether.
   */
  async function fixedPool(): Promise<Entry[]> {
    const sources = fixedSources()
    const share = Math.ceil(settings.count / sources.length)
    // One after the other: the limit is per hour, and there is no hurry.
    const lists: Entry[][] = []
    for (const source of sources) lists.push(await paged(source.path, source.params, share, source.notFound))
    return deal(lists, settings.count)
  }

  /**
   * The `random` pick: new photos from `/photos/random`, up to 30 a request, so
   * `count` of 60 is two requests, each answered with a JSON list of photos. It
   * stops early at a request that gave fewer than it was asked for (there are
   * not more to be had), and a photo that came twice counts once. What to pick
   * from is the one of `query`, `collections` and `topics` that is set, which
   * Unsplash takes in one request only if it is the one (the config allows no
   * more); ids are sent as one comma-separated list.
   */
  async function randomPicks(): Promise<Entry[]> {
    const { count, orientation } = settings
    const params: Record<string, string> = {}
    const lists = chosenLists()
    if (lists) params[lists.kind] = lists.ids.join(',')
    else params.query = settings.query ?? 'landscape'
    if (orientation) params.orientation = orientation
    params.content_filter = settings.content_filter

    const found = new Map<string, Entry>()
    // One after the other, as the limit is per hour and there is no hurry.
    for (let asked = 0; asked < count; asked += RANDOM_MAX) {
      const wanted = Math.min(RANDOM_MAX, count - asked)
      const items = await json('/photos/random', { ...params, count: String(wanted) }, photoPage, 'Unsplash has no such collection, topic or search')
      for (const entry of usable(items)) if (!found.has(entry.listing.providerAssetId)) found.set(entry.listing.providerAssetId, entry)
      if (items.length < wanted) break
    }
    return [...found.values()]
  }

  /**
   * A random pick is a new batch at every listing, so on its own the pool would
   * lose the photos in the cache at every listing, and with Unsplash down or
   * its limit reached only the few shown from the latest batch would be left to
   * rotate. The photos shown lately stay in the pool for that, after the new ones.
   */
  async function randomPool(): Promise<Entry[]> {
    const seen = new Set<string>()
    return [...await randomPicks(), ...shown.values()].filter(entry => !seen.has(entry.listing.providerAssetId) && seen.add(entry.listing.providerAssetId))
  }

  /**
   * Tells Unsplash the photo was used, as its API guidelines ask. Once per
   * photo, never waited for, and nothing that goes wrong with it matters. The
   * guidelines ask for it, but a frame that changes photo every minute would
   * spend the whole hourly allowance on pings and leave nothing for listing, so
   * while the requests left are below the reserve (or the limit was just
   * reached) it is skipped. A skipped photo is not marked as reported, so it is
   * still reported if it is shown again once there is budget.
   */
  function report(id: string, download: string | null): void {
    if (!download || reported.has(id)) return
    if (budget.remaining !== null && budget.remaining < RESERVE) {
      if (!budget.skipping) {
        budget.skipping = true
        log.info(`[photos] ${feedId}: Unsplash's request limit is nearly used up, so photos shown are not reported to it until there is room again`)
      }
      return
    }
    reported.add(id)
    try {
      fetchFn(download, { headers: headers('application/json'), redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
        .then((response) => {
          noteRemaining(response)
          return discard(response)
        })
        .catch(() => undefined)
    } catch {
      // Nothing to do.
    }
  }

  /** Keeps a photo that was shown in the pool of a random pick (see `randomPool`), and the oldest out of it. */
  function keepShown(id: string, entry: Entry): void {
    shown.delete(id)
    shown.set(id, entry)
    for (const oldest of shown.keys()) {
      if (shown.size <= KEEP_SHOWN) break
      shown.delete(oldest)
    }
  }

  /** The image at `address`, on Unsplash's image host. */
  async function image(address: string): Promise<Buffer> {
    let response: Response
    try {
      // No key: the image host has no use for it and has no business seeing it.
      response = await fetchFn(address, { headers: { Accept: 'image/*' }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      throw unreachable(error)
    }
    if (!response.ok) {
      await discard(response)
      throw response.status === 404 ? new PhotoProviderError(feedId, `${GONE} (HTTP 404)`) : unexpected(response.status)
    }
    let bytes: Buffer
    try {
      bytes = await readBytes(response, MAX_IMAGE_BYTES, feedId, 'Unsplash')
    } catch (error) {
      throw error instanceof PhotoProviderError ? error : unreachable(error)
    }
    if (!(response.headers.get('content-type') ?? '').toLowerCase().startsWith('image/') || bytes.length === 0) {
      throw new PhotoProviderError(feedId, 'Unsplash did not send an image')
    }
    return bytes
  }

  return {
    id: feedId,
    source: 'unsplash',
    ...(options.name === undefined ? {} : { name: options.name }),
    refreshIntervalMs: settings.refresh_minutes * 60_000,

    async list() {
      const entries = settings.pick === 'random' ? await randomPool() : await fixedPool()
      known.clear()
      for (const entry of entries) known.set(entry.listing.providerAssetId, entry)
      return entries.map(entry => entry.listing)
    },

    async fetch(providerAssetId) {
      if (!PHOTO_ID.test(providerAssetId)) throw new PhotoProviderError(feedId, 'That is not a photo from Unsplash')
      const entry = known.get(providerAssetId)
      if (!entry) throw new PhotoProviderError(feedId, 'That photo has not been listed from Unsplash yet')

      const bytes = await image(entry.known.image).catch((error: unknown) => {
        // Taken down from Unsplash since it was listed: not worth keeping in the pool until the next listing.
        if (error instanceof PhotoProviderError && error.message.startsWith(GONE)) shown.delete(providerAssetId)
        throw error
      })
      report(providerAssetId, entry.known.download)
      if (settings.pick === 'random') keepShown(providerAssetId, entry)
      return bytes
    },
  }
}
