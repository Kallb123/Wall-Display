import { describe, expect, it } from 'vitest'
import { configuredFeedIds, photoFeedRefusal } from '../../../server/layouts/feeds'
import { poolRefusal, sourceProblem } from '../../../server/photoPools/checks'
import { photoFeedChoices } from '../../../server/photos/feeds'
import { poolFeedsOf } from '../../../server/photos/pools'
import { photosStatus } from '../../../server/settings/status'
import { defaultPhotosConfig } from '../../../server/config/schema'

// The Shared feed is a feed id wherever feeds are named, while sharing is on.

const on = { enabled: true }
const off = { enabled: false }
const block = { ...defaultPhotosConfig(), local: { path: '/photos', videos: false, animations: true }, feeds: [{ id: 'garden', local: { path: '/photos/garden' } }] }

describe('the Shared feed as a feed id', () => {
  it('is in the list of feeds after the sources and before photos.feeds, only while sharing is on', () => {
    expect(configuredFeedIds(block, ['trips'], on)).toEqual(['local', 'shared', 'garden', 'trips'])
    expect(configuredFeedIds(block, ['trips'], off)).toEqual(['local', 'garden', 'trips'])
    expect(configuredFeedIds(block, ['trips'])).toEqual(['local', 'garden', 'trips'])
  })

  it('is the only feed with no photos block, and then no pool is a feed', () => {
    expect(configuredFeedIds(undefined, ['trips'], on)).toEqual(['shared'])
    expect(configuredFeedIds(undefined, [], off)).toEqual([])
  })

  it('is accepted as a layout or rule photo_feed when sharing is on, and refused with the feeds listed when it is off', () => {
    expect(photoFeedRefusal('shared', block, [], on)).toBeNull()
    expect(photoFeedRefusal('shared', undefined, [], on)).toBeNull()
    expect(photoFeedRefusal('shared', block, [], off)).toContain('use local, garden')
    expect(photoFeedRefusal('shared', undefined, [], off)).toContain('there is no photos block')
  })

  it('can be a member of a pool', () => {
    const pools = [{ id: 'all', name: 'All', sources: [{ kind: 'feed' as const, feed: 'shared' }, { kind: 'feed' as const, feed: 'garden' }] }]
    expect(poolFeedsOf(pools, block, on).groups).toEqual([{ id: 'all', name: 'All', members: ['shared', 'garden'] }])
    expect(poolFeedsOf(pools, block).groups).toEqual([{ id: 'all', name: 'All', members: ['garden'] }])
    expect(sourceProblem({ kind: 'feed', feed: 'shared' }, block, on)).toBeNull()
    expect(sourceProblem({ kind: 'feed', feed: 'shared' }, block, off)).toBe('the feed "shared" is not set up in the config')
    expect(poolRefusal({ name: 'All', sources: [{ kind: 'feed', feed: 'shared' }] }, block, on)).toBeNull()
  })

  it('is offered to the layout editor in the Photos status feeds', () => {
    const status = (share?: { enabled: boolean }) => photosStatus({ config: block, status: undefined, share })
    expect(photoFeedChoices(block, on).map(feed => feed.id)).toEqual(['local', 'shared', 'garden'])
    expect(status(on)).toMatchObject({ feeds: [{ id: 'local', source: 'local' }, { id: 'shared', name: 'Shared', source: 'shared' }, { id: 'garden', source: 'local' }] })
    expect(status(off)).toMatchObject({ feeds: [{ id: 'local' }, { id: 'garden' }] })
  })
})
