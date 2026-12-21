import { describe, expect, it } from 'vitest'
import { photosInputs } from '../../../server/config/inputs'
import {
  applyImmich,
  applyLocal,
  applyPhotoFeedCreate,
  applyPhotoFeedRemove,
  applyPhotoFeedUpdate,
  applyPhotoFrame,
  applyShare,
  applyUnsplash,
  lostPhotoUses,
  NO_PHOTO_USES,
  photoSourceSettings,
  removePhotoSource,
} from '../../../server/settings/photos'
import type { PhotoUses } from '../../../server/settings/photos'
import { SettingsRefusedError, UnknownItemError } from '../../../server/settings/refusal'
import type { SettingsChange } from '../../../server/settings/refusal'
import { saveChange } from '../../../server/settings/save'
import { storeWith } from '../config/storeHelpers'
import { rawConfig } from './helpers'

// The photo sources and sharing: the bodies, and the writes against the
// config's own checks, through a real config store.

const IMMICH = { url: 'http://immich.local:2283/some/PATH?token=Q', api_key: 'IMMICH-KEY', album_ids: ['a1'] }
const UNSPLASH = { access_key: 'UNSPLASH-KEY', topics: ['nature'] }
const SHARE = { enabled: true, hold_minutes: 5, keep_days: 90, max_mb: 2000, max_video_seconds: 120 }

function setup(extra: Record<string, unknown> = {}, env: Record<string, string | undefined> = {}) {
  const context = storeWith(rawConfig(extra), {}, env)
  const save = (build: (raw: ReturnType<typeof context.store.raw>) => SettingsChange) => saveChange(context.store, build)
  const settings = () => photoSourceSettings(context.store.config(), context.store.raw(), env)
  return { ...context, save, settings }
}

function refusal(run: () => unknown) {
  try {
    run()
  } catch (error) {
    if (error instanceof SettingsRefusedError) return error.refusal
    throw error
  }
  throw new Error('was not refused')
}

describe('photoSourceSettings', () => {
  it('has no photos block and sharing on by default', () => {
    expect(setup().settings()).toEqual({ photos: null, share: SHARE })
  })

  it('shows the Immich host and whether each key is set, never the address or a key', () => {
    const settings = setup({ photos: { immich: IMMICH, unsplash: UNSPLASH, local: { path: '/srv/photos' } } }).settings()
    expect(settings.photos?.immich).toEqual({
      where: 'immich.local:2283',
      api_key: 'saved',
      mode: null,
      album_ids: ['a1'],
      random: { count: 200, person_ids: [], taken_after: null, taken_before: null },
      videos: false,
      live_photos: 'still',
      animations: true,
    })
    expect(settings.photos?.unsplash).toMatchObject({ access_key: 'saved', query: null, topics: ['nature'], collections: null, pick: 'random', count: 60 })
    expect(settings.photos?.local).toEqual({ path: '/srv/photos', videos: false, animations: true })
    const text = JSON.stringify(settings)
    for (const secret of ['IMMICH-KEY', 'UNSPLASH-KEY', 'PATH', 'token', 'http://']) expect(text).not.toContain(secret)
  })

  it('says a key comes from the environment', () => {
    const { save, settings } = setup({ photos: {} }, { WALLCAL_SECRET_IMMICH_API_KEY: 'from-env' })
    save(raw => applyImmich(raw, { url: 'http://immich.local', api_key: 'typed' }))
    expect(settings().photos?.immich?.api_key).toBe('environment')
  })

  it('shows a block that names no search as none chosen', () => {
    expect(setup({ photos: { unsplash: { access_key: 'k' } } }).settings().photos?.unsplash?.query).toBeNull()
    expect(setup({ photos: { unsplash: { access_key: 'k', query: 'sea' } } }).settings().photos?.unsplash?.query).toBe('sea')
  })

  it('lists the feeds as written, with their source', () => {
    const settings = setup({ photos: { immich: IMMICH, feeds: [{ id: 'family', name: 'Family', immich: { album_ids: ['b2'] } }, { id: 'art', local: { path: '/srv/art' } }] } }).settings()
    expect(settings.photos?.feeds).toEqual([
      { id: 'family', name: 'Family', source: 'immich', immich: { album_ids: ['b2'] } },
      { id: 'art', source: 'local', local: { path: '/srv/art' } },
    ])
  })
})

describe('applyPhotoFrame', () => {
  it('makes the photos block, and sets the frame', () => {
    const { save, settings, store } = setup()
    save(raw => applyPhotoFrame(raw, { match_orientation: true, cache_max_mb: 500, video: { max_seconds: 30, long: 'skip' } }))
    expect(store.raw().photos).toEqual({ match_orientation: true, cache_max_mb: 500, video: { max_seconds: 30, long: 'skip' } })
    expect(settings().photos).toMatchObject({ match_orientation: true, cache_max_mb: 500, video: { max_seconds: 30, long: 'skip', loop_short: false, max_height: 1080 } })
  })

  it('sets how long each photo stays, and refuses under five seconds', () => {
    const { save, settings } = setup({ photos: { interval_seconds: 30 } })
    expect(settings().photos?.interval_seconds).toBe(30)
    save(raw => applyPhotoFrame(raw, { interval_seconds: 90, match_orientation: false, cache_max_mb: 2048 }))
    expect(settings().photos?.interval_seconds).toBe(90)
    expect(refusal(() => save(raw => applyPhotoFrame(raw, { interval_seconds: 2, match_orientation: false, cache_max_mb: 2048 })))).toEqual({
      fields: { interval_seconds: expect.any(String) },
      problems: [],
    })
  })

  it('drops the older landscape_only for match_orientation, and keeps the rest of the block', () => {
    const { save, store } = setup({ photos: { landscape_only: true, interval_seconds: 30, local: { path: '/srv' } } })
    save(raw => applyPhotoFrame(raw, { match_orientation: false, cache_max_mb: 2048 }))
    expect(store.raw().photos).toEqual({ interval_seconds: 30, local: { path: '/srv' }, match_orientation: false, cache_max_mb: 2048 })
  })

  it('sorts the config\'s problems into the body\'s fields', () => {
    const { save } = setup()
    expect(refusal(() => save(raw => applyPhotoFrame(raw, { match_orientation: false, cache_max_mb: 0, video: { max_height: 721 } })))).toEqual({
      fields: { 'cache_max_mb': expect.any(String), 'video.max_height': 'must be an even number' },
      problems: [],
    })
  })
})

describe('applyImmich', () => {
  it('needs an address and a key the first time', () => {
    const { save } = setup()
    expect(refusal(() => save(raw => applyImmich(raw, {})))).toEqual({ fields: { url: 'is needed, as none is saved yet', api_key: 'is needed, as none is saved yet' }, problems: [] })
  })

  it('saves the key as a secret, and keeps the address and key when they are left out', () => {
    const { save, store } = setup()
    save(raw => applyImmich(raw, { url: 'http://immich.local:2283', api_key: 'K1', album_ids: ['a1'] }))
    expect(store.raw().photos).toEqual({ immich: { url: 'http://immich.local:2283', api_key: { $secret: 'immich_api_key' }, album_ids: ['a1'] } })
    expect(store.config().photos?.immich?.api_key).toBe('K1')
    save(raw => applyImmich(raw, { mode: 'random', random: { count: 50, person_ids: [] }, videos: true }))
    expect(store.raw().photos).toEqual({ immich: { url: 'http://immich.local:2283', api_key: { $secret: 'immich_api_key' }, mode: 'random', random: { count: 50, person_ids: [] }, videos: true } })
    expect(store.config().photos?.immich?.api_key).toBe('K1')
  })

  it('refuses an address with credentials, by field', () => {
    const { save } = setup()
    expect(refusal(() => save(raw => applyImmich(raw, { url: 'http://a:b@immich.local', api_key: 'K' }))).fields.url).toMatch(/username or password/)
  })

  it('refuses albums mode with no albums', () => {
    const { save } = setup()
    expect(refusal(() => save(raw => applyImmich(raw, { url: 'http://immich.local', api_key: 'K', mode: 'albums' }))).fields.album_ids).toMatch(/at least one album/)
  })
})

describe('applyUnsplash', () => {
  it('saves the key as a secret, and refuses two kinds of search at once', () => {
    const { save, store } = setup()
    expect(refusal(() => save(raw => applyUnsplash(raw, { query: 'sea' }))).fields.access_key).toBe('is needed, as none is saved yet')
    save(raw => applyUnsplash(raw, { access_key: 'U1', collections: ['317099'], count: 30 }))
    expect(store.raw().photos).toEqual({ unsplash: { access_key: { $secret: 'unsplash_access_key' }, collections: ['317099'], count: 30 } })
    expect(Object.keys(refusal(() => save(raw => applyUnsplash(raw, { query: 'sea', topics: ['nature'] }))).fields)).toEqual(['topics'])
  })
})

describe('applyLocal', () => {
  it('sets the folder', () => {
    const { save, settings } = setup()
    save(raw => applyLocal(raw, { path: '/srv/photos', videos: true }))
    expect(settings().photos?.local).toEqual({ path: '/srv/photos', videos: true, animations: true })
  })
})

describe('removePhotoSource', () => {
  it('takes a block away', () => {
    const { save, store } = setup({ photos: { local: { path: '/srv' }, unsplash: UNSPLASH } })
    save(raw => removePhotoSource(raw, 'local', NO_PHOTO_USES))
    save(raw => removePhotoSource(raw, 'unsplash', NO_PHOTO_USES))
    expect(store.raw().photos).toEqual({})
  })

  it('is refused while a feed takes its key from it', () => {
    const { save } = setup({ photos: { immich: IMMICH, feeds: [{ id: 'family', immich: { album_ids: ['b2'] } }] } })
    expect(refusal(() => save(raw => removePhotoSource(raw, 'immich', NO_PHOTO_USES))).problems).toEqual(['Immich is still the source of the feed family'])
  })

  it('is refused while a layout shows its feed, or a pool searches it', () => {
    const { save } = setup({ photos: { local: { path: '/srv' }, unsplash: UNSPLASH } })
    const uses: PhotoUses = { layouts: [{ name: 'Frame', feed: 'local' }], schedules: [], pools: [{ name: 'Mix', feeds: [], sources: ['unsplash'] }] }
    expect(refusal(() => save(raw => removePhotoSource(raw, 'local', uses))).problems).toEqual(['The feed local is still shown by the layout Frame'])
    expect(refusal(() => save(raw => removePhotoSource(raw, 'unsplash', uses))).problems).toEqual(['Unsplash is still a source of the pool Mix'])
  })
})

describe('feeds', () => {
  it('adds, edits and removes a feed', () => {
    const { save, settings, store } = setup({ photos: { unsplash: UNSPLASH } })
    save(raw => applyPhotoFeedCreate(raw, { id: 'sea', name: ' Sea ', unsplash: { query: 'sea', count: 30 } }))
    expect(settings().photos?.feeds).toEqual([{ id: 'sea', name: 'Sea', source: 'unsplash', unsplash: { query: 'sea', count: 30 } }])
    save(raw => applyPhotoFeedUpdate(raw, 'sea', { local: { path: '/srv/sea' } }))
    expect(settings().photos?.feeds).toEqual([{ id: 'sea', source: 'local', local: { path: '/srv/sea' } }])
    save(raw => applyPhotoFeedRemove(raw, 'sea', NO_PHOTO_USES))
    expect(store.raw().photos).toEqual({ unsplash: { access_key: { $secret: 'unsplash_access_key' }, topics: ['nature'] } })
  })

  it('refuses a taken id, a source name, no source or two, and a source with no block', () => {
    const { save } = setup({ photos: { local: { path: '/srv' }, feeds: [{ id: 'art', local: { path: '/srv/art' } }] } })
    expect(refusal(() => save(raw => applyPhotoFeedCreate(raw, { id: 'art', local: { path: '/x' } }))).fields).toEqual({ id: 'is already the id of a feed' })
    expect(refusal(() => save(raw => applyPhotoFeedCreate(raw, { id: 'local', local: { path: '/x' } }))).fields.id).toMatch(/name of a photo source/)
    expect(refusal(() => save(raw => applyPhotoFeedCreate(raw, { id: 'none' }))).fields.id).toMatch(/exactly one/)
    expect(refusal(() => save(raw => applyPhotoFeedCreate(raw, { id: 'two', local: { path: '/x' }, unsplash: {} }))).fields).toHaveProperty('unsplash')
    expect(refusal(() => save(raw => applyPhotoFeedCreate(raw, { id: 'imm', immich: {} }))).fields.immich).toMatch(/photos.immich block/)
  })

  it('answers an unknown feed as unknown', () => {
    const { save } = setup({ photos: {} })
    expect(() => save(raw => applyPhotoFeedUpdate(raw, 'nope', { local: { path: '/x' } }))).toThrow(UnknownItemError)
    expect(() => save(raw => applyPhotoFeedRemove(raw, 'nope', NO_PHOTO_USES))).toThrow(UnknownItemError)
  })

  it('refuses to remove a feed a schedule or pool shows, or a display starts on', () => {
    const { save } = setup({ photos: { feeds: [{ id: 'art', local: { path: '/srv/art' } }] } })
    const uses: PhotoUses = { layouts: [], schedules: [{ name: 'Evenings', feeds: ['art'] }], pools: [{ name: 'Mix', feeds: ['art'], sources: [] }] }
    expect(refusal(() => save(raw => applyPhotoFeedRemove(raw, 'art', uses))).problems).toEqual([
      'The feed art is still shown by the schedule Evenings',
      'The feed art is still a source of the pool Mix',
    ])
  })
})

describe('applyShare', () => {
  it('sets sharing, and checks its ranges', () => {
    const { save, settings } = setup()
    save(raw => applyShare(raw, { ...SHARE, hold_minutes: 10, keep_days: 0 }, NO_PHOTO_USES))
    expect(settings().share).toEqual({ ...SHARE, hold_minutes: 10, keep_days: 0 })
    expect(Object.keys(refusal(() => save(raw => applyShare(raw, { ...SHARE, max_video_seconds: 601 }, NO_PHOTO_USES))).fields)).toEqual(['max_video_seconds'])
  })

  it('is not turned off while a layout shows the Shared feed', () => {
    const { save } = setup()
    const uses: PhotoUses = { layouts: [{ name: 'Frame', feed: 'shared' }], schedules: [], pools: [] }
    expect(refusal(() => save(raw => applyShare(raw, { ...SHARE, enabled: false }, uses))).problems).toEqual(['The feed shared is still shown by the layout Frame'])
    save(raw => applyShare(raw, { ...SHARE, hold_minutes: 6 }, uses))
  })
})

describe('lostPhotoUses', () => {
  it('is empty when nothing is taken away', () => {
    const raw = rawConfig({ photos: { local: { path: '/srv' } } })
    expect(lostPhotoUses(raw, raw, { layouts: [{ name: 'Frame', feed: 'local' }], schedules: [], pools: [] })).toEqual([])
  })
})

describe('photosInputs', () => {
  it('leaves out the interval, which the rotation follows live', () => {
    const { store, save } = setup({ photos: { interval_seconds: 30 } })
    const before = JSON.stringify(photosInputs(store.config()))
    save(raw => ({ raw: { ...raw, photos: { interval_seconds: 90 } }, secrets: {} }))
    expect(JSON.stringify(photosInputs(store.config()))).toBe(before)
    save(raw => applyPhotoFrame(raw, { match_orientation: true, cache_max_mb: 2048 }))
    expect(JSON.stringify(photosInputs(store.config()))).not.toBe(before)
  })

  it('is off with no block and sharing off', () => {
    const { store, save } = setup()
    expect(photosInputs(store.config())).toEqual({ photos: null, share: true })
    save(raw => applyShare(raw, { ...SHARE, enabled: false }, NO_PHOTO_USES))
    expect(photosInputs(store.config())).toBeNull()
  })
})
