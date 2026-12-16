import { describe, expect, it } from 'vitest'
import { sameJson } from '../../../shared/same-json'

describe('sameJson', () => {
  it('compares objects key by key, whatever order the keys are in', () => {
    expect(sameJson({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true)
    expect(sameJson({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 4, c: 2 }, a: 1 })).toBe(false)
  })

  it('treats a key holding undefined as missing, as JSON does', () => {
    expect(sameJson({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(sameJson({ a: 1 }, { a: 1, b: null })).toBe(false)
    expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false)
  })

  it('compares arrays in order, and never as objects', () => {
    expect(sameJson([1, { a: 2, b: 3 }], [1, { b: 3, a: 2 }])).toBe(true)
    expect(sameJson([1, 2], [2, 1])).toBe(false)
    expect(sameJson([1, 2], [1, 2, 3])).toBe(false)
    expect(sameJson(['x'], { 0: 'x' })).toBe(false)
  })

  it('compares everything else exactly', () => {
    expect(sameJson('a', 'a')).toBe(true)
    expect(sameJson(1, '1')).toBe(false)
    expect(sameJson(null, {})).toBe(false)
    expect(sameJson(null, null)).toBe(true)
  })
})
