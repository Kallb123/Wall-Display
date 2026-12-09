import type { PhotoSource } from '../../shared/display'
import type { PhotoDetails } from '../../shared/photoHistory'
import type { MediaKind } from '../../shared/photos'

// What a source of photos has to offer (architecture §5.1). The service lists a
// provider's pool now and then and asks it for the bytes of one photo when it
// is due to be shown; everything else (rendering, the cache, the playlist) is
// the same for every provider.

/** One photo in a provider's pool. */
export interface PhotoListing {
  /** The provider's own id for it. The local provider uses the path inside its folder. */
  providerAssetId: string
  /** The size as the photo should be shown, if the provider knows it without downloading. It is read from the image when rendered. */
  width?: number
  height?: number
  takenAt?: Date | null
  /** Who to credit when the photo is shown ("Photo by Jane Doe on Unsplash"). Undefined leaves what is stored; null clears it. */
  credit?: string | null
  /** What the source says about the photo (place, caption, camera, links). Undefined leaves what is stored; null clears it. */
  details?: PhotoDetails | null
  /** What it is: a still photo (the default), an animation or a video (PR 4.6). */
  kind?: MediaKind
  /** A video's length in milliseconds, when the provider knows it. Null or left out for a photo or an animation. */
  durationMs?: number | null
  /**
   * Something that changes when the source file does (the local provider uses
   * its size and modification time). An item marked unplayable is tried again
   * once it changes. Left out: never compared.
   */
  version?: string
}

export interface PhotoProvider {
  /**
   * The feed this provider is: the source's own name (`immich`) for a top-level
   * source, or the id of a `photos.feeds` entry. Asset ids and playlists go by it.
   */
  readonly id: string
  /** The kind of source it is, for the order of fallback and for what a photo says about itself. */
  readonly source: PhotoSource
  /** The feed's name for the settings page. The service falls back to the source's own name. */
  readonly name?: string
  /**
   * How long the service leaves between two listings of this provider, when it
   * wants them further apart than the service's own tick (Unsplash's rate limit
   * is small). Unset: listed at every tick.
   */
  readonly refreshIntervalMs?: number
  /** The current pool. Throws a `PhotoProviderError` if it can't be reached. */
  list: () => Promise<PhotoListing[]>
  /** The image bytes to render. Throws a `PhotoProviderError` if they can't be had. */
  fetch: (providerAssetId: string) => Promise<Buffer>
  /**
   * Writes the original to `dest` (a path in the cache folder), for a video or
   * an animation that ffmpeg is to read from a file. Optional: without it the
   * service writes what `fetch` gives. Throws a `PhotoProviderError` like `fetch`.
   */
  fetchFile?: (providerAssetId: string, dest: string) => Promise<void>
  /**
   * Writes a video that is already a clip the display can play (a silent H.264
   * MP4 the size the service would make) to `dest`, so it is stored as it is
   * and not transcoded again: the Shared feed's videos, made when they were
   * uploaded (PR W.3). Optional, and only asked for a video. Throws a
   * `PhotoProviderError` like `fetch`.
   */
  fetchClip?: (providerAssetId: string, dest: string) => Promise<void>
}

/**
 * A provider that can't be reached or can't give a photo. The message is short
 * and safe to log and show on the settings page: never a URL with credentials
 * (an API key may be in one), never a token.
 */
export class PhotoProviderError extends Error {
  constructor(readonly provider: string, message: string) {
    super(message)
    this.name = 'PhotoProviderError'
  }
}

/** The message to log for any error: ours as written, anything else by name only. */
export function safePhotoError(error: unknown): string {
  if (error instanceof PhotoProviderError) return error.message
  return `unexpected error (${error instanceof Error ? error.name : 'unknown'})`
}
