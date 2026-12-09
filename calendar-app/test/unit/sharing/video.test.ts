import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { defaultTranscoder, ffmpegAvailable } from '../../../server/photos/transcode'
import { makeWorkFolder } from '../../../server/sharing/files'
import { inspectVideo, lengthInWords, transcodeVideoUpload } from '../../../server/sharing/video'
import type { VideoDeps } from '../../../server/sharing/video'
import { tempDir } from '../photos/helpers'

// The video step on its own, with the real ffmpeg: the clips are made here in the test setup,
// and the tests are skipped with a note when ffmpeg is not installed. No media file is committed.

const exec = promisify(execFile)
const hasFfmpeg = await ffmpegAvailable()
if (!hasFfmpeg) console.warn('[video.test] ffmpeg or ffprobe is not installed: the tests that run them are skipped')

const ffmpeg = (...args: string[]) => exec('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args])

/** What ffprobe says of a file: its container's tags and every stream with its tags. */
async function probed(file: string) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file])
  return JSON.parse(stdout) as { format: { tags?: Record<string, string> }, streams: { codec_type: string, codec_name: string, pix_fmt?: string, tags?: Record<string, string> }[] }
}

/** A clip as a phone makes it: H.264 with AAC sound, a location and a creation time at the container and at the stream. */
async function phoneClip(dir: string, seconds = 1) {
  const file = join(dir, 'phone.mp4')
  await ffmpeg(
    '-f', 'lavfi', '-i', `testsrc=s=320x180:r=10:d=${seconds}`, '-f', 'lavfi', '-i', `sine=d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-metadata', 'location=+51.5074-000.1278/', '-metadata', 'location-eng=+51.5074-000.1278/', '-metadata', 'creation_time=2024-07-14T10:30:00Z',
    '-metadata:s:v', 'location=+51.5074-000.1278/', '-metadata:s:v', 'creation_time=2024-07-14T10:30:00Z', '-metadata:s:a', 'location=+51.5074-000.1278/',
    file,
  )
  return file
}

const deps = (stored: VideoDeps['stored'] = () => null, maxSeconds = 120): VideoDeps => ({
  transcoder: () => defaultTranscoder,
  runTranscode: job => job(defaultTranscoder, new AbortController().signal),
  maxHeight: () => 1080,
  maxSeconds: () => maxSeconds,
  stored,
})

async function work() {
  const dir = join(await tempDir(), 'shared')
  return { dir, folder: makeWorkFolder(dir) }
}

describe('lengthInWords', () => {
  it('says whole minutes as minutes and anything else as seconds', () => {
    expect([lengthInWords(120), lengthInWords(60), lengthInWords(90), lengthInWords(1), lengthInWords(600)]).toEqual(['2 minutes', '1 minute', '90 seconds', '1 second', '10 minutes'])
  })
})

describe.skipIf(!hasFfmpeg)('a shared video, made with ffmpeg', () => {
  it('turns a phone clip into a silent H.264 MP4 with no location tag anywhere, keeps the date taken, and cuts a WebP poster', async () => {
    const { folder } = await work()
    const source = await phoneClip(folder)
    const original = await probed(source)
    expect(JSON.stringify(original)).toContain('+51.5074')
    expect(original.streams.map(stream => stream.codec_type).sort()).toEqual(['audio', 'video'])
    const bytes = readFileSync(source)

    const inspected = await inspectVideo(bytes, folder, deps())
    const cleaned = await transcodeVideoUpload(inspected, deps())

    expect(cleaned).toMatchObject({ kind: 'video', width: 320, height: 180, orientation: 'landscape', takenAt: new Date('2024-07-14T10:30:00Z') })
    expect(cleaned.id).toMatch(/^[0-9a-f]{64}$/)
    expect(cleaned.durationMs).toBeGreaterThan(800)
    const output = await probed(cleaned.clip!)
    expect(output.streams.map(stream => [stream.codec_type, stream.codec_name, stream.pix_fmt])).toEqual([['video', 'h264', 'yuv420p']])
    expect(JSON.stringify([output.format.tags, ...output.streams.map(stream => stream.tags)])).not.toMatch(/location|51\.5074|creation_time/i)
    expect(readFileSync(cleaned.clip!).toString('latin1')).not.toContain('51.5074')

    const poster = await sharp(cleaned.poster!).metadata()
    expect([poster.format, poster.width, poster.height]).toEqual(['webp', 320, 180])
    expect(poster.exif).toBeUndefined()
    expect(cleaned.bytes).toBe(readFileSync(cleaned.clip!).length + cleaned.poster!.length)
  })

  it('refuses a video longer than the limit before it transcodes anything, in whole minutes or seconds', async () => {
    const { folder } = await work()
    const source = await phoneClip(folder, 3)
    const bytes = readFileSync(source)
    await expect(inspectVideo(bytes, folder, deps(() => null, 2))).rejects.toMatchObject({ statusCode: 413, message: 'That video is too long. The most is 2 seconds' })
    expect(existsSync(join(folder, 'clip.mp4'))).toBe(false)
  })

  it('refuses audio with no picture, even though an M4A starts like an MP4', async () => {
    const { folder } = await work()
    const audio = join(folder, 'voice.m4a')
    await ffmpeg('-f', 'lavfi', '-i', 'sine=d=1', '-c:a', 'aac', audio)
    const bytes = readFileSync(audio)
    expect(bytes.toString('latin1', 4, 8)).toBe('ftyp')

    await expect(inspectVideo(bytes, folder, deps())).rejects.toMatchObject({ statusCode: 415, message: "That file isn't a picture or a video" })
  })

  it('says no ffmpeg when there is none, without writing the file', async () => {
    const { folder } = await work()
    const none: VideoDeps = { ...deps(), transcoder: () => undefined }
    await expect(inspectVideo(Buffer.from('x'), folder, none)).rejects.toMatchObject({ statusCode: 415, message: "This wall can't take videos: ffmpeg isn't installed on its server" })
    expect(existsSync(join(folder, 'upload'))).toBe(false)
  })

  it('does not run ffmpeg at all for a video that is stored already, and answers what the row says', async () => {
    const { folder } = await work()
    const stored = { bytes: 999, width: 640, height: 360, orientation: 'landscape' as const, takenAt: null, durationMs: 7000 }
    const never: VideoDeps = { ...deps(() => stored), transcoder: () => { throw new Error('asked for ffmpeg') } }

    const inspected = await inspectVideo(Buffer.from('anything'), folder, never)
    const cleaned = await transcodeVideoUpload(inspected, never)

    expect(cleaned).toMatchObject({ kind: 'video', clip: null, poster: null, ...stored })
  })

  it('refuses a file ffmpeg cannot read as a video that cannot be read, naming no path', async () => {
    const { folder } = await work()
    const source = await phoneClip(folder)
    const bytes = readFileSync(source)
    // Cut off in the middle, so it probes but does not decode.
    const broken = Buffer.concat([bytes.subarray(0, 48), Buffer.alloc(200, 1)])
    const error = await inspectVideo(broken, folder, deps()).then(() => undefined, (caught: unknown) => caught)
    expect(error).toMatchObject({ statusCode: 415 })
    expect((error as Error).message).not.toContain(folder)
  })
})
