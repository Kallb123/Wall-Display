import { describe, expect, it } from 'vitest'
import { isSourceName, photoFeedIdsOf } from '../../../server/photos/feeds'
import { configuredFeedIds, photoFeedRefusal } from '../../../server/layouts/feeds'
import { sourceProblem } from '../../../server/photoPools/checks'
import { poolFeedsOf } from '../../../server/photos/pools'
import type { PhotosConfig } from '../../../server/config/schema'
import { PHOTO_SOURCE_NAMES } from '../../../shared/photos'
import { load, loadError, minimalConfig } from './helpers'

// The `share` block (PR W.1): photos shared to the wall from a phone.

type Raw = ReturnType<typeof minimalConfig>

async function messageFor(change: (config: Raw) => void): Promise<string> {
  const config = minimalConfig()
  change(config)
  return (await loadError({ config })).message
}

const withShare = (share: unknown): Raw => ({ ...minimalConfig(), share })

describe('the share block', () => {
  it('is on with the defaults when it is left out', async () => {
    expect((await load({ config: minimalConfig() })).config.share).toEqual({ enabled: true, hold_minutes: 5, keep_days: 90, max_mb: 2000, max_video_seconds: 120 })
  })

  it('is on with the defaults when it is empty', async () => {
    expect((await load({ config: withShare({}) })).config.share).toEqual({ enabled: true, hold_minutes: 5, keep_days: 90, max_mb: 2000, max_video_seconds: 120 })
  })

  it('takes every key', async () => {
    const share = { enabled: false, hold_minutes: 1440, keep_days: 0, max_mb: 1, max_video_seconds: 600 }

    expect((await load({ config: withShare(share) })).config.share).toEqual(share)
  })

  it('needs no photos block', async () => {
    expect((await load({ config: withShare({ enabled: true }) })).config.photos).toBeUndefined()
  })

  it.each([
    ['hold_minutes below 1', { hold_minutes: 0 }, 'share.hold_minutes'],
    ['hold_minutes over 1440', { hold_minutes: 1441 }, 'share.hold_minutes'],
    ['a fractional hold_minutes', { hold_minutes: 2.5 }, 'share.hold_minutes'],
    ['a negative keep_days', { keep_days: -1 }, 'share.keep_days'],
    ['a fractional keep_days', { keep_days: 1.5 }, 'share.keep_days'],
    ['max_mb below 1', { max_mb: 0 }, 'share.max_mb'],
    ['a fractional max_mb', { max_mb: 10.5 }, 'share.max_mb'],
    ['max_video_seconds below 1', { max_video_seconds: 0 }, 'share.max_video_seconds'],
    ['max_video_seconds over 600', { max_video_seconds: 601 }, 'share.max_video_seconds'],
    ['a fractional max_video_seconds', { max_video_seconds: 1.5 }, 'share.max_video_seconds'],
    ['enabled that is not a boolean', { enabled: 'yes' }, 'share.enabled'],
    ['a key it does not have', { hold: 5 }, 'share'],
  ])('refuses %s', async (_name, share, where) => {
    expect((await loadError({ config: withShare(share) })).message).toContain(where)
  })

  it('takes the edges of the bounds', async () => {
    expect((await load({ config: withShare({ hold_minutes: 1, keep_days: 0, max_mb: 1, max_video_seconds: 1 }) })).config.share).toMatchObject({ hold_minutes: 1, keep_days: 0, max_mb: 1, max_video_seconds: 1 })
  })
})

describe('the shared feed in the config checks', () => {
  const rule = (photoFeed: string) => ({ id: 'daytime', rules: [{ from: '09:00', to: '17:00', view: 'photo', photo_feed: photoFeed }] })

  it('lets a schedule rule name the shared feed with no photos block, while sharing is on', async () => {
    const raw = minimalConfig()
    raw.photos = { immich: { url: 'http://immich.local', api_key: 'k' } }
    raw.displays[0].schedules = [rule('shared')]

    expect((await load({ config: raw })).config.displays[0]!.schedules[0]!.rules[0]!.photo_feed).toBe('shared')
  })

  it('refuses it when sharing is off, and says the feeds that are', async () => {
    const message = await messageFor((c) => {
      c.photos = { immich: { url: 'http://immich.local', api_key: 'k' } }
      c.share = { enabled: false }
      c.displays[0].schedules = [rule('shared')]
    })

    expect(message).toContain('rules[0].photo_feed: unknown photo feed "shared" (must be one of immich)')
  })

  it('lists shared among the feeds a rule may name', async () => {
    const message = await messageFor((c) => {
      c.photos = { immich: { url: 'http://immich.local', api_key: 'k' } }
      c.displays[0].schedules = [rule('nope')]
    })

    expect(message).toContain('(must be one of immich, shared)')
  })

  it('takes shared as initial_state.photo_source while sharing is on, and not when it is off', async () => {
    const raw = minimalConfig()
    raw.displays[0].initial_state = { photo_source: 'shared' }
    expect((await load({ config: raw })).config.displays[0]!.initial_state!.photo_source).toBe('shared')

    const message = await messageFor((c) => {
      c.share = { enabled: false }
      c.displays[0].initial_state = { photo_source: 'shared' }
    })
    expect(message).toContain('displays[0].initial_state.photo_source: "shared" is not set up (there is no "photos" block with a source)')
  })

  it('still refuses a photo view with no photos block, shared or not', async () => {
    const message = await messageFor((c) => { c.displays[0].initial_state = { view: 'photo' } })

    expect(message).toContain('displays[0].initial_state.view: is photo, but there is no "photos" block')
  })

  it('does not let a photos.feeds entry take the id shared', async () => {
    const message = await messageFor((c) => {
      c.photos = { feeds: [{ id: 'shared', local: { path: '/photos' } }] }
    })

    expect(message).toContain('"shared" is the name of a photo source')
  })
})

describe('photoFeedIdsOf with the share block', () => {
  const photos = { immich: {}, local: undefined, unsplash: {}, feeds: [{ id: 'garden' }] }

  it('is what it was without a share argument, or with sharing off', () => {
    expect(photoFeedIdsOf(photos)).toEqual(['immich', 'unsplash', 'garden'])
    expect(photoFeedIdsOf(photos, { enabled: false })).toEqual(['immich', 'unsplash', 'garden'])
    expect(photoFeedIdsOf(undefined)).toEqual([])
  })

  it('puts shared after the sources and before the named feeds when sharing is on', () => {
    expect(photoFeedIdsOf(photos, { enabled: true })).toEqual(['immich', 'unsplash', 'shared', 'garden'])
  })

  it('has shared alone with no photos block', () => {
    expect(photoFeedIdsOf(undefined, { enabled: true })).toEqual(['shared'])
  })

  it('makes shared the id of a source, so no feed can take it', () => {
    expect(isSourceName('shared')).toBe(true)
    expect(PHOTO_SOURCE_NAMES.shared).toBe('Shared')
  })

  it('lets a layout name shared, with or without a photos block', () => {
    expect(configuredFeedIds(undefined, [], { enabled: true })).toEqual(['shared'])
    expect(configuredFeedIds(undefined, ['pool'], { enabled: true })).toEqual(['shared'])
    expect(configuredFeedIds(undefined)).toEqual([])
    expect(photoFeedRefusal('shared', undefined, [], { enabled: true })).toBeNull()
    expect(photoFeedRefusal('shared', undefined)).toContain('photo_feed "shared" is not a photo feed')
  })

  it('lets a pool take the shared feed as a member only while sharing is on', () => {
    const config = { feeds: [] } as unknown as PhotosConfig
    const pools = [{ id: 'mix', name: 'Mix', sources: [{ kind: 'feed' as const, feed: 'shared' }] }]

    expect(poolFeedsOf(pools, config, { enabled: true }).groups[0]!.members).toEqual(['shared'])
    expect(poolFeedsOf(pools, config).groups[0]!.members).toEqual([])
    expect(sourceProblem({ kind: 'feed', feed: 'shared' }, config, { enabled: true })).toBeNull()
    expect(sourceProblem({ kind: 'feed', feed: 'shared' }, config)).toContain('is not set up')
  })
})
