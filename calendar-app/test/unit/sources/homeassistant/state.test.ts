import { describe, expect, it } from 'vitest'
import { getHaStatusCache, setHaStatusCache } from '../../../../server/sources/homeassistant/state'
import type { HaStatusCache } from '../../../../server/sources/homeassistant/status'

const cache = { get: () => undefined } as unknown as HaStatusCache

describe('the Home Assistant status cache holder', () => {
  it('finds the cache for the same address and token even in a new config object', () => {
    setHaStatusCache({ url: 'http://ha.local:8123', token: 'one' }, cache)

    expect(getHaStatusCache({ url: 'http://ha.local:8123', token: 'one' })).toBe(cache)
  })

  it('starts again when the address or the token changes', () => {
    setHaStatusCache({ url: 'http://ha.local:8123', token: 'one' }, cache)

    expect(getHaStatusCache({ url: 'http://ha.local:8123', token: 'two' })).toBeUndefined()
    expect(getHaStatusCache({ url: 'http://other.local:8123', token: 'one' })).toBeUndefined()
  })
})
