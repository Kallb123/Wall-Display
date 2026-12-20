import { describe, expect, it } from 'vitest'
import { MONTH_RANGE, WEEK_RANGE } from '../../../shared/display'
import { weekTitle } from '../../../shared/week-layout'
import {
  OFFLINE_AFTER_MS,
  PHOTO_SOURCE_CHOICES,
  clearPin,
  connectionState,
  daysShownLabel,
  effectivePhotoSource,
  loadPin,
  monthCommandFor,
  monthLabel,
  monthOptions,
  requestFailure,
  savePin,
  weekCommandFor,
  weekLabel,
  weekOptions,
} from '../../../app/utils/remote'

describe('monthLabel', () => {
  it('is the month and year in British English', () => {
    expect(monthLabel('2026-10')).toBe('October 2026')
    expect(monthLabel('2027-01')).toBe('January 2027')
  })

  it('does not depend on the process time zone (the unit tests run in Auckland, ahead of UTC)', () => {
    expect(monthLabel('2026-03')).toBe('March 2026')
    expect(monthLabel('2026-12')).toBe('December 2026')
  })
})

describe('monthOptions', () => {
  const options = monthOptions('2026-10')

  it('runs 12 months either side of the current one, 25 in all, earliest first', () => {
    expect(options).toHaveLength(MONTH_RANGE * 2 + 1)
    expect(options[0]).toEqual({ value: '2025-10', label: 'October 2025' })
    expect(options[MONTH_RANGE]).toEqual({ value: '2026-10', label: 'October 2026' })
    expect(options.at(-1)).toEqual({ value: '2027-10', label: 'October 2027' })
  })

  it('has every month once, in order, across a year end', () => {
    const values = options.map(option => option.value)
    expect(new Set(values).size).toBe(25)
    expect(values).toEqual([...values].sort())
    expect(values.slice(2, 5)).toEqual(['2025-12', '2026-01', '2026-02'])
  })

  it('works from a January and a December', () => {
    expect(monthOptions('2027-01')[0]!.value).toBe('2026-01')
    expect(monthOptions('2026-12').at(-1)!.value).toBe('2027-12')
  })
})

describe('weekLabel', () => {
  it('names a week from its first day to its last, as the week view titles it', () => {
    expect(weekLabel('2026-10-26')).toBe(weekTitle('2026-10-26', '2026-11-01'))
    expect(weekLabel('2026-12-28')).toBe(weekTitle('2026-12-28', '2027-01-03'))
  })
})

describe('weekOptions', () => {
  const options = weekOptions('2026-10-26')

  it('covers WEEK_RANGE weeks either side of the current one, earliest first', () => {
    expect(options).toHaveLength(WEEK_RANGE * 2 + 1)
    expect(options[0]!.value).toBe('2025-10-27')
    expect(options[WEEK_RANGE]!.value).toBe('2026-10-26')
    expect(options.at(-1)!.value).toBe('2027-10-25')
  })

  it('steps a week at a time, each labelled by weekLabel', () => {
    expect(options[WEEK_RANGE + 1]).toEqual({ value: '2026-11-02', label: weekLabel('2026-11-02') })
  })
})

describe('weekCommandFor', () => {
  it('says current for the current week, which unpins the wall', () => {
    expect(weekCommandFor('2026-10-26', '2026-10-26')).toBe('current')
  })

  it('is the week itself for any other', () => {
    expect(weekCommandFor('2026-11-02', '2026-10-26')).toBe('2026-11-02')
  })
})

describe('monthCommandFor', () => {
  it('says current for the current month, which unpins the wall', () => {
    expect(monthCommandFor('2026-10', '2026-10')).toBe('current')
  })

  it('is the month itself for any other', () => {
    expect(monthCommandFor('2026-11', '2026-10')).toBe('2026-11')
    expect(monthCommandFor('2025-10', '2026-10')).toBe('2025-10')
  })
})

describe('connectionState', () => {
  const down = (notOpenMs: number, online = true) => connectionState({ open: false, online, notOpenMs })

  it('is connected while the socket is open', () => {
    expect(connectionState({ open: true, online: true, notOpenMs: 0 })).toBe('connected')
  })

  it('is reconnecting for the first ten seconds without a socket, the first connection included', () => {
    expect(down(0)).toBe('reconnecting')
    expect(down(OFFLINE_AFTER_MS - 1)).toBe('reconnecting')
  })

  it('is offline from ten seconds on', () => {
    expect(OFFLINE_AFTER_MS).toBe(10_000)
    expect(down(OFFLINE_AFTER_MS)).toBe('offline')
    expect(down(60_000)).toBe('offline')
  })

  it('is offline at once when the phone has no network', () => {
    expect(down(0, false)).toBe('offline')
  })

  it('trusts an open socket over the phone\'s guess at its network', () => {
    expect(connectionState({ open: true, online: false, notOpenMs: 0 })).toBe('connected')
  })
})

/** The parts of Storage the PIN uses, backed by a map. */
class FakeStorage {
  items = new Map<string, string>()
  getItem(key: string) {
    return this.items.get(key) ?? null
  }

  setItem(key: string, value: string) {
    this.items.set(key, value)
  }

  removeItem(key: string) {
    this.items.delete(key)
  }
}

/** A storage that throws on every use, as a blocked one does. */
const broken = {
  getItem() {
    throw new Error('blocked')
  },
  setItem() {
    throw new Error('blocked')
  },
  removeItem() {
    throw new Error('blocked')
  },
} as unknown as Storage

describe('the kept PIN', () => {
  it('is saved under wallcal.remote.pin and given back', () => {
    const storage = new FakeStorage()
    savePin(storage as unknown as Storage, '4821')

    expect(storage.items.get('wallcal.remote.pin')).toBe('4821')
    expect(loadPin(storage as unknown as Storage)).toBe('4821')
  })

  it('is null before one is saved and after it is cleared', () => {
    const storage = new FakeStorage() as unknown as Storage
    expect(loadPin(storage)).toBeNull()

    savePin(storage, '4821')
    clearPin(storage)

    expect(loadPin(storage)).toBeNull()
  })

  it('is null, and no error, where storage is missing or blocked', () => {
    expect(loadPin(null)).toBeNull()
    expect(loadPin(undefined)).toBeNull()
    expect(loadPin(broken)).toBeNull()
    expect(() => savePin(broken, '4821')).not.toThrow()
    expect(() => clearPin(broken)).not.toThrow()
    expect(() => savePin(null, '4821')).not.toThrow()
  })
})

describe('requestFailure', () => {
  it('reads the status and the server\'s message from a failed $fetch', () => {
    const error = Object.assign(new Error('401'), { statusCode: 401, data: { statusCode: 401, message: 'Wrong PIN' } })

    expect(requestFailure(error)).toEqual({ status: 401, message: 'Wrong PIN' })
  })

  it('has a status but no message when the body has none', () => {
    expect(requestFailure(Object.assign(new Error('500'), { statusCode: 500, data: null }))).toEqual({ status: 500, message: null })
    expect(requestFailure(Object.assign(new Error('500'), { statusCode: 500, data: { message: 42 } }))).toEqual({ status: 500, message: null })
  })

  it('has no status when there was no answer', () => {
    expect(requestFailure(new TypeError('Failed to fetch'))).toEqual({ status: null, message: null })
    expect(requestFailure('boom')).toEqual({ status: null, message: null })
    expect(requestFailure(null)).toEqual({ status: null, message: null })
  })
})

describe('effectivePhotoSource', () => {
  it('is the chosen source when it is set up', () => {
    expect(effectivePhotoSource('local', ['immich', 'local'])).toBe('local')
  })

  it('is the first that is set up when the chosen one is not: Immich, then Google, then the folder', () => {
    expect(effectivePhotoSource('immich', ['local'])).toBe('local')
    expect(effectivePhotoSource('local', ['google', 'immich'])).toBe('immich')
    expect(effectivePhotoSource('immich', ['local', 'google'])).toBe('google')
  })

  it('is null when nothing is set up', () => {
    expect(effectivePhotoSource('immich', [])).toBeNull()
  })

  it('keeps Shared when it is set up and falls back to it when it is all there is', () => {
    expect(effectivePhotoSource('shared', ['local', 'shared'])).toBe('shared')
    expect(effectivePhotoSource('immich', ['shared'])).toBe('shared')
    expect(effectivePhotoSource('shared', ['local'])).toBe('local')
  })
})

describe('PHOTO_SOURCE_CHOICES', () => {
  it('offers Immich, Google, Folder, Unsplash and Shared, the folder being local on the wire', () => {
    expect(PHOTO_SOURCE_CHOICES).toEqual([
      { source: 'immich', label: 'Immich' },
      { source: 'google', label: 'Google' },
      { source: 'local', label: 'Folder' },
      { source: 'unsplash', label: 'Unsplash' },
      { source: 'shared', label: 'Shared' },
    ])
  })
})

describe('daysShownLabel', () => {
  it('says today, tomorrow and yesterday, else the date, with the year when it is not this one', () => {
    expect(daysShownLabel('2026-12-20', '2026-12-20')).toBe('today')
    expect(daysShownLabel('2026-12-21', '2026-12-20')).toBe('tomorrow')
    expect(daysShownLabel('2026-12-19', '2026-12-20')).toBe('yesterday')
    expect(daysShownLabel('2026-12-28', '2026-12-20')).toBe('Mon 28 Dec')
    expect(daysShownLabel('2027-01-04', '2026-12-20')).toBe('Mon 4 Jan 2027')
  })
})
