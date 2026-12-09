import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { PHOTO_FILE_NAME } from '../../photos/cache'
import { parseRange } from '../../photos/range'

// Serves a rendered photo at /photos/<sha256>.webp, or a transcoded video at
// /photos/<sha256>.mp4: the `url` and `video_url` that /api/photos/next gives.
// It is outside /api, so the PIN doesn't ask for it: the displays load it as a
// plain image or video. Only a name of the right shape is ever looked up, so no
// path gets in. The name is a hash of the contents, so the file never changes
// and can be cached for good.
// The file is streamed, not read into memory, and a Range request gets just that
// part (206): a <video> asks for the end of the file to find its length, and for
// a stretch in the middle to seek. A Range that can't be satisfied is a 416.
// A malformed one, or a list of several ranges, is ignored and the whole file is
// sent, which HTTP allows.
export default defineEventHandler(async (event) => {
  const name = getRouterParam(event, 'name') ?? ''
  if (!PHOTO_FILE_NAME.test(name)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: 'No such photo' })

  const path = join(usePhotoDir(), name)
  let size: number
  try {
    const info = await stat(path)
    if (!info.isFile()) throw new Error('not a file')
    size = info.size
  } catch {
    throw createError({ statusCode: 404, statusMessage: 'Not Found', message: 'No such photo' })
  }

  setResponseHeaders(event, {
    'Content-Type': name.endsWith('.mp4') ? 'video/mp4' : 'image/webp',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
  })

  const range = parseRange(getRequestHeader(event, 'range'), size)
  if (range.kind === 'unsatisfiable') {
    setResponseStatus(event, 416)
    setResponseHeader(event, 'Content-Range', `bytes */${size}`)
    return ''
  }

  let start = 0
  let end = size - 1
  if (range.kind === 'partial') {
    ;({ start, end } = range)
    setResponseStatus(event, 206)
    setResponseHeader(event, 'Content-Range', `bytes ${start}-${end}/${size}`)
  }
  setResponseHeader(event, 'Content-Length', size === 0 ? 0 : end - start + 1)
  if (size === 0) return ''
  // Eviction may delete the file after the stat; the stream then errors and the response ends early, as it would for any dropped connection.
  return sendStream(event, createReadStream(path, { start, end }))
})
