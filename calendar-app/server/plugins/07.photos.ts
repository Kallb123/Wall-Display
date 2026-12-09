import { viewShowsPhotos } from '../../shared/layouts'
import { getDisplayControl } from '../control/state'
import { closeAllOpenAtBoot, closeOpen } from '../photos/history'
import { createImmichProvider } from '../photos/immich'
import { photoFeedsOf } from '../photos/feeds'
import { createLocalProvider } from '../photos/local'
import { poolFeedsOf } from '../photos/pools'
import { startPhotoRotation } from '../photos/rotation'
import { createPhotoService } from '../photos/service'
import { defaultTranscoder, ffmpegAvailable } from '../photos/transcode'
import type { Transcoder } from '../photos/transcode'
import { getPhotoRotation, getPhotos, setPhotoRotation, setPhotos } from '../photos/state'
import { getPhotoPools } from '../photoPools/state'
import { createUnsplashProvider } from '../photos/unsplash'
import type { PhotoProvider } from '../photos/types'

// Runs after the special days plugin (the 07 prefix). With a `photos` block in
// the config it lists each provider's photos in the background, so a slow or
// missing source never delays the boot, and keeps the cache of rendered photos
// that `GET /api/photos/next` hands out, and runs the rotation: while a display
// is on the photo view, a timer tells it to move on every `interval_seconds`.
// The interval follows the settings page: a saved change restarts the running
// timers with the new one. The pools a person made on the settings page add
// providers of their own (a pool's Unsplash searches and Immich albums), which
// are built from the pools in the database and rebuilt when they change; the
// ones whose id is unchanged keep their instance, and with it what they know
// (Unsplash's pool, its request budget). The photo history (architecture §5.1) is
// closed off here: photos that were on show when the server last stopped are
// ended at boot, and a display's current photo is ended when its screen goes off
// or its view stops showing photos. Videos and animations are made playable by
// ffmpeg, if it is installed (see service.ts). Without the block it does nothing and the photo frame has nothing to show.
/** What an Unsplash feed asks for, for the log: never the key. */
const unsplashSummary = (settings: { query?: string | undefined, collections?: string[] | undefined, topics?: string[] | undefined }): string =>
  settings.collections ? `collections ${settings.collections.join(', ')}` : settings.topics ? `topics ${settings.topics.join(', ')}` : `search "${settings.query}"`

export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so stop the old service first.
  getPhotos()?.stop()
  setPhotos(undefined)
  getPhotoRotation()?.stop()
  setPhotoRotation(undefined)

  const settings = useSettings()
  const { photos } = settings.config()
  if (!photos) {
    console.info('[photos] off: no photos block in the config')
    return
  }

  // One provider for each feed: the sources set up at the top level, and then
  // each of `photos.feeds`, which share their source's key or address.
  const providers: PhotoProvider[] = []
  for (const feed of photoFeedsOf(photos)) {
    if (feed.source === 'immich') {
      providers.push(createImmichProvider(feed.settings, { id: feed.id, name: feed.name }))
      console.info(`[photos] ${feed.id}: immich, mode ${feed.settings.mode}`)
    } else if (feed.source === 'unsplash') {
      providers.push(createUnsplashProvider(feed.settings, { id: feed.id, name: feed.name }))
      console.info(`[photos] ${feed.id}: unsplash, ${unsplashSummary(feed.settings)}, ${feed.settings.count} photos, ${feed.settings.pick} pick, listed every ${feed.settings.refresh_minutes} min`)
    } else {
      providers.push(createLocalProvider({ id: feed.id, name: feed.name, path: feed.settings.path, videos: feed.settings.videos, animations: feed.settings.animations }))
    }
  }
  // Not built yet: PR 4.4 was skipped.
  if (photos.google) console.warn('[photos] google is set up in the config, but is not supported yet and is ignored')
  if (providers.length === 0) console.warn('[photos] no photo source is available, so the photo frame has nothing to show')

  /** Runs a pool's source as a provider, keeping the instance already running under that id. */
  const poolProviders = new Map<string, PhotoProvider>()
  const buildPoolProviders = (pools: Parameters<typeof poolFeedsOf>[0]): { providers: PhotoProvider[], groups: ReturnType<typeof poolFeedsOf>['groups'] } => {
    const { feeds, groups } = poolFeedsOf(pools, photos)
    const next = new Map<string, PhotoProvider>()
    for (const feed of feeds.values()) {
      next.set(feed.id, poolProviders.get(feed.id) ?? (feed.source === 'immich'
        ? createImmichProvider(feed.settings, { id: feed.id, name: feed.name })
        : createUnsplashProvider(feed.settings, { id: feed.id, name: feed.name })))
    }
    poolProviders.clear()
    for (const [id, provider] of next) poolProviders.set(id, provider)
    return { providers: [...next.values()], groups }
  }

  // Whether ffmpeg is there is found out in the background, so the boot doesn't wait for it: until then videos are out of the pool
  // and animations are stills. A warning says so once if something set up wants it.
  let transcoder: Transcoder | undefined
  const wantsMedia = photoFeedsOf(photos).some((feed) => {
    if (feed.source === 'local') return feed.settings.videos || feed.settings.animations
    if (feed.source === 'immich') return feed.settings.videos || feed.settings.animations || feed.settings.live_photos === 'motion'
    return false
  })
  void ffmpegAvailable().then((available) => {
    if (available) transcoder = defaultTranscoder
    else if (wantsMedia) console.warn('[photos] ffmpeg is not installed, so videos are left out and animated pictures are shown as their first frame')
  })

  const service = createPhotoService({
    db: useDb(),
    dir: usePhotoDir(),
    providers,
    maxBytes: photos.cache_max_mb * 1024 * 1024,
    // `landscape_only` is the older name of the same switch.
    matchOrientation: photos.match_orientation || photos.landscape_only,
    video: photos.video,
    intervalSeconds: () => settings.config().photos?.interval_seconds ?? photos.interval_seconds,
    transcoder: () => transcoder,
    // Loaded when the first photo is rendered, so sharp isn't read at boot.
    render: async (input, rendition) => (await import('../photos/render')).renderPhoto(input, rendition),
  })
  setPhotos(service)
  // Before start(), so the first listing covers the pools' providers as well.
  const initial = buildPoolProviders(getPhotoPools()?.get() ?? [])
  void service.setPools(initial)
  if (initial.groups.length > 0) console.info(`[photos] ${initial.groups.length} photo ${initial.groups.length === 1 ? 'pool' : 'pools'}, ${initial.providers.length} ${initial.providers.length === 1 ? 'source' : 'sources'} of their own`)
  // Whatever was on show when the server last stopped came off then; when it did is not known, so at most one interval after it went up.
  try {
    closeAllOpenAtBoot(useDb(), new Date(), photos.interval_seconds)
  } catch (error) {
    console.warn(`[photos] could not close the photo history: ${error instanceof Error ? error.name : 'unknown error'}`)
  }
  service.start()

  // The control plugin (03) has started by now. The timers read each display's view from it.
  const control = getDisplayControl()
  const rotation = control
    ? startPhotoRotation({
        bus: useEventBus(),
        displayIds: settings.config().displays.map(display => display.id),
        getState: displayId => control.getState(displayId),
        // The layouts plugin (02) starts before this one.
        layouts: () => useLayouts().summaries(),
        intervalSeconds: photos.interval_seconds,
        // While a display has a share the tick moves it on to its next photo before the wall asks for one.
        beforeTick: displayId => control.advanceShared(displayId),
      })
    : undefined
  setPhotoRotation(rotation)
  // `photos` is not editable as a block, so it is still there; only the interval can change.
  const unsubscribe = useEventBus().on('settings.updated', ({ shared }) => {
    const interval = settings.config().photos?.interval_seconds
    if (shared && interval !== undefined) rotation?.setIntervalSeconds(interval)
  })

  // A photo stops being on display when the screen goes off or the view has no photo pane. The next one is noted when the display asks for it.
  const knownDisplays = new Set(settings.config().displays.map(display => display.id))
  const unsubscribeHistory = useEventBus().on('state.updated', ({ displayId, state }) => {
    if (!knownDisplays.has(displayId)) return
    try {
      const layout = state.layout === null ? null : useLayouts().summaries().find(candidate => candidate.id === state.layout)
      if (state.screen === 'off' || !viewShowsPhotos(state.view, layout)) closeOpen(useDb(), displayId, new Date())
    } catch (error) {
      console.warn(`[photos] ${displayId}: could not close the photo history: ${error instanceof Error ? error.name : 'unknown error'}`)
    }
  })

  const unsubscribePools = useEventBus().on('photo_pools.updated', ({ pools }) => {
    const next = buildPoolProviders(pools)
    console.info(`[photos] pools changed: ${next.groups.length} ${next.groups.length === 1 ? 'pool' : 'pools'}, ${next.providers.length} ${next.providers.length === 1 ? 'source' : 'sources'} of their own`)
    void service.setPools(next)
  })

  nitroApp.hooks.hook('close', () => {
    unsubscribe()
    unsubscribePools()
    unsubscribeHistory()
    service.stop()
    if (getPhotos() === service) setPhotos(undefined)
    rotation?.stop()
    if (getPhotoRotation() === rotation) setPhotoRotation(undefined)
  })
})
