import { describe, expect, it } from 'vitest'
import { photoPoolSourceSchema, poolSourceKey, poolSourceSummary } from '../../../shared/photoPools'

// What an Immich album source says about videos, Live Photos and animations (PR 4.9).

describe('immich_album media switches', () => {
  const album = { kind: 'immich_album' as const, album_id: 'abc-123' }

  it('are all optional, and are checked when given', () => {
    expect(photoPoolSourceSchema.parse(album)).toEqual(album)
    expect(photoPoolSourceSchema.parse({ ...album, videos: true, live_photos: 'motion', animations: false })).toEqual({ ...album, videos: true, live_photos: 'motion', animations: false })
    expect(photoPoolSourceSchema.safeParse({ ...album, live_photos: 'both' }).success).toBe(false)
    expect(photoPoolSourceSchema.safeParse({ ...album, videos: 'yes' }).success).toBe(false)
  })

  it('leave the key of an album that sets none as it was, so its provider and photos stay', () => {
    expect(poolSourceKey(album)).toBe('immich_album|abc-123')
    expect(poolSourceKey({ ...album, album_id: ' ABC-123 ' })).toBe('immich_album|abc-123')
  })

  it('make a different key for each combination that is set', () => {
    const keys = [
      poolSourceKey({ ...album, videos: true }),
      poolSourceKey({ ...album, videos: false }),
      poolSourceKey({ ...album, live_photos: 'motion' }),
      poolSourceKey({ ...album, animations: false }),
      poolSourceKey({ ...album, videos: true, animations: false }),
    ]
    expect(new Set([...keys, poolSourceKey(album)]).size).toBe(keys.length + 1)
  })

  it('are mentioned in the summary only when set', () => {
    expect(poolSourceSummary(album, [])).toBe('album abc-123')
    expect(poolSourceSummary({ ...album, videos: true, live_photos: 'motion', animations: false }, [])).toBe('album abc-123, videos, moving Live Photos, no animations')
    expect(poolSourceSummary({ ...album, videos: false }, [])).toBe('album abc-123, no videos')
  })
})
