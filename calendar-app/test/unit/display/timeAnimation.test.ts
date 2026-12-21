import { describe, expect, it } from 'vitest'
import { TIME_ANIMATIONS } from '../../../shared/layouts'
import { TIME_ANIMATION_MS, colonLit, rollDigits, untilNextSecond } from '../../../app/utils/timeAnimation'

describe('the time animation', () => {
  it('rolls a whole turn and on to the new digit, over the nine', () => {
    expect(rollDigits('1', '2').join('')).toBe('123456789012')
    expect(rollDigits('9', '0').join('')).toBe('901234567890')
    expect(rollDigits('5', '0').join('')).toBe('5678901234567890')
  })

  it('goes straight from one to the other when either is not a digit', () => {
    expect(rollDigits('–', '1')).toEqual(['–', '1'])
  })

  it('is over well before the next minute, and takes no time for none', () => {
    for (const animation of TIME_ANIMATIONS) expect(TIME_ANIMATION_MS[animation]).toBeLessThan(2000)
    expect(TIME_ANIMATION_MS.none).toBe(0)
  })
})

describe('the blinking colon', () => {
  it('is lit for one second and not for the next', () => {
    expect([0, 999, 1000, 1999, 2000].map(colonLit)).toEqual([true, true, false, false, true])
  })

  it('waits for the next second to begin', () => {
    expect([0, 1, 999, 1000].map(untilNextSecond)).toEqual([1000, 999, 1, 1000])
  })
})
