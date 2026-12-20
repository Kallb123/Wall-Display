import { viewShowsPhotos } from '../../shared/layouts'
import { followConfig } from '../config/follow'
import { photosInputs } from '../config/inputs'
import type { AppConfig } from '../config/schema'
import { defaultPhotosConfig } from '../config/schema'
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
import { SHARED_FEED_ID, createSharedProvider } from '../sharing/provider'
import { createSharingService } from '../sharing/service'
import { getSharing, setSharing } from '../sharing/state'
import { getShared } from '../sharing/store'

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
// ffmpeg, if it is installed (see service.ts). Without the block it does nothing and the photo frame has nothing to show,
// unless sharing is on (`share.enabled`, the default): the Shared feed (PR W.1) is a feed of its own that needs no block,
// so the service then runs with only that feed and the defaults of the block. With it the sharing service is started too:
// the photos people shared are tidied at boot and once a day (`share.keep_days`, `share.max_mb`), and a display whose share
// names a photo that is no longer stored forgets it. The videos people share (PR W.3) are transcoded at upload on the photo service's
// queue, and the work folder they are made in is emptied at boot. The rotation's timer moves a share on, but a share that rests on a
// video does not ask the wall for another `photo.next`, so the video plays once.
// It follows the config (issue 207): a saved change to the `photos` block (its interval aside, which the running rotation takes
// up) or turning sharing on or off stops the photo service, sharing and the rotation and starts them again on the new config,
// and every wall and remote is sent its settings again, as the feeds it may choose from may have changed. What is done once per
// boot (closing the history left open, emptying the upload work folder) is done at the first start only.
const DAY_MS = 24 * 60 * 60 * 1000

/** What an Unsplash feed asks for, for the log: never the key. */
const unsplashSummary = (settings: { query?: string | undefined, collections?: string[] | undefined, topics?: string[] | undefined }): string =>
  settings.collections ? `collections ${settings.collections.join(', ')}` : settings.topics ? `topics ${settings.topics.join(', ')}` : `search "${settings.query}"`

export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so stop the old service first.
  getPhotos()?.stop()
  setPhotos(undefined)
  getPhotoRotation()?.stop()
  setPhotoRotation(undefined)
  setSharing(undefined)

  const settings = useSettings()
  const bus = useEventBus()

  // The ids follow the config, as displays are added and removed on the settings page.
  let displayIds = settings.config().displays.map(display => display.id)
  const knownDisplays = new Set(displayIds)
  /** Every wall and remote is sent its settings again: the feeds it may choose from (`photo_sources`) may have changed. */
  const resendSettings = () => bus.emit('settings.updated', { displayIds: [...displayIds], shared: false })

  let booting = true
  const follower = followConfig({
    name: 'photos',
    bus,
    config: () => settings.config(),
    inputs: photosInputs,
    off: 'no photos block in the config, and sharing is turned off',
    start: (_input, config) => {
      const running = startPhotos(config, { boot: booting, displayIds: () => displayIds, resendSettings })
      if (!booting) resendSettings()
      return running
    },
    stop: running => running.stop(),
    turnedOff: () => resendSettings(),
  })
  booting = false

  // The interval is a shared preference: a saved change restarts the running timers with the new one.
  const unsubscribe = bus.on('settings.updated', ({ shared }) => {
    const interval = settings.config().photos?.interval_seconds
    if (shared && interval !== undefined) getPhotoRotation()?.setIntervalSeconds(interval)
  })

  // A photo stops being on display when the screen goes off or the view has no photo pane. The next one is noted when the display asks for it.
  const unsubscribeHistory = bus.on('state.updated', ({ displayId, state }) => {
    if (!getPhotos() || !knownDisplays.has(displayId)) return
    try {
      const layout = state.layout === null ? null : useLayouts().summaries().find(candidate => candidate.id === state.layout)
      if (state.screen === 'off' || !viewShowsPhotos(state.view, layout)) closeOpen(useDb(), displayId, new Date())
    } catch (error) {
      console.warn(`[photos] ${displayId}: could not close the photo history: ${error instanceof Error ? error.name : 'unknown error'}`)
    }
  })

  // A display added or removed: the sharing service, the rotation and the history all follow the config.
  // New limits for shared photos are applied now rather than at the next daily tidy.
  const unsubscribeConfig = bus.on('config.updated', ({ sections }) => {
    if (sections.includes('share')) void getSharing()?.prune().catch(error => console.warn(`[share] could not delete old shared photos: ${error instanceof Error ? error.message : String(error)}`))
    if (!sections.includes('displays')) return
    displayIds = settings.config().displays.map(display => display.id)
    knownDisplays.clear()
    for (const id of displayIds) knownDisplays.add(id)
    getPhotoRotation()?.setDisplayIds(displayIds)
  })

  nitroApp.hooks.hook('close', async () => {
    unsubscribe()
    unsubscribeConfig()
    unsubscribeHistory()
    await follower.stop()
  })
})

interface StartOptions {
  /** The first start since the server started: the history left open and the upload work folder are tidied only then. */
  boot: boolean
  displayIds: () => string[]
  resendSettings: () => void
}

/** Starts the photo service, sharing and the rotation on `config`. Returns how to stop them all. */
function startPhotos(config: AppConfig, { boot, displayIds, resendSettings }: StartOptions): { stop: () => void } {
  const settings = useSettings()
  const { photos: photosBlock, share } = config
  // With no block the service runs on the block's defaults, and has only the Shared feed.
  const photos = photosBlock ?? defaultPhotosConfig()
  if (!photosBlock) console.info('[photos] no photos block in the config: only photos shared to the wall are shown')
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
  const shared = share.enabled ? createSharedProvider({ db: useDb(), dir: useSharedDir() }) : undefined
  if (shared) providers.push(shared)
  // Not built yet: PR 4.4 was skipped.
  if (photos.google) console.warn('[photos] google is set up in the config, but is not supported yet and is ignored')
  if (providers.length === 0) console.warn('[photos] no photo source is available, so the photo frame has nothing to show')

  /** Runs a pool's source as a provider, keeping the instance already running under that id. */
  const poolProviders = new Map<string, PhotoProvider>()
  const buildPoolProviders = (pools: Parameters<typeof poolFeedsOf>[0]): { providers: PhotoProvider[], groups: ReturnType<typeof poolFeedsOf>['groups'] } => {
    const { feeds, groups } = poolFeedsOf(pools, photos, share)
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

  // The Shared feed going from empty to non-empty (or back) changes what the walls and remotes may choose from (`photo_sources`), so their settings are sent again.
  const sharing = share.enabled
    ? createSharingService({
        db: useDb(),
        dir: useSharedDir(),
        config: () => settings.config().share,
        // The control plugin (03) has started by now.
        control: useDisplayControl(),
        displayIds,
        // Shared videos are transcoded when they are uploaded, on the photo service's one queue.
        transcoder: () => transcoder,
        runTranscode: job => service.runTranscode(job),
        prepareClip: id => service.prepareClip(id),
        videoMaxHeight: () => photos.video.max_height,
        refreshFeed: async () => {
          const before = service.configured().includes('shared')
          await service.refreshFeed(SHARED_FEED_ID)
          if (service.configured().includes('shared') !== before) resendSettings()
        },
      })
    : undefined
  setSharing(sharing)
  // Whatever an upload left in the work folder when the server last stopped is dropped now, before anything is uploaded.
  try {
    if (boot) sharing?.emptyWork()
  } catch (error) {
    console.warn(`[share] could not empty the work folder: ${error instanceof Error ? error.message : String(error)}`)
  }
  // Before start(), so the first listing covers the pools' providers as well.
  const initial = buildPoolProviders(getPhotoPools()?.get() ?? [])
  void service.setPools(initial)
  if (initial.groups.length > 0) console.info(`[photos] ${initial.groups.length} photo ${initial.groups.length === 1 ? 'pool' : 'pools'}, ${initial.providers.length} ${initial.providers.length === 1 ? 'source' : 'sources'} of their own`)
  // Whatever was on show when the server last stopped came off then; when it did is not known, so at most one interval after it went up.
  try {
    if (boot) closeAllOpenAtBoot(useDb(), new Date(), photos.interval_seconds)
  } catch (error) {
    console.warn(`[photos] could not close the photo history: ${error instanceof Error ? error.name : 'unknown error'}`)
  }
  service.start()

  // Shared photos that went missing are forgotten by the walls that were showing them, and the keep rules run now and then daily.
  let pruneTimer: ReturnType<typeof setInterval> | undefined
  if (sharing) {
    const prune = () => sharing.prune().catch(error => console.warn(`[share] could not delete old shared photos: ${error instanceof Error ? error.message : String(error)}`))
    try {
      sharing.forgetMissing()
    } catch (error) {
      console.warn(`[share] could not check the shared photos on the walls: ${error instanceof Error ? error.message : String(error)}`)
    }
    void prune()
    pruneTimer = setInterval(() => void prune(), DAY_MS)
    pruneTimer.unref()
  }

  // The control plugin (03) has started by now. The timers read each display's view from it.
  const control = getDisplayControl()
  const rotation = control
    ? startPhotoRotation({
        bus: useEventBus(),
        displayIds: displayIds(),
        getState: displayId => control.getState(displayId),
        // The layouts plugin (02) starts before this one.
        layouts: () => useLayouts().summaries(),
        intervalSeconds: settings.config().photos?.interval_seconds ?? photos.interval_seconds,
        // While a display has a share the tick moves it on to its next item before the wall asks for one. A share resting on its last
        // item, a video, is left alone: that video plays once, and the wall asking again would start it over.
        beforeTick: (displayId) => {
          const before = control.getState(displayId).shared
          control.advanceShared(displayId)
          const after = control.getState(displayId).shared
          if (!before || !after || after.index !== before.index) return true
          const id = after.photos[after.index]
          return id === undefined || getShared(useDb(), id)?.kind !== 'video'
        },
      })
    : undefined
  setPhotoRotation(rotation)
  const unsubscribePools = useEventBus().on('photo_pools.updated', ({ pools }) => {
    const next = buildPoolProviders(pools)
    console.info(`[photos] pools changed: ${next.groups.length} ${next.groups.length === 1 ? 'pool' : 'pools'}, ${next.providers.length} ${next.providers.length === 1 ? 'source' : 'sources'} of their own`)
    void service.setPools(next)
  })

  return {
    stop() {
      unsubscribePools()
      clearInterval(pruneTimer)
      if (getSharing() === sharing) setSharing(undefined)
      service.stop()
      if (getPhotos() === service) setPhotos(undefined)
      rotation?.stop()
      if (getPhotoRotation() === rotation) setPhotoRotation(undefined)
    },
  }
}
