import { describe, expect, it } from 'vitest'
import type { PhotoFeedSettings } from '../../../shared/settings'
import {
  idList,
  immichBody,
  immichDraftFrom,
  photoFeedBody,
  photoFeedDraftFrom,
  photoFeedSummary,
  photoFrameBody,
  photoFrameDraftFrom,
  unsplashBody,
  unsplashDraftFrom,
} from '../../../app/utils/photoEditors'

// The drafts and bodies of the Photos tab's photo editors.

const FAMILY: PhotoFeedSettings = { id: 'family', name: 'Family', source: 'immich', immich: { album_ids: ['c3'], random: { count: 50 }, videos: true } }

describe('idList', () => {
  it('reads ids separated by commas, spaces or lines', () => {
    expect(idList(' a1, b2\nc3  ,, ')).toEqual(['a1', 'b2', 'c3'])
    expect(idList('')).toEqual([])
  })
})

describe('the frame', () => {
  it('starts from the defaults with no photos block', () => {
    expect(photoFrameBody(photoFrameDraftFrom(null))).toEqual({ interval_seconds: 60, match_orientation: false, cache_max_mb: 2048, video: { max_seconds: 60, long: 'trim', loop_short: false, max_height: 1080 } })
  })
})

describe('Immich', () => {
  it('sends the address and key only when typed, and never clears the key', () => {
    const saved = { where: 'immich.local', api_key: 'saved' as const, mode: null, album_ids: ['a'], random: { count: 200, person_ids: [], taken_after: null, taken_before: null }, videos: false, live_photos: 'still' as const, animations: true }
    const kept = immichBody(saved, immichDraftFrom(saved))
    expect(kept).not.toHaveProperty('url')
    expect(kept).not.toHaveProperty('api_key')
    expect(kept.mode).toBeNull()
    expect(immichBody(saved, { ...immichDraftFrom(saved), apiKey: { mode: 'clear', text: '' } })).not.toHaveProperty('api_key')
    expect(immichBody(saved, { ...immichDraftFrom(saved), url: ' http://new ', apiKey: { mode: 'replace', text: 'K' } })).toMatchObject({ url: 'http://new', api_key: 'K' })
  })

  it('types the key straight in when none is saved', () => {
    expect(immichBody(null, { ...immichDraftFrom(null), apiKey: { mode: 'keep', text: 'K' } }).api_key).toBe('K')
  })
})

describe('Unsplash', () => {
  it('sends only the chosen search, collections or topics', () => {
    const draft = { ...unsplashDraftFrom(null), query: 'sea', topics: 'nature' }
    expect(unsplashBody(null, { ...draft, what: 'topics' })).toMatchObject({ topics: ['nature'] })
    expect(unsplashBody(null, { ...draft, what: 'topics' })).not.toHaveProperty('query')
    expect(unsplashBody(null, { ...draft, what: 'default' })).not.toHaveProperty('query')
  })
})

describe('feeds', () => {
  it('keeps what the form doesn\'t show while the source stays', () => {
    expect(photoFeedBody(FAMILY, photoFeedDraftFrom(FAMILY))).toEqual({ name: 'Family', immich: { album_ids: ['c3'], random: { count: 50 }, videos: true } })
    expect(photoFeedBody(FAMILY, { ...photoFeedDraftFrom(FAMILY), videos: '' })).toEqual({ name: 'Family', immich: { album_ids: ['c3'], random: { count: 50 } } })
  })

  it('starts afresh when the source changes', () => {
    expect(photoFeedBody(FAMILY, { ...photoFeedDraftFrom(FAMILY), source: 'unsplash', unsplashWhat: 'query', query: 'sea' })).toEqual({ name: 'Family', unsplash: { query: 'sea' } })
  })

  it('takes a new feed\'s source from the first block that is set up', () => {
    expect(photoFeedDraftFrom(null, null).source).toBe('local')
    expect(photoFeedDraftFrom(null, { unsplash: {}, immich: null } as never).source).toBe('unsplash')
  })

  it('sums a feed up', () => {
    expect(photoFeedSummary(FAMILY)).toBe('Immich · 1 album')
    expect(photoFeedSummary({ id: 'm', source: 'immich', immich: { mode: 'memories' } })).toBe('Immich · memories')
    expect(photoFeedSummary({ id: 's', source: 'unsplash', unsplash: { query: 'sea' } })).toBe('Unsplash · search "sea"')
    expect(photoFeedSummary({ id: 'l', source: 'local', local: { path: '/srv' } })).toBe('A folder · /srv')
  })
})
