import { createHash } from 'node:crypto'
import { stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PhotoOrientation } from '../db/schema'
import { MediaError } from '../photos/transcode'
import type { MediaInfo, Transcoder } from '../photos/transcode'
import { loadSharp } from '../photos/sharp'
import { ShareError } from './errors'

// Turns an uploaded video into what is stored (PR W.3, docs/share-to-wall-plan.md §4).
// Free of h3, so it can be tested alone. It is done in two steps so that everything
// that can refuse an upload is known before any transcoding starts: `inspectVideo`
// writes the bytes to a work folder and reads what they are (refusing what isn't a
// video, or is too long), and `transcodeVideoUpload` makes the silent H.264 MP4 and
// its poster, on the one transcoding queue the photo service owns. The type comes
// from what ffprobe reads, never from the client. The MP4 is written with no
// metadata at all, so no location survives; the only thing kept is the date taken,
// which is read out first and stored as a column. A message here never has a path
// or anything ffmpeg printed in it.

const MESSAGES = {
  noFfmpeg: "This wall can't take videos: ffmpeg isn't installed on its server",
  notMedia: "That file isn't a picture or a video",
  unreadable: "That video can't be read",
} as const

/** The longest side the poster has, in pixels. */
const POSTER_MAX_SIDE = 4096

/** What the stored row of an earlier upload of the same video says, when there is one and its files are still there. */
export interface StoredVideo {
  bytes: number
  width: number
  height: number
  orientation: PhotoOrientation
  takenAt: Date | null
  durationMs: number
}

/** A video made safe to store. */
export interface CleanedVideo {
  kind: 'video'
  /** The lowercase hex SHA-256 of the uploaded bytes: the video's id, so the same clip shared again is found and not transcoded again. */
  id: string
  /** The path of the finished MP4 in its work folder, or null when the video was stored already. */
  clip: string | null
  /** The poster as a WebP, or null when the video was stored already. */
  poster: Buffer | null
  /** What the MP4 and the poster take up. */
  bytes: number
  /** The size of the stored video, upright. */
  width: number
  height: number
  orientation: PhotoOrientation
  /** When it was taken, from the original's `creation_time`, or null. */
  takenAt: Date | null
  durationMs: number
}

/** A video that has been looked at and is waiting to be transcoded (or was stored already, and needs nothing). */
export type InspectedVideo =
  | { id: string, stored: StoredVideo }
  | { id: string, stored: null, source: string, folder: string, info: MediaInfo }

export interface VideoDeps {
  transcoder: () => Transcoder | undefined
  /** Runs a job on the transcoding queue (`PhotoService.runTranscode`). */
  runTranscode: <T>(job: (tools: Transcoder, signal: AbortSignal) => Promise<T>) => Promise<T>
  /** The height of the landscape stage, in pixels (`photos.video.max_height`). */
  maxHeight: () => number
  /** `share.max_video_seconds`. */
  maxSeconds: () => number
  /** The stored video with this id, if it is stored and its files are there. */
  stored: (id: string) => StoredVideo | null
}

/** A length as a person says it: whole minutes when it is a number of them, otherwise seconds. */
export function lengthInWords(seconds: number): string {
  if (seconds % 60 === 0) {
    const minutes = seconds / 60
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  }
  return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`
}

/** What a failure of the media tools is told to the sharer as. An aborted job (the server is stopping) is not theirs to hear about, so it stays an error. */
function refusal(error: unknown): unknown {
  if (!(error instanceof MediaError)) return error
  if (error.code === 'unavailable') return new ShareError(415, MESSAGES.noFfmpeg)
  if (error.code === 'aborted') return new Error('The video could not be made: the server is stopping')
  return new ShareError(415, MESSAGES.unreadable)
}

/**
 * Writes the video to `folder` and reads what it is. Refuses with a 415 what isn't a
 * video (an audio file that sniffs as `ftyp` has no picture stream), and with a 413 a
 * video longer than the limit. Nothing is transcoded. A video already stored is not
 * written or read again.
 */
export async function inspectVideo(bytes: Buffer, folder: string, deps: VideoDeps): Promise<InspectedVideo> {
  const id = createHash('sha256').update(bytes).digest('hex')
  const stored = deps.stored(id)
  if (stored) return { id, stored }

  const tools = deps.transcoder()
  if (!tools) throw new ShareError(415, MESSAGES.noFfmpeg)
  const source = join(folder, 'upload')
  await writeFile(source, bytes)
  let info: MediaInfo
  try {
    info = await tools.probe(source)
  } catch (error) {
    if (error instanceof MediaError && error.code === 'unreadable') throw new ShareError(415, MESSAGES.notMedia)
    throw refusal(error)
  }
  const maxSeconds = deps.maxSeconds()
  if (info.durationMs > maxSeconds * 1000) throw new ShareError(413, `That video is too long. The most is ${lengthInWords(maxSeconds)}`)
  return { id, stored: null, source, folder, info }
}

/**
 * Makes the MP4 and the poster of an inspected video in its work folder, on the transcoding queue.
 * No `maxSeconds` is given to the transcoder: a video that is too long was refused already.
 */
export async function transcodeVideoUpload(inspected: InspectedVideo, deps: VideoDeps): Promise<CleanedVideo> {
  if (inspected.stored) {
    const { stored } = inspected
    return { kind: 'video', id: inspected.id, clip: null, poster: null, ...stored }
  }
  const { source, folder, info, id } = inspected
  const output = join(folder, 'clip.mp4')
  try {
    const { transcoded, png } = await deps.runTranscode(async (tools, signal) => {
      const transcoded = await tools.transcodeVideo(source, output, { maxHeight: deps.maxHeight(), info, signal, workDir: folder })
      const png = await tools.extractPoster(output, { durationMs: transcoded.durationMs, signal })
      return { transcoded, png }
    })
    const sharp = await loadSharp()
    // No metadata is carried over: the poster is a new WebP.
    const poster = await sharp(png).resize({ width: POSTER_MAX_SIDE, height: POSTER_MAX_SIDE, fit: 'inside', withoutEnlargement: true }).webp({ quality: 90 }).toBuffer()
    const { size } = await stat(output)
    return {
      kind: 'video',
      id,
      clip: output,
      poster,
      bytes: size + poster.length,
      width: transcoded.width,
      height: transcoded.height,
      orientation: transcoded.height > transcoded.width ? 'portrait' : 'landscape',
      takenAt: info.takenAt,
      durationMs: transcoded.durationMs,
    }
  } catch (error) {
    if (error instanceof ShareError) throw error
    // A poster sharp can't read is a video that can't be played either.
    throw error instanceof MediaError ? refusal(error) : new ShareError(415, MESSAGES.unreadable)
  }
}
