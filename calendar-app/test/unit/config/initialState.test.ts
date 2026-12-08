import { describe, expect, it } from 'vitest'
import { load, loadError, minimalConfig } from './helpers'

type Raw = ReturnType<typeof minimalConfig>

async function messageFor(change: (config: Raw) => void): Promise<string> {
  const config = minimalConfig()
  change(config)
  return (await loadError({ config })).message
}

describe('a display\'s initial_state', () => {
  const photos = () => ({ immich: { url: 'http://immich.local', api_key: 'k' } })

  it('is left out by default', async () => {
    expect((await load({ config: minimalConfig() })).config.displays[0]!.initial_state).toBeUndefined()
  })

  it('takes every key', async () => {
    const raw = minimalConfig()
    raw.photos = photos()
    raw.displays[0].initial_state = { view: 'agenda', photo_source: 'immich', auto_presence: false, auto_brightness: false }

    expect((await load({ config: raw })).config.displays[0]!.initial_state).toEqual({ view: 'agenda', photo_source: 'immich', auto_presence: false, auto_brightness: false })
  })

  it('takes a block with only one key', async () => {
    const raw = minimalConfig()
    raw.displays[0].initial_state = { auto_presence: false }

    expect((await load({ config: raw })).config.displays[0]!.initial_state).toEqual({ auto_presence: false })
  })

  it('takes a photo view with a photos block', async () => {
    const raw = minimalConfig()
    raw.photos = photos()
    raw.displays[0].initial_state = { view: 'week_photo' }

    expect((await load({ config: raw })).config.displays[0]!.initial_state!.view).toBe('week_photo')
  })

  it('refuses a view that does not exist, naming the field', async () => {
    const message = await messageFor((c) => { c.displays[0].initial_state = { view: 'calendar' } })

    expect(message).toContain('displays[0].initial_state.view')
  })

  it('refuses the custom view, and says why', async () => {
    const message = await messageFor((c) => { c.displays[0].initial_state = { view: 'custom' } })

    expect(message).toContain('displays[0].initial_state.view')
    expect(message).toContain('custom is not allowed')
    expect(message).toContain('may not exist')
  })

  it.each(['photo', 'week_photo'])('refuses the %s view without a photos block', async (view) => {
    const message = await messageFor((c) => { c.displays[0].initial_state = { view } })

    expect(message).toContain(`displays[0].initial_state.view: is ${view}, but there is no "photos" block`)
  })

  it('refuses a photo source that does not exist', async () => {
    const message = await messageFor((c) => { c.displays[0].initial_state = { photo_source: 'flickr' } })

    expect(message).toContain('displays[0].initial_state.photo_source')
  })

  it('refuses a photo source with no photos block', async () => {
    const message = await messageFor((c) => { c.displays[0].initial_state = { photo_source: 'immich' } })

    expect(message).toContain('displays[0].initial_state.photo_source: "immich" is not set up (there is no "photos" block with a source)')
  })

  it('refuses a photo source that is not set up, listing the ones that are', async () => {
    const message = await messageFor((c) => {
      c.photos = photos()
      c.displays[0].initial_state = { photo_source: 'unsplash' }
    })

    expect(message).toContain('displays[0].initial_state.photo_source: "unsplash" is not set up (must be one of immich)')
  })

  it('refuses google, which is never set up', async () => {
    const message = await messageFor((c) => {
      c.photos = photos()
      c.displays[0].initial_state = { photo_source: 'google' }
    })

    expect(message).toContain('"google" is not set up')
  })

  it.each(['auto_presence', 'auto_brightness'])('refuses %s that is not true or false', async (key) => {
    const message = await messageFor((c) => { c.displays[0].initial_state = { [key]: 'no' } })

    expect(message).toContain(`displays[0].initial_state.${key}`)
    expect(message).toContain('must be true or false')
  })

  it('refuses a key it does not know', async () => {
    const message = await messageFor((c) => { c.displays[0].initial_state = { brightness: 50 } })

    expect(message).toContain('displays[0].initial_state')
    expect(message).toContain('brightness')
  })
})
