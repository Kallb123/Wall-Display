import { MAX_SHARE_CAPTION, MAX_SHARE_MINUTES, MIN_SHARE_MINUTES } from '../../../../shared/display'
import { SHARE_LIMITS, ShareError } from '../../../sharing/errors'
import type { MediaKind } from '../../../../shared/photos'

// Shares photos and videos to a display (PR W.1 and W.3, docs/share-to-wall-plan.md §2.1
// and §4): a multipart upload of one or more `file` parts and the optional fields
// `caption` (up to 120 characters) and `hold` (whole minutes, 1 to 1440, or
// `until_changed`; left out, the config's `share.hold_minutes`). Every file is checked
// by what its bytes are. A picture is rewritten as a WebP with no metadata (an animated
// GIF or WebP stays animated); a video is made into a silent H.264 MP4 with a poster.
// The route reads up to the video limits and `prepare` then checks each kind's own
// limit, refuses whatever it can before any transcode starts, and makes the videos.
// If any one file is refused the whole request is, and nothing is stored. The items are
// then on the wall before the answer is sent, which is after the videos are ready:
// `{ photos: [{ id, width, height, kind }] }`. The remote PIN middleware covers it like
// every other write. Nothing here logs a caption or says who shared.
const STATUS_MESSAGES = { 400: 'Bad Request', 404: 'Not Found', 413: 'Payload Too Large', 415: 'Unsupported Media Type' } as const

/** The caption as stored: control characters taken out, trimmed; null when nothing is left. */
function captionOf(raw: string | undefined): string | null {
  // eslint-disable-next-line no-control-regex
  const caption = (raw ?? '').replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, ' ').trim()
  if (caption === '') return null
  if ([...caption].length > MAX_SHARE_CAPTION) throw new ShareError(400, `The caption is too long, the most is ${MAX_SHARE_CAPTION} characters`)
  return caption
}

/** The hold in minutes, null for until someone changes the wall, undefined when the upload doesn't say. */
function holdOf(raw: string | undefined): number | null | undefined {
  const value = raw?.trim()
  if (value === undefined || value === '') return undefined
  if (value === 'until_changed') return null
  const minutes = /^\d{1,4}$/.test(value) ? Number(value) : Number.NaN
  if (!Number.isInteger(minutes) || minutes < MIN_SHARE_MINUTES || minutes > MAX_SHARE_MINUTES) {
    throw new ShareError(400, `hold must be a whole number of minutes from ${MIN_SHARE_MINUTES} to ${MAX_SHARE_MINUTES}, or until_changed`)
  }
  return minutes
}

export default defineEventHandler(async (event): Promise<{ photos: { id: string, width: number, height: number, kind: MediaKind }[] }> => {
  const displayId = getRouterParam(event, 'id') ?? ''
  const control = useDisplayControl()
  if (!control.hasDisplay(displayId)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown display "${displayId}"` })
  const sharing = useSharing()
  if (!sharing) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: 'Sharing is turned off' })

  const upload = await readMultipartUpload(event, {
    maxTotalBytes: SHARE_LIMITS.videoTotalBytes,
    maxFileBytes: SHARE_LIMITS.videoBytes,
    maxFiles: SHARE_LIMITS.files,
    tooManyFiles: `Too many photos, the most is ${SHARE_LIMITS.files} at once`,
  })

  try {
    if (upload.files.length === 0) throw new ShareError(400, 'file is required')
    const caption = captionOf(upload.fields.caption)
    const minutes = holdOf(upload.fields.hold)
    const prepared = await sharing.prepare(upload.files)
    try {
      return { photos: await sharing.share({ displayId, items: prepared.items, caption, minutes }) }
    } finally {
      prepared.discard()
    }
  } catch (error) {
    if (!(error instanceof ShareError)) throw error
    throw createError({ statusCode: error.statusCode, statusMessage: STATUS_MESSAGES[error.statusCode], message: error.message })
  }
})
