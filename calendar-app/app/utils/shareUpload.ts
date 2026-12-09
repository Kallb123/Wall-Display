import { MAX_SHARE_CAPTION } from '../../shared/display'
import { SHARE_LIMITS } from '../../shared/sharing'

// What the remote's share sheet (components/remote/RemoteShareSheet.vue) does
// apart from drawing: the checks it makes before anything is sent, the hold
// choices, and the upload itself. The server checks every one of these again
// (server/sharing), so these exist to say it early and plainly, not to protect.

const MB = 1024 * 1024

/** What the sheet says for each thing it refuses, in the plain words the plan gives them. */
export const SHARE_PROBLEMS = {
  notMedia: 'That file isn\'t a picture or a video',
  tooBig: `That photo is too big. The most is ${SHARE_LIMITS.fileBytes / MB} MB`,
  videoTooBig: `That video is too big. The most is ${SHARE_LIMITS.videoBytes / MB} MB`,
  tooMany: `Too many photos. The most is ${SHARE_LIMITS.files} at once`,
  tooMuch: `That's too much at once. The most is ${SHARE_LIMITS.totalBytes / MB} MB`,
  tooMuchWithVideo: `That's too much at once. The most is ${SHARE_LIMITS.videoTotalBytes / MB} MB`,
} as const

/** The caption's longest length, so the sheet's input and the server agree. */
export const SHARE_CAPTION_MAX = MAX_SHARE_CAPTION

// A phone that gives a file no type (some file managers) still has its name to go on.
const PICTURE_EXTENSION = /\.(?:jpe?g|png|webp|avif|gif|heic|heif|tiff?|bmp)$/i
const VIDEO_EXTENSION = /\.(?:mp4|m4v|mov|webm|3gp|mkv)$/i

/** Whether a file is a video: by its type, or by its name when the phone gave it no type. */
export function isVideoFile(file: File): boolean {
  return file.type === '' ? VIDEO_EXTENSION.test(file.name) : file.type.startsWith('video/')
}

/** What is wrong with one file, or null if it can go. */
export function shareFileProblem(file: File): string | null {
  if (isVideoFile(file)) return file.size > SHARE_LIMITS.videoBytes ? SHARE_PROBLEMS.videoTooBig : null
  const picture = file.type === '' ? PICTURE_EXTENSION.test(file.name) : file.type.startsWith('image/')
  if (!picture) return SHARE_PROBLEMS.notMedia
  if (file.size > SHARE_LIMITS.fileBytes) return SHARE_PROBLEMS.tooBig
  return null
}

/** What is wrong with the lot, one message for each distinct problem, in a steady order. Empty when it can go. */
export function shareProblems(files: readonly File[]): string[] {
  const problems = new Set<string>()
  for (const file of files) {
    const problem = shareFileProblem(file)
    if (problem) problems.add(problem)
  }
  if (files.length > SHARE_LIMITS.files) problems.add(SHARE_PROBLEMS.tooMany)
  // The pictures have their own total, and an upload with a video in it has a larger one for everything together.
  const pictureBytes = files.filter(file => !isVideoFile(file)).reduce((total, file) => total + file.size, 0)
  const allBytes = files.reduce((total, file) => total + file.size, 0)
  if (pictureBytes > SHARE_LIMITS.totalBytes) problems.add(SHARE_PROBLEMS.tooMuch)
  if (files.some(isVideoFile) && allBytes > SHARE_LIMITS.videoTotalBytes) problems.add(SHARE_PROBLEMS.tooMuchWithVideo)
  return [...problems]
}

/** The hold the sheet offers beside "Until changed": minutes, as the server's `hold` takes them. */
export const SHARE_HOLD_MINUTES = [5, 15, 60] as const

/** "5 minutes", "1 hour", "90 minutes": the words on a hold choice. */
export function holdLabel(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? '1 hour' : `${minutes / 60} hours`
  return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

/** The hold choices in order: 5 minutes, 15 minutes and an hour, with the configured default added in its place when it is none of those. `null` is until someone changes the wall. */
export function holdChoices(defaultMinutes: number): { minutes: number | null, label: string }[] {
  const minutes: number[] = [...SHARE_HOLD_MINUTES]
  if (!minutes.includes(defaultMinutes)) minutes.push(defaultMinutes)
  minutes.sort((a, b) => a - b)
  return [...minutes.map(value => ({ minutes: value as number | null, label: holdLabel(value) })), { minutes: null, label: 'Until changed' }]
}

export interface ShareUploadOptions {
  /** The PIN header, if there is a PIN. */
  headers: Record<string, string>
  /** The share's pictures and videos, in order. */
  files: readonly File[]
  /** The caption, already trimmed; left out when empty. */
  caption: string
  /** Minutes, or null for until someone changes the wall. */
  hold: number | null
  /** The fraction of the bytes sent, 0 to 1, as the browser reports it. */
  onProgress: (fraction: number) => void
  /** Called once every byte has gone and the server is working on them. */
  onSent: () => void
  /** Abandons the upload, as when the sheet is closed. */
  signal?: AbortSignal
}

/**
 * Sends a share to `POST /api/displays/:id/share` with `XMLHttpRequest`, because `fetch`
 * has no upload progress. It fails the way `$fetch` does, `{ statusCode, data: { message } }`,
 * so `requestFailure` and the PIN guard read it as they read any other request: a
 * 401 or 429 opens the PIN sheet. A request that never got an answer rejects with
 * no `statusCode`, which is what `requestFailure` calls unreachable.
 */
export function uploadShare(displayId: string, options: ShareUploadOptions): Promise<unknown> {
  const body = new FormData()
  for (const file of options.files) body.append('file', file, file.name)
  if (options.caption !== '') body.append('caption', options.caption)
  body.append('hold', options.hold === null ? 'until_changed' : String(options.hold))

  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `/api/displays/${encodeURIComponent(displayId)}/share`)
    for (const [name, value] of Object.entries(options.headers)) request.setRequestHeader(name, value)
    request.responseType = 'text'
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) options.onProgress(event.loaded / event.total)
    }
    request.upload.onload = () => options.onSent()
    request.onload = () => {
      const answer = parseJson(request.responseText)
      if (request.status >= 200 && request.status < 300) {
        resolve(answer)
        return
      }
      const message = typeof answer === 'object' && answer !== null ? (answer as { message?: unknown }).message : undefined
      reject(Object.assign(new Error(`The server answered ${request.status}`), { statusCode: request.status, data: { message: typeof message === 'string' ? message : null } }))
    }
    const unreachable = () => reject(new Error('The wall could not be reached'))
    request.onerror = unreachable
    request.ontimeout = unreachable
    request.onabort = unreachable
    options.signal?.addEventListener('abort', () => request.abort(), { once: true })
    request.send(body)
  })
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
