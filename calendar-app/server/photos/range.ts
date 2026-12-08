// The HTTP Range header for a file of known size (RFC 9110 section 14), for
// serving a video: a <video> asks for the end of the file to find its length and
// for a stretch in the middle to seek.

export type ByteRange
  = { kind: 'whole' }
    | { kind: 'partial', start: number, end: number }
    | { kind: 'unsatisfiable' }

/**
 * What to send for this Range header. `end` is inclusive, as in Content-Range.
 * A missing header, one in another unit, a malformed one and a list of several
 * ranges all give the whole file: RFC 9110 lets a server ignore a Range it
 * doesn't want to handle, and none of those is worth a multipart answer.
 * A range that starts at or after the end of the file (or asks for the last 0
 * bytes) is unsatisfiable, which is a 416.
 */
export function parseRange(header: string | undefined, size: number): ByteRange {
  const whole: ByteRange = { kind: 'whole' }
  if (!header) return whole
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!match) return whole
  const [, first = '', last = ''] = match
  if (first === '' && last === '') return whole

  // Digit strings too long to be exact are not a range worth honouring either.
  if (first.length > 15 || last.length > 15) return whole

  if (first === '') {
    // The last n bytes. More than the file has means all of it.
    const n = Number(last)
    if (n === 0 || size === 0) return { kind: 'unsatisfiable' }
    return { kind: 'partial', start: Math.max(0, size - n), end: size - 1 }
  }

  const start = Number(first)
  if (start >= size) return { kind: 'unsatisfiable' }
  if (last === '') return { kind: 'partial', start, end: size - 1 }
  const end = Number(last)
  // Last before first is malformed, so ignored.
  if (end < start) return whole
  return { kind: 'partial', start, end: Math.min(end, size - 1) }
}
