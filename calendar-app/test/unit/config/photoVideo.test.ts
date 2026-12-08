import { describe, expect, it } from 'vitest'
import { photoFeedsOf } from '../../../server/photos/feeds'
import { load, loadError, minimalConfig } from './helpers'

async function photos(block: Record<string, unknown>) {
  const raw = minimalConfig()
  raw.photos = block
  return (await load({ config: raw })).config.photos!
}

async function problem(block: Record<string, unknown>): Promise<string> {
  const raw = minimalConfig()
  raw.photos = block
  return (await loadError({ config: raw })).message
}

describe('photos.video', () => {
  it('has defaults when the block is left out', async () => {
    expect((await photos({})).video).toEqual({ max_seconds: 60, long: 'trim', loop_short: false, max_height: 1080 })
  })

  it('takes some of its settings and defaults the rest', async () => {
    expect((await photos({ video: { max_seconds: 120, long: 'skip' } })).video).toEqual({ max_seconds: 120, long: 'skip', loop_short: false, max_height: 1080 })
    expect((await photos({ video: { loop_short: true, max_height: 720 } })).video).toEqual({ max_seconds: 60, long: 'trim', loop_short: true, max_height: 720 })
  })

  it('refuses values out of range, odd heights, unknown choices and unknown keys', async () => {
    expect(await problem({ video: { max_seconds: 0 } })).toContain('max_seconds')
    expect(await problem({ video: { max_seconds: 601 } })).toContain('max_seconds')
    expect(await problem({ video: { max_seconds: 1.5 } })).toContain('max_seconds')
    expect(await problem({ video: { max_height: 100 } })).toContain('max_height')
    expect(await problem({ video: { max_height: 4000 } })).toContain('max_height')
    expect(await problem({ video: { max_height: 721 } })).toContain('max_height')
    expect(await problem({ video: { long: 'cut' } })).toContain('long')
    expect(await problem({ video: { fps: 30 } })).toContain('fps')
  })
})

describe('photos.local videos and animations', () => {
  it('defaults to no videos and moving animations', async () => {
    expect((await photos({ local: { path: '/photos' } })).local).toEqual({ path: '/photos', videos: false, animations: true })
    expect((await photos({ local: { path: '/photos', videos: true, animations: false } })).local).toEqual({ path: '/photos', videos: true, animations: false })
    expect(await problem({ local: { path: '/photos', videos: 'yes' } })).toContain('videos')
  })

  it('reaches the feeds: the block\'s settings, and a feed\'s own laid over them', async () => {
    const config = await photos({
      local: { path: '/photos', videos: true, animations: false },
      feeds: [
        { id: 'same', local: { path: '/a' } },
        { id: 'own', local: { path: '/b', videos: false, animations: true } },
      ],
    })
    const settings = Object.fromEntries(photoFeedsOf(config).map(feed => [feed.id, feed.settings]))
    expect(settings.local).toEqual({ path: '/photos', videos: true, animations: false })
    expect(settings.same).toEqual({ path: '/a', videos: true, animations: false })
    expect(settings.own).toEqual({ path: '/b', videos: false, animations: true })
  })

  it('gives a local feed without a local block no videos and moving animations, and takes its own choice', async () => {
    const config = await photos({ feeds: [{ id: 'plain', local: { path: '/a' } }, { id: 'clips', local: { path: '/c', videos: true } }] })
    const settings = Object.fromEntries(photoFeedsOf(config).map(feed => [feed.id, feed.settings]))
    expect(settings.plain).toEqual({ path: '/a', videos: false, animations: true })
    expect(settings.clips).toEqual({ path: '/c', videos: true, animations: true })
  })
})
