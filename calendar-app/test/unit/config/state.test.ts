import { afterEach, describe, expect, it } from 'vitest'
import { setConfigStore } from '../../../server/config/state'
import type { ConfigStore } from '../../../server/config/store'
import { useConfig, useConfigStore } from '../../../server/utils/config'
import { load, minimalConfig } from './helpers'

afterEach(() => setConfigStore(undefined))

describe('useConfig', () => {
  it('throws a clear error before the config is loaded', () => {
    expect(() => useConfig()).toThrow(/before the config was loaded/)
  })

  it('returns the config in force, read from the store each time', async () => {
    const { config } = await load({ config: minimalConfig() })
    let current = config
    const store = { config: () => current } as ConfigStore
    setConfigStore(store)

    expect(useConfig()).toBe(config)
    expect(useConfigStore()).toBe(store)
    current = { ...config, timezone: 'Europe/Paris' }
    expect(useConfig().timezone).toBe('Europe/Paris')
  })
})
