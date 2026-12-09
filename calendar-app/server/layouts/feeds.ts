import type { PhotosConfig } from '../config/schema'
import { photoFeedIdsOf } from '../photos/feeds'

// Which photo feeds a layout may name (PR 5.17 with photo feeds, architecture
// §5). A layout lives in SQLite and the feeds in config.yaml, so, as with the
// schedules that name a layout (checks.ts), this is where the two meet: a save
// that names a feed nothing is set up for is refused with the ones that are.

/**
 * The ids a layout's `photo_feed` may hold now: each top-level source that is
 * set up (`immich`, `local`, `unsplash`; `google` is accepted in the config but
 * has no provider yet) followed by the `id` of each of `photos.feeds`, in config
 * order, then the ids of the photo pools made on the Photos tab (`poolIds`),
 * which count only when there is a `photos` block, because nothing would show
 * them without one. The Shared feed (`shared`) is in the list when `share` says sharing is on, even with no `photos` block. Empty when there is no `photos` block and no `share`. The same list the config's
 * check of a schedule rule's `photo_feed` uses, so the two can never disagree.
 */
export function configuredFeedIds(photos: PhotosConfig | undefined, poolIds: readonly string[] = [], share?: { enabled: boolean }): string[] {
  const feeds = photoFeedIdsOf(photos, share)
  return photos ? [...feeds, ...poolIds] : feeds
}

/**
 * The message that refuses a layout's `photo_feed`, or null if it is fine: not
 * set (null or left out), or a feed or pool that is set up. It lists the valid ids so
 * the person fixing a body by hand, or an editor with a stale list, can see them.
 */
export function photoFeedRefusal(feed: string | null | undefined, photos: PhotosConfig | undefined, poolIds: readonly string[] = [], share?: { enabled: boolean }): string | null {
  if (feed === null || feed === undefined) return null
  const ids = configuredFeedIds(photos, poolIds, share)
  if (ids.includes(feed)) return null
  return `photo_feed "${feed}" is not a photo feed that is set up (${ids.length > 0 ? `use ${ids.join(', ')}` : 'there is no photos block in the config'}), or leave it out for the display's own choice`
}
