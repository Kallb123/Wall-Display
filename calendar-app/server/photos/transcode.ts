import { spawn } from 'node:child_process'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { setPriority } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { loadSharp } from './sharp'

// Videos and animations for the display (photo-video-plan §3.3). A phone's clip
// is not something a Pi can decode in a browser, so each one is turned once into
// a small H.264 MP4 with `ffmpeg`, which is also the only practical way to read
// every container and codec a phone produces. This file runs the tools and does
// the sums; the service decides what to transcode and when. Free of h3 and Nuxt,
// so it can be tested alone.
//
// `ffmpeg` is always started with an argument array (never a shell), with
// `-nostdin`, two threads, a low priority and a time limit that kills it, so a
// bad file can't stall the server. Its input is always a local file the caller
// has already downloaded, never a URL: the paths are made absolute (so none can
// look like an option or a protocol), and `-protocol_whitelist file` stops a
// crafted playlist inside a ".mp4" from making it fetch an address or read some
// other file. Nothing it prints or any path is put in an error message.

/** Why a media file could not be used. Only `unreadable` and `timeout` say anything about the file; `unavailable` is the tools missing. */
export type MediaErrorCode = 'unreadable' | 'timeout' | 'unavailable' | 'aborted'

/** A file that could not be read or transcoded. The message is safe to show or store: it never holds a path or what `ffmpeg` printed. */
export class MediaError extends Error {
  readonly code: MediaErrorCode
  constructor(message: string, code: MediaErrorCode = 'unreadable') {
    super(message)
    this.name = 'MediaError'
    this.code = code
  }
}

/** What is known about a video or an animation. The size is the upright one, as it is shown. */
export interface MediaInfo {
  width: number
  height: number
  durationMs: number
  /** From the container's `creation_time` tag; null when it has none. */
  takenAt: Date | null
  /** The number of frames when the container says; for an animation. */
  frames?: number
}

export interface RunOptions {
  /** Kill the tool after this long, in ms. */
  timeoutMs?: number
  /** Stops the tool at once (the service is shutting down). */
  signal?: AbortSignal
  /** For the last of what the tool printed. Default: not logged. */
  log?: Pick<Console, 'debug'>
}

export interface TranscodeOptions extends RunOptions {
  /** The height of the landscape stage (and the width of the portrait one) to just cover. Never enlarges. */
  maxHeight: number
  /** Cut the output to this long, in seconds. Default: the whole clip. */
  maxSeconds?: number
  /** Where frames of an animation are written while it is made. Default: the output's folder. */
  workDir?: string
  /** The probe of the input, if the caller has it already. */
  info?: MediaInfo
}

export interface TranscodedVideo {
  width: number
  height: number
  durationMs: number
}

/** What the service needs of this file, so a test can give it a fake. */
export interface Transcoder {
  probe: (file: string, options?: RunOptions) => Promise<MediaInfo>
  transcodeVideo: (input: string, output: string, options: TranscodeOptions) => Promise<TranscodedVideo>
  transcodeAnimation: (input: string, output: string, options: TranscodeOptions) => Promise<TranscodedVideo>
  extractPoster: (mp4: string, options?: RunOptions & { durationMs?: number }) => Promise<Buffer>
}

const PROBE_TIMEOUT_MS = 30_000
const POSTER_TIMEOUT_MS = 30_000
const TRANSCODE_TIMEOUT_MS = 10 * 60_000

/** How much of what a tool prints is kept, for a debug log. */
const STDERR_LIMIT = 4096

/** The most a tool may write to stdout (a poster, a probe): a stop for a runaway. */
const STDOUT_LIMIT = 64 * 1024 * 1024

/** The most frames of an animated WebP that are decoded, whatever the time limit says. */
const MAX_WEBP_FRAMES = 1800

/** An animation shorter than this is repeated until it lasts MIN_LOOP_MS, so its loop point isn't a constant flicker. */
const SHORT_ANIMATION_MS = 1000
const MIN_LOOP_MS = 2000

/** The frame rate is capped here: a Pi can't decode more, and a phone's 60 fps slow-motion is wasted on a wall. */
const MAX_FPS = 30

// ---------------------------------------------------------------------------
// Running the tools

interface RunResult {
  stdout: Buffer
  stderr: string
}

/** Runs a tool to its end. Rejects with a MediaError whose message says nothing of the file or of what the tool printed. */
function run(command: 'ffmpeg' | 'ffprobe', args: string[], options: RunOptions & { timeoutMs: number, collect?: boolean }): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    if (options.signal?.aborted) {
      reject(new MediaError('stopped', 'aborted'))
      return
    }
    const child = spawn(command, args, { stdio: ['ignore', options.collect ? 'pipe' : 'ignore', 'pipe'] })
    // Low priority, so a transcode can't slow the Node process much. Best effort: it is refused without the right to.
    if (child.pid !== undefined) {
      try {
        setPriority(child.pid, 10)
      } catch { /* not allowed, or already gone */ }
    }

    const out: Buffer[] = []
    let outSize = 0
    let stderr = ''
    let failure: MediaError | null = null
    const fail = (error: MediaError) => {
      failure ??= error
      child.kill('SIGKILL')
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      outSize += chunk.length
      if (outSize > STDOUT_LIMIT) fail(new MediaError('produced too much output'))
      else out.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < STDERR_LIMIT) stderr = (stderr + chunk.toString('utf8')).slice(0, STDERR_LIMIT)
    })

    const timer = setTimeout(() => fail(new MediaError('took too long', 'timeout')), options.timeoutMs)
    const onAbort = () => fail(new MediaError('stopped', 'aborted'))
    options.signal?.addEventListener('abort', onAbort, { once: true })
    const done = () => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }

    child.on('error', (error: NodeJS.ErrnoException) => {
      done()
      reject(error.code === 'ENOENT'
        ? new MediaError(`${command} is not installed`, 'unavailable')
        : new MediaError(`${command} could not be started`, 'unavailable'))
    })
    child.on('close', (code) => {
      done()
      if (stderr) options.log?.debug(`[photos] ${command}: ${stderr.trim()}`)
      if (failure) reject(failure)
      else if (code !== 0) reject(new MediaError('could not be read as a video'))
      else resolvePromise({ stdout: Buffer.concat(out), stderr })
    })
  })
}

let available: Promise<boolean> | undefined

/** Whether `ffmpeg` and `ffprobe` can be run. Asked once; the answer is kept. */
export function ffmpegAvailable(): Promise<boolean> {
  available ??= Promise.all([
    run('ffmpeg', ['-version'], { timeoutMs: PROBE_TIMEOUT_MS, collect: true }),
    run('ffprobe', ['-version'], { timeoutMs: PROBE_TIMEOUT_MS, collect: true }),
  ]).then(() => true, () => false)
  return available
}

/** The arguments every ffmpeg run starts with. */
const FFMPEG_BASE = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '2']

/** Only local files may be opened, whatever a container or playlist says. */
const INPUT_PROTOCOLS = ['-protocol_whitelist', 'file']

// ---------------------------------------------------------------------------
// Probing

interface ProbeStream {
  codec_type?: string
  width?: number
  height?: number
  duration?: string
  nb_frames?: string
  disposition?: { attached_pic?: number }
  tags?: Record<string, string>
  side_data_list?: Array<{ rotation?: number }>
}

interface ProbeOutput {
  format?: { duration?: string, tags?: Record<string, string> }
  streams?: ProbeStream[]
}

/** The tag with this name, whatever its case (containers differ: `creation_time`, `CREATION_TIME`). */
function tag(tags: Record<string, string> | undefined, name: string): string | undefined {
  if (!tags) return undefined
  const key = Object.keys(tags).find(k => k.toLowerCase() === name)
  return key === undefined ? undefined : tags[key]
}

/** How far the video is turned when shown: from the display matrix, or the older `rotate` tag. Always 0, 90, 180 or 270. */
function rotationOf(stream: ProbeStream): number {
  let degrees = 0
  const side = stream.side_data_list?.find(item => typeof item.rotation === 'number')
  if (side?.rotation !== undefined) degrees = side.rotation
  else {
    const rotate = Number(tag(stream.tags, 'rotate'))
    if (Number.isFinite(rotate)) degrees = rotate
  }
  return ((Math.round(degrees) % 360) + 360) % 360
}

/** Reads what `ffprobe -print_format json` says. Exported for tests. A length it doesn't give (an APNG has none) is 0, which `probeMedia` then works out. */
export function parseProbe(json: string): MediaInfo {
  let data: ProbeOutput
  try {
    data = JSON.parse(json) as ProbeOutput
  } catch {
    throw new MediaError('could not be read as a video')
  }
  // A cover picture in an audio file is a video stream to ffprobe, but not a video.
  const stream = data.streams?.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic)
  if (!stream || !stream.width || !stream.height) throw new MediaError('has no video')

  // `width` and `height` are as stored. A phone's portrait clip is stored landscape with a rotation to apply.
  const turned = rotationOf(stream) % 180 === 90
  const width = turned ? stream.height : stream.width
  const height = turned ? stream.width : stream.height

  const given = data.format?.duration ?? stream.duration
  const seconds = given === undefined ? 0 : Number(given)
  if (!Number.isFinite(seconds) || seconds < 0) throw new MediaError('has no length')

  const created = tag(data.format?.tags, 'creation_time') ?? tag(stream.tags, 'creation_time')
  const takenAt = created === undefined ? null : new Date(created)
  const frames = Number(stream.nb_frames)
  return {
    width,
    height,
    durationMs: Math.round(seconds * 1000),
    takenAt: takenAt && !Number.isNaN(takenAt.getTime()) ? takenAt : null,
    ...(Number.isInteger(frames) && frames > 0 ? { frames } : {}),
  }
}

/** The upright size, length and date of a video or an animation. Throws MediaError if it is not one. */
export async function probeMedia(file: string, options: RunOptions = {}): Promise<MediaInfo> {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', ...INPUT_PROTOCOLS, '-print_format', 'json', '-show_format', '-show_streams', '-i', resolve(file),
  ], { ...options, timeoutMs: options.timeoutMs ?? PROBE_TIMEOUT_MS, collect: true })
  const info = parseProbe(stdout.toString('utf8'))
  if (info.durationMs > 0) return info

  // An animated PNG says nothing of its length: it is the end of its last frame.
  const packets = await run('ffprobe', [
    '-v', 'error', ...INPUT_PROTOCOLS, '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0', '-i', resolve(file),
  ], { ...options, timeoutMs: options.timeoutMs ?? PROBE_TIMEOUT_MS, collect: true })
  let end = 0
  for (const line of packets.stdout.toString('utf8').split('\n')) {
    const [pts, duration] = line.split(',').map(Number)
    if (Number.isFinite(pts) && pts !== undefined) end = Math.max(end, pts + (Number.isFinite(duration) ? duration! : 0))
  }
  if (end <= 0) throw new MediaError('has no length')
  return { ...info, durationMs: Math.round(end * 1000) }
}

// ---------------------------------------------------------------------------
// Sizes

/** Rounds to the nearest even number, at least 2, as H.264 in yuv420p needs. */
function even(value: number): number {
  return Math.max(2, 2 * Math.round(value / 2))
}

/**
 * The size a clip is scaled to: just covering the stage of its own orientation
 * (`maxHeight` × 16:9 for a landscape clip, the other way round for a portrait
 * one), the equivalent of a photo's `cover` rendition, and never larger than the
 * original. Both sides are even. `width` and `height` are the upright size.
 */
export function coverSize(width: number, height: number, maxHeight: number): { width: number, height: number } {
  const long = Math.round(maxHeight * 16 / 9)
  const stage = width >= height ? { width: long, height: maxHeight } : { width: maxHeight, height: long }
  const factor = Math.min(1, Math.max(stage.width / width, stage.height / height))
  return { width: even(width * factor), height: even(height * factor) }
}

// ---------------------------------------------------------------------------
// Transcoding

/** The output side of every transcode: H.264 High in an MP4 that can start playing before it has all arrived, no sound. */
function encodeArgs(size: { width: number, height: number }, output: string, maxSeconds: number | undefined): string[] {
  return [
    // Rotation was applied by ffmpeg itself on reading (autorotate), so the scale is of the upright picture.
    '-vf', `scale=${size.width}:${size.height}:flags=bicubic,setsar=1,format=yuv420p`,
    '-fpsmax', String(MAX_FPS),
    ...(maxSeconds === undefined ? [] : ['-t', String(maxSeconds)]),
    '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryfast', '-crf', '23', '-threads', '2',
    '-movflags', '+faststart', '-f', 'mp4', '-y', output,
  ]
}

/** Runs ffmpeg writing `output`, and removes what it wrote if it fails. Then probes the result. */
async function encode(args: string[], output: string, options: RunOptions): Promise<TranscodedVideo> {
  try {
    await run('ffmpeg', args, { ...options, timeoutMs: options.timeoutMs ?? TRANSCODE_TIMEOUT_MS })
    const { width, height, durationMs } = await probeMedia(output, { signal: options.signal, log: options.log })
    return { width, height, durationMs }
  } catch (error) {
    await rm(output, { force: true })
    throw error
  }
}

/** Turns a video into the MP4 a display plays. `output` is written whole or not at all. */
export async function transcodeVideo(input: string, output: string, options: TranscodeOptions): Promise<TranscodedVideo> {
  const info = options.info ?? await probeMedia(input, options)
  const size = coverSize(info.width, info.height, options.maxHeight)
  return encode([
    ...FFMPEG_BASE, ...INPUT_PROTOCOLS, '-i', resolve(input), ...encodeArgs(size, resolve(output), options.maxSeconds),
  ], resolve(output), options)
}

/**
 * Turns a GIF, an animated PNG or an animated WebP into a looping-ready MP4,
 * the same as a video. One shorter than a second is repeated until it lasts two,
 * so a short loop doesn't flicker. ffmpeg reads GIF and APNG itself but cannot
 * decode an animated WebP, which is decoded by sharp and handed over as a list
 * of pictures with their times.
 */
export async function transcodeAnimation(input: string, output: string, options: TranscodeOptions): Promise<TranscodedVideo> {
  const out = resolve(output)
  const webp = await isAnimatedWebp(input)
  if (webp) return transcodeWebp(input, out, options)

  const info = options.info ?? await probeMedia(input, options)
  const size = coverSize(info.width, info.height, options.maxHeight)
  const repeats = info.durationMs > 0 && info.durationMs < SHORT_ANIMATION_MS ? Math.ceil(MIN_LOOP_MS / info.durationMs) - 1 : 0
  return encode([
    ...FFMPEG_BASE, ...INPUT_PROTOCOLS,
    // GIF and APNG play once here whatever loop count they carry (ffmpeg's default); the player loops the MP4.
    ...(repeats > 0 ? ['-stream_loop', String(repeats)] : []),
    '-i', resolve(input), ...encodeArgs(size, out, options.maxSeconds),
  ], out, options)
}

/** Whether this file is a WebP (by its first bytes) with more than one frame. */
async function isAnimatedWebp(file: string): Promise<boolean> {
  const handle = await open(file, 'r').catch(() => null)
  if (!handle) return false
  try {
    const head = Buffer.alloc(12)
    await handle.read(head, 0, 12, 0)
    if (head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WEBP') return false
  } finally {
    await handle.close()
  }
  return isAnimated(file)
}

async function transcodeWebp(input: string, output: string, options: TranscodeOptions): Promise<TranscodedVideo> {
  const sharp = await loadSharp()
  const meta = await sharp(input, { animated: true }).metadata().catch(() => {
    throw new MediaError('could not be read as an animation')
  })
  const pages = meta.pages ?? 1
  const delays = meta.delay ?? []
  const upright = { width: meta.width ?? 0, height: meta.pageHeight ?? meta.height ?? 0 }
  if (pages < 2 || !upright.width || !upright.height) throw new MediaError('could not be read as an animation')

  const size = coverSize(upright.width, upright.height, options.maxHeight)
  const limitMs = options.maxSeconds === undefined ? Infinity : options.maxSeconds * 1000

  const work = await mkdtemp(join(options.workDir ?? dirname(output), '.frames-'))
  try {
    // One PNG per frame, with the time it is shown for. A frame with no time (0) is shown for 100 ms, as browsers do.
    const lines = ['ffconcat version 1.0']
    let total = 0
    let last = ''
    for (let page = 0; page < pages && page < MAX_WEBP_FRAMES && total < limitMs; page++) {
      if (options.signal?.aborted) throw new MediaError('stopped', 'aborted')
      const name = `f${page}.png`
      // Alpha has no place in the video: the picture is put on black, as ffmpeg would do for a GIF.
      await sharp(input, { page, pages: 1 }).flatten({ background: '#000000' }).png({ compressionLevel: 1 }).toFile(join(work, name))
      const delay = Math.max(20, delays[page] ? delays[page]! : 100)
      lines.push(`file '${name}'`, `duration ${(delay / 1000).toFixed(3)}`)
      total += delay
      last = name
    }
    // The concat demuxer ignores the last duration unless the file is named once more.
    lines.push(`file '${last}'`)

    const list = join(work, 'frames.ffconcat')
    await writeFile(list, lines.join('\n') + '\n')
    const repeats = total < SHORT_ANIMATION_MS ? Math.ceil(MIN_LOOP_MS / total) - 1 : 0
    return await encode([
      ...FFMPEG_BASE, '-protocol_whitelist', 'file', '-safe', '1',
      ...(repeats > 0 ? ['-stream_loop', String(repeats)] : []),
      '-f', 'concat', '-i', list, ...encodeArgs(size, output, options.maxSeconds),
    ], output, options)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** One frame of the clip as a PNG, from 10% of the way in (the first frame is often black). */
export async function extractPoster(mp4: string, options: RunOptions & { durationMs?: number } = {}): Promise<Buffer> {
  const durationMs = options.durationMs ?? (await probeMedia(mp4, options)).durationMs
  const at = (durationMs / 1000 * 0.1).toFixed(3)
  const { stdout } = await run('ffmpeg', [
    ...FFMPEG_BASE, ...INPUT_PROTOCOLS,
    // `-ss` before `-i` seeks without decoding what comes before.
    '-ss', at, '-i', resolve(mp4),
    '-frames:v', '1', '-an', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1',
  ], { ...options, timeoutMs: options.timeoutMs ?? POSTER_TIMEOUT_MS, collect: true })
  if (stdout.length === 0) throw new MediaError('has no picture')
  return stdout
}

export const defaultTranscoder: Transcoder = {
  probe: probeMedia,
  transcodeVideo,
  transcodeAnimation,
  extractPoster,
}

// ---------------------------------------------------------------------------
// Animated or not

/** How many chunks of a PNG are read before the first picture data. A real file has a handful. */
const PNG_CHUNK_LIMIT = 64
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

/**
 * Whether a PNG is an animated one: it has an `acTL` chunk before the first
 * `IDAT`. sharp reports one page for these, so it can't tell.
 */
async function isApng(read: (position: number, length: number) => Promise<Buffer>): Promise<boolean> {
  if (!(await read(0, 8)).equals(PNG_SIGNATURE)) return false
  let position = 8
  for (let i = 0; i < PNG_CHUNK_LIMIT; i++) {
    const header = await read(position, 8)
    if (header.length < 8) return false
    const type = header.toString('latin1', 4, 8)
    if (type === 'acTL') return true
    if (type === 'IDAT' || type === 'IEND') return false
    position += 8 + header.readUInt32BE(0) + 4
  }
  return false
}

/** Whether a picture has more than one frame: a GIF or WebP with several, or an APNG. A file that can't be read is not animated. */
export async function isAnimated(input: Buffer | string): Promise<boolean> {
  try {
    const sharp = await loadSharp()
    const meta = await sharp(input, { animated: true }).metadata()
    if ((meta.pages ?? 1) > 1) return true
    if (meta.format !== 'png') return false
    if (Buffer.isBuffer(input)) {
      return await isApng(async (position, length) => input.subarray(position, position + length))
    }
    const handle = await open(input, 'r')
    try {
      return await isApng(async (position, length) => {
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, position)
        return buffer.subarray(0, bytesRead)
      })
    } finally {
      await handle.close()
    }
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// The queue

export interface TranscodeQueue {
  /**
   * Adds a job, unless one with this key is waiting or running (then it is
   * left as it is, and false is returned). A higher `priority` goes first;
   * equal priorities run in the order added. The job gets a signal that
   * `stop()` aborts. A job that throws is passed to `onError`, never out. `done`
   * is called once the job has ended and its key is free again (not when `stop()`
   * drops it unrun), so whoever waited for it can queue it again at once.
   */
  enqueue: (key: string, job: (signal: AbortSignal) => Promise<void>, priority?: number, done?: () => void) => boolean
  /** Moves a waiting job up to `priority`, if that is higher than its own, after the others of that priority. Nothing for a job that is running or not there. */
  raise: (key: string, priority: number) => void
  /** Whether a job with this key is waiting or running. */
  has: (key: string) => boolean
  /** How many jobs are waiting (not counting the one running). */
  size: () => number
  /** The key of the job running, or null. */
  current: () => string | null
  /** Resolves when nothing is waiting or running. */
  idle: () => Promise<void>
  /** Drops what is waiting and aborts the job running. Nothing more is accepted. */
  stop: () => void
}

/** One transcode at a time: on a Pi two at once would be slower than one after the other, and starve the display. */
export function createTranscodeQueue(options: { onError?: (key: string, error: unknown) => void } = {}): TranscodeQueue {
  interface Waiting { key: string, job: (signal: AbortSignal) => Promise<void>, priority: number, done?: () => void }
  const waiting: Waiting[] = []
  let running: string | null = null
  let controller: AbortController | null = null
  let stopped = false
  let idleWaiters: Array<() => void> = []

  const settle = () => {
    if (running === null && waiting.length === 0) {
      const callbacks = idleWaiters
      idleWaiters = []
      for (const callback of callbacks) callback()
    }
  }

  const next = async () => {
    if (running !== null) return
    const item = waiting.shift()
    if (!item) {
      settle()
      return
    }
    running = item.key
    controller = new AbortController()
    try {
      await item.job(controller.signal)
    } catch (error) {
      options.onError?.(item.key, error)
    }
    running = null
    controller = null
    item.done?.()
    if (stopped) waiting.length = 0
    await next()
  }

  return {
    enqueue(key, job, priority = 0, done) {
      if (stopped || running === key || waiting.some(item => item.key === key)) return false
      // After the last job of at least this priority, so equal ones stay in the order added.
      let at = waiting.length
      while (at > 0 && waiting[at - 1]!.priority < priority) at--
      waiting.splice(at, 0, { key, job, priority, ...(done ? { done } : {}) })
      void next()
      return true
    },
    raise(key, priority) {
      const index = waiting.findIndex(item => item.key === key)
      const item = waiting[index]
      if (!item || item.priority >= priority) return
      waiting.splice(index, 1)
      let at = waiting.length
      while (at > 0 && waiting[at - 1]!.priority < priority) at--
      waiting.splice(at, 0, { ...item, priority })
    },
    has: key => running === key || waiting.some(item => item.key === key),
    size: () => waiting.length,
    current: () => running,
    idle: () => running === null && waiting.length === 0
      ? Promise.resolve()
      : new Promise<void>(resolvePromise => idleWaiters.push(resolvePromise)),
    stop() {
      stopped = true
      waiting.length = 0
      controller?.abort()
      settle()
    },
  }
}
