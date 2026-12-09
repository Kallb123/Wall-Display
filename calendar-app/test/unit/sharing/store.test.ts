import { describe, expect, it } from 'vitest'
import { photosToPrune } from '../../../server/sharing/keep'
import { deleteShared, getShared, listShared, sharedTotals, upsertShared } from '../../../server/sharing/store'
import { migratedMemoryDb } from '../db/helpers'

const id = (digit: string) => digit.repeat(64)
const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-12-09T12:00:00Z')
const ago = (days: number) => new Date(NOW.getTime() - days * DAY)

function add(db: ReturnType<typeof migratedMemoryDb>['db'], digit: string, extra: Partial<Parameters<typeof upsertShared>[1]> = {}) {
  upsertShared(db, { id: id(digit), bytes: 1000, width: 400, height: 300, orientation: 'landscape', takenAt: null, caption: null, displayId: 'hallway', now: NOW, ...extra })
}

describe('the shared photos table', () => {
  it('stores a photo and lists the newest shared first', () => {
    const { db } = migratedMemoryDb()
    add(db, 'a', { now: ago(3), caption: 'Beach', takenAt: new Date('2024-07-14T10:30:00Z') })
    add(db, 'b', { now: ago(1), width: 300, height: 400, orientation: 'portrait', displayId: 'kitchen' })
    add(db, 'c', { now: ago(2) })

    expect(listShared(db).map(row => row.id)).toEqual([id('b'), id('c'), id('a')])
    expect(getShared(db, id('a'))).toMatchObject({ bytes: 1000, width: 400, height: 300, orientation: 'landscape', caption: 'Beach', takenAt: new Date('2024-07-14T10:30:00Z'), sharedAt: ago(3), displayId: 'hallway' })
    expect(getShared(db, id('b'))).toMatchObject({ orientation: 'portrait', displayId: 'kitchen' })
    expect(getShared(db, id('z'))).toBeUndefined()
  })

  it('moves the same photo to the top when it is shared again, with the new display and a new caption only if there is one', () => {
    const { db } = migratedMemoryDb()
    add(db, 'a', { now: ago(5), caption: 'First' })
    add(db, 'b', { now: ago(4) })

    add(db, 'a', { now: ago(1), displayId: 'kitchen', caption: null })
    expect(listShared(db).map(row => row.id)).toEqual([id('a'), id('b')])
    expect(getShared(db, id('a'))).toMatchObject({ sharedAt: ago(1), displayId: 'kitchen', caption: 'First' })

    add(db, 'a', { now: ago(0), caption: 'Second' })
    expect(getShared(db, id('a'))!.caption).toBe('Second')
    expect(listShared(db)).toHaveLength(2)
  })

  it('keeps the kind and length of a video, and a photo by default', () => {
    const { db } = migratedMemoryDb()
    add(db, 'a')
    add(db, 'b', { kind: 'video', durationMs: 4500 })
    expect(getShared(db, id('a'))).toMatchObject({ kind: 'photo', durationMs: null })
    expect(getShared(db, id('b'))).toMatchObject({ kind: 'video', durationMs: 4500 })
  })

  it('deletes a photo and totals what is stored', () => {
    const { db } = migratedMemoryDb()
    expect(sharedTotals(db)).toEqual({ count: 0, bytes: 0 })
    add(db, 'a', { bytes: 300 })
    add(db, 'b', { bytes: 700 })
    expect(sharedTotals(db)).toEqual({ count: 2, bytes: 1000 })

    expect(deleteShared(db, id('a'))).toBe(true)
    expect(deleteShared(db, id('a'))).toBe(false)
    expect(sharedTotals(db)).toEqual({ count: 1, bytes: 700 })
  })
})

describe('photosToPrune', () => {
  const prune = (db: ReturnType<typeof migratedMemoryDb>['db'], options: { keepDays?: number, maxBytes?: number, protect?: string[] }) =>
    photosToPrune({ db, keepDays: options.keepDays ?? 90, maxBytes: options.maxBytes ?? 1e9, protect: new Set(options.protect ?? []), now: NOW })

  it('is due after keep_days, and 0 keeps them for ever', () => {
    const { db } = migratedMemoryDb()
    add(db, 'a', { now: ago(100) })
    add(db, 'b', { now: ago(91) })
    add(db, 'c', { now: ago(89) })

    expect(prune(db, { keepDays: 90 })).toEqual([id('a'), id('b')])
    expect(prune(db, { keepDays: 0 })).toEqual([])
    expect(prune(db, { keepDays: 365 })).toEqual([])
  })

  it('deletes the oldest first while the total is over max_mb', () => {
    const { db } = migratedMemoryDb()
    add(db, 'a', { now: ago(4), bytes: 400 })
    add(db, 'b', { now: ago(3), bytes: 400 })
    add(db, 'c', { now: ago(2), bytes: 400 })
    add(db, 'd', { now: ago(1), bytes: 400 })

    expect(prune(db, { maxBytes: 1600 })).toEqual([])
    expect(prune(db, { maxBytes: 1000 })).toEqual([id('a'), id('b')])
    expect(prune(db, { maxBytes: 0 })).toEqual([id('a'), id('b'), id('c'), id('d')])
  })

  it('never takes a protected photo, and takes the next oldest in its place', () => {
    const { db } = migratedMemoryDb()
    add(db, 'a', { now: ago(200), bytes: 400 })
    add(db, 'b', { now: ago(3), bytes: 400 })
    add(db, 'c', { now: ago(2), bytes: 400 })

    expect(prune(db, { protect: [id('a')] })).toEqual([])
    expect(prune(db, { maxBytes: 800, protect: [id('a')] })).toEqual([id('b')])
    // Everything is protected: nothing is deleted, even though it is all over the limit.
    expect(prune(db, { maxBytes: 0, protect: [id('a'), id('b'), id('c')] })).toEqual([])
  })

  it('counts the photos that are due for their age against the total before it deletes more for size', () => {
    const { db } = migratedMemoryDb()
    add(db, 'a', { now: ago(100), bytes: 600 })
    add(db, 'b', { now: ago(2), bytes: 600 })
    add(db, 'c', { now: ago(1), bytes: 600 })

    // Deleting the old one leaves 1200, which is under 1500.
    expect(prune(db, { maxBytes: 1500 })).toEqual([id('a')])
  })
})
