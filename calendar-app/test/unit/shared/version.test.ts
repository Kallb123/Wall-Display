import { describe, expect, it } from 'vitest'
import { APP_VERSION, isOlderVersion } from '../../../shared/version'

describe('versions', () => {
  it('has the app\'s version', () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('compares the parts as numbers, the first that differs deciding', () => {
    expect(isOlderVersion('0.9.0', '0.10.0')).toBe(true)
    expect(isOlderVersion('0.10.0', '0.9.0')).toBe(false)
    expect(isOlderVersion('0.9.9', '1.0.0')).toBe(true)
    expect(isOlderVersion('1.0.0', '0.9.9')).toBe(false)
    expect(isOlderVersion('0.2.0', '0.2.0')).toBe(false)
  })

  it('never calls something that is not a version older', () => {
    expect(isOlderVersion('dev', '0.2.0')).toBe(false)
    expect(isOlderVersion('0.2.0', 'dev')).toBe(false)
  })
})
