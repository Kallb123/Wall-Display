import { describe, expect, it } from 'vitest'
import { parseRange } from '../../../server/photos/range'

const whole = { kind: 'whole' }
const unsatisfiable = { kind: 'unsatisfiable' }
const partial = (start: number, end: number) => ({ kind: 'partial', start, end })

describe('parseRange', () => {
  it('sends the whole file without a Range header', () => {
    expect(parseRange(undefined, 1000)).toEqual(whole)
    expect(parseRange('', 1000)).toEqual(whole)
  })

  it('reads bytes=a-b, with the end inclusive', () => {
    expect(parseRange('bytes=0-99', 1000)).toEqual(partial(0, 99))
    expect(parseRange('bytes=500-500', 1000)).toEqual(partial(500, 500))
    expect(parseRange(' bytes=10-20 ', 1000)).toEqual(partial(10, 20))
  })

  it('reads bytes=a- as to the end', () => {
    expect(parseRange('bytes=900-', 1000)).toEqual(partial(900, 999))
    expect(parseRange('bytes=0-', 1000)).toEqual(partial(0, 999))
  })

  it('reads bytes=-n as the last n bytes, and all of it when n is more than the file', () => {
    expect(parseRange('bytes=-100', 1000)).toEqual(partial(900, 999))
    expect(parseRange('bytes=-5000', 1000)).toEqual(partial(0, 999))
  })

  it('cuts an end past the file back to its last byte', () => {
    expect(parseRange('bytes=900-5000', 1000)).toEqual(partial(900, 999))
  })

  it('is unsatisfiable when it starts at or past the end, or asks for the last 0 bytes', () => {
    expect(parseRange('bytes=1000-', 1000)).toEqual(unsatisfiable)
    expect(parseRange('bytes=1000-1100', 1000)).toEqual(unsatisfiable)
    expect(parseRange('bytes=5000-', 1000)).toEqual(unsatisfiable)
    expect(parseRange('bytes=-0', 1000)).toEqual(unsatisfiable)
    expect(parseRange('bytes=0-', 0)).toEqual(unsatisfiable)
    expect(parseRange('bytes=-5', 0)).toEqual(unsatisfiable)
  })

  it('ignores a header it does not understand', () => {
    for (const header of ['bytes=', 'bytes=-', 'bytes=abc-def', 'bytes=5-2', 'items=0-5', '0-5', 'bytes=0-5,10-20', 'bytes=0-5, 10-', 'bytes=-1-2', 'bytes=1.5-3', `bytes=0-${'9'.repeat(30)}`]) {
      expect(parseRange(header, 1000), header).toEqual(whole)
    }
  })

  it('accepts the unit in any case', () => {
    expect(parseRange('Bytes=0-9', 1000)).toEqual(partial(0, 9))
  })
})
