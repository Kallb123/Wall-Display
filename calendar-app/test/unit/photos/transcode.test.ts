import { execFile } from 'node:child_process'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import {
  MediaError, coverSize, createTranscodeQueue, defaultTranscoder, extractPoster, ffmpegAvailable, isAnimated,
  parseProbe, probeMedia, transcodeAnimation, transcodeVideo,
} from '../../../server/photos/transcode'
import { tempDir } from './helpers'

const exec = promisify(execFile)

/** An ffprobe frame rate such as "30/1" or "30000/1001", as a number. */
function frameRate(value: string): number {
  const [num, den = '1'] = value.split('/')
  return Number(num) / Number(den)
}
const hasFfmpeg = await ffmpegAvailable()

if (!hasFfmpeg) console.warn('[transcode.test] ffmpeg or ffprobe is not installed: the tests that run them are skipped')

/** Runs ffmpeg to make test media. */
async function ffmpeg(...args: string[]) {
  await exec('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args])
}

/** What ffprobe says of every stream, for what the module itself doesn't report. */
async function streams(file: string): Promise<Array<Record<string, unknown>>> {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', file])
  return (JSON.parse(stdout) as { streams: Array<Record<string, unknown>> }).streams
}

/** A tiny H.264 clip. `extra` are output options (rotation is set with `-display_rotation` before the input of a second pass). */
async function clip(dir: string, name: string, { size = '160x90', rate = 10, seconds = 1, audio = false }: { size?: string, rate?: number, seconds?: number, audio?: boolean } = {}) {
  const file = join(dir, name)
  await ffmpeg(
    '-f', 'lavfi', '-i', `testsrc=s=${size}:r=${rate}:d=${seconds}`,
    ...(audio ? ['-f', 'lavfi', '-i', `sine=d=${seconds}`] : []),
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', ...(audio ? ['-c:a', 'aac'] : []), file,
  )
  return file
}

/** Stored as `clip` is, with a display matrix that turns it 90 degrees when shown, as a phone's portrait clip is. */
async function rotated(dir: string, source: string, name = 'rotated.mp4') {
  const file = join(dir, name)
  await ffmpeg('-display_rotation', '90', '-i', source, '-c', 'copy', file)
  return file
}

/** Frames of flat colour, for the animations sharp writes. */
function frames(width: number, height: number, count: number): Buffer {
  return Buffer.concat(Array.from({ length: count }, (_, i) => Buffer.alloc(width * height * 3, i * 60)))
}

async function animatedGif(dir: string, name: string, count = 5, delay = 200) {
  const file = join(dir, name)
  await sharp(frames(40, 20, count), { raw: { width: 40, height: 20 * count, channels: 3, pageHeight: 20 } })
    .gif({ delay: Array(count).fill(delay), loop: 0 }).toFile(file)
  return file
}

async function animatedWebp(dir: string, name: string, count = 5, delay = 200) {
  const file = join(dir, name)
  await sharp(frames(40, 20, count), { raw: { width: 40, height: 20 * count, channels: 3, pageHeight: 20 } })
    .webp({ delay: Array(count).fill(delay), loop: 0 }).toFile(file)
  return file
}

/** An animated PNG, which sharp can't write: ffmpeg makes it. */
async function animatedApng(dir: string, name: string, seconds = 1) {
  const file = join(dir, name)
  await ffmpeg('-f', 'lavfi', '-i', `testsrc=s=64x36:r=5:d=${seconds}`, '-plays', '0', '-f', 'apng', file)
  return file
}

describe('coverSize', () => {
  it('scales a landscape clip to just cover the landscape stage and never enlarges it', () => {
    expect(coverSize(3840, 2160, 1080)).toEqual({ width: 1920, height: 1080 })
    expect(coverSize(1920, 1080, 1080)).toEqual({ width: 1920, height: 1080 })
    expect(coverSize(160, 90, 1080)).toEqual({ width: 160, height: 90 })
  })

  it('covers the stage on the side that needs more, so an ultra-wide clip is not narrower than the stage', () => {
    // 2:1 is wider than 16:9, so the height is the side that has to cover.
    expect(coverSize(3840, 1920, 1080)).toEqual({ width: 2160, height: 1080 })
    // 4:3 is narrower, so the width has to cover and the height is more than the stage's.
    expect(coverSize(2880, 2160, 1080)).toEqual({ width: 1920, height: 1440 })
  })

  it('uses the portrait stage for a portrait clip', () => {
    expect(coverSize(2160, 3840, 1080)).toEqual({ width: 1080, height: 1920 })
    expect(coverSize(1080, 1920, 1080)).toEqual({ width: 1080, height: 1920 })
    expect(coverSize(90, 160, 1080)).toEqual({ width: 90, height: 160 })
  })

  it('follows maxHeight', () => {
    expect(coverSize(1920, 1080, 720)).toEqual({ width: 1280, height: 720 })
    expect(coverSize(1080, 1920, 720)).toEqual({ width: 720, height: 1280 })
  })

  it('always gives even sides', () => {
    expect(coverSize(161, 91, 1080)).toEqual({ width: 162, height: 92 })
    const { width, height } = coverSize(1999, 1001, 720)
    expect(width % 2).toBe(0)
    expect(height % 2).toBe(0)
  })

  it('treats a square as landscape', () => {
    expect(coverSize(2000, 2000, 1080)).toEqual({ width: 1920, height: 1920 })
  })
})

describe('parseProbe', () => {
  const stream = { codec_type: 'video', width: 1920, height: 1080 }

  it('swaps the size for a clip rotated a quarter turn, by display matrix or by rotate tag', () => {
    const matrix = JSON.stringify({ format: { duration: '2.5' }, streams: [{ ...stream, side_data_list: [{ rotation: -90 }] }] })
    expect(parseProbe(matrix)).toMatchObject({ width: 1080, height: 1920, durationMs: 2500 })
    const tagged = JSON.stringify({ format: { duration: '2' }, streams: [{ ...stream, tags: { rotate: '270' } }] })
    expect(parseProbe(tagged)).toMatchObject({ width: 1080, height: 1920 })
    const half = JSON.stringify({ format: { duration: '2' }, streams: [{ ...stream, side_data_list: [{ rotation: 180 }] }] })
    expect(parseProbe(half)).toMatchObject({ width: 1920, height: 1080 })
  })

  it('reads the creation time, whatever its case', () => {
    const json = JSON.stringify({ format: { duration: '1', tags: { CREATION_TIME: '2024-05-06T07:08:09.000000Z' } }, streams: [stream] })
    expect(parseProbe(json).takenAt).toEqual(new Date('2024-05-06T07:08:09Z'))
    expect(parseProbe(JSON.stringify({ format: { duration: '1' }, streams: [stream] })).takenAt).toBeNull()
  })

  it('refuses what has no video, or is not JSON', () => {
    expect(() => parseProbe(JSON.stringify({ format: { duration: '1' }, streams: [{ codec_type: 'audio' }] }))).toThrow(MediaError)
    expect(() => parseProbe(JSON.stringify({ format: { duration: '1' }, streams: [{ ...stream, disposition: { attached_pic: 1 } }] }))).toThrow(MediaError)
    expect(() => parseProbe('nope')).toThrow(MediaError)
  })
})

describe('isAnimated', () => {
  it('is true for an animated GIF and WebP, and false for a single frame', async () => {
    const dir = await tempDir()
    expect(await isAnimated(await animatedGif(dir, 'a.gif'))).toBe(true)
    expect(await isAnimated(await animatedWebp(dir, 'a.webp'))).toBe(true)
    expect(await isAnimated(await readFile(await animatedGif(dir, 'b.gif')))).toBe(true)

    const still = join(dir, 'still.gif')
    await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } }).gif().toFile(still)
    expect(await isAnimated(still)).toBe(false)
    expect(await isAnimated(await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } }).jpeg().toBuffer())).toBe(false)
    expect(await isAnimated(await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } }).png().toBuffer())).toBe(false)
  })

  it('is false for a file that is not a picture or is missing', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'x.gif'), 'not a picture')
    expect(await isAnimated(join(dir, 'x.gif'))).toBe(false)
    expect(await isAnimated(join(dir, 'missing.png'))).toBe(false)
  })

  describe.skipIf(!hasFfmpeg)('an animated PNG (which sharp reports as one frame)', () => {
    it('is found by its acTL chunk, from a file and from a buffer', async () => {
      const dir = await tempDir()
      const file = await animatedApng(dir, 'a.png')
      expect((await sharp(file, { animated: true }).metadata()).pages ?? 1).toBe(1)
      expect(await isAnimated(file)).toBe(true)
      expect(await isAnimated(await readFile(file))).toBe(true)
    })

    it('is false for a plain PNG, even one with a large chunk before the picture', async () => {
      const dir = await tempDir()
      const file = join(dir, 'plain.png')
      await sharp({ create: { width: 30, height: 30, channels: 3, background: 'blue' } })
        .withMetadata({ exif: { IFD0: { Copyright: 'x'.repeat(5000) } } }).png().toFile(file)
      expect(await isAnimated(file)).toBe(false)
    })
  })
})

describe('createTranscodeQueue', () => {
  const gate = () => {
    let open!: () => void
    const promise = new Promise<void>((resolve) => { open = resolve })
    return { promise, open }
  }

  it('runs one job at a time in the order added, and skips a key that is already there', async () => {
    const queue = createTranscodeQueue()
    const order: string[] = []
    let active = 0
    let most = 0
    const job = (name: string, wait?: Promise<void>) => async () => {
      active++
      most = Math.max(most, active)
      await wait
      order.push(name)
      active--
    }
    const first = gate()

    expect(queue.enqueue('a', job('a', first.promise))).toBe(true)
    expect(queue.enqueue('b', job('b'))).toBe(true)
    expect(queue.enqueue('c', job('c'))).toBe(true)
    expect(queue.enqueue('b', job('b again'))).toBe(false)
    expect(queue.enqueue('a', job('a again'))).toBe(false)
    expect(queue.current()).toBe('a')
    expect(queue.size()).toBe(2)
    expect(queue.has('a')).toBe(true)
    expect(queue.has('c')).toBe(true)
    expect(queue.has('d')).toBe(false)

    first.open()
    await queue.idle()
    expect(order).toEqual(['a', 'b', 'c'])
    expect(most).toBe(1)
    expect(queue.current()).toBeNull()
    expect(queue.size()).toBe(0)
    expect(queue.has('a')).toBe(false)
    // Done keys can be queued again.
    expect(queue.enqueue('a', job('a2'))).toBe(true)
    await queue.idle()
    expect(order.at(-1)).toBe('a2')
  })

  it('puts a higher priority first but keeps equal ones in order', async () => {
    const queue = createTranscodeQueue()
    const order: string[] = []
    const first = gate()
    queue.enqueue('running', () => first.promise)
    queue.enqueue('low1', async () => { order.push('low1') })
    queue.enqueue('low2', async () => { order.push('low2') })
    queue.enqueue('high1', async () => { order.push('high1') }, 5)
    queue.enqueue('high2', async () => { order.push('high2') }, 5)
    first.open()
    await queue.idle()
    expect(order).toEqual(['high1', 'high2', 'low1', 'low2'])
  })

  it('raises a waiting job above lower ones, after the others of its new priority, and leaves a running or missing job alone', async () => {
    const queue = createTranscodeQueue()
    const order: string[] = []
    const first = gate()
    queue.enqueue('running', () => first.promise)
    for (const key of ['a', 'b', 'c']) queue.enqueue(key, async () => { order.push(key) })
    queue.enqueue('top', async () => { order.push('top') }, 5)

    queue.raise('c', 5)
    // Not higher than its own, so it stays where it is.
    queue.raise('b', 0)
    queue.raise('running', 9)
    queue.raise('nothing', 9)
    first.open()
    await queue.idle()

    expect(order).toEqual(['top', 'c', 'a', 'b'])
  })

  it('calls done once a job has ended and its key is free, but not for one dropped by stop', async () => {
    const queue = createTranscodeQueue()
    const freeWhenDone: boolean[] = []
    const dropped = vi.fn()
    const first = gate()
    queue.enqueue('a', () => first.promise, 0, () => freeWhenDone.push(!queue.has('a')))
    queue.enqueue('b', async () => {}, 0, dropped)
    queue.stop()
    first.open()
    await queue.idle()

    expect(freeWhenDone).toEqual([true])
    expect(dropped).not.toHaveBeenCalled()
  })

  it('goes on after a job fails, and says so', async () => {
    const errors: string[] = []
    const queue = createTranscodeQueue({ onError: key => errors.push(key) })
    const ran: string[] = []
    queue.enqueue('bad', async () => { throw new Error('boom') })
    queue.enqueue('good', async () => { ran.push('good') })
    await queue.idle()
    expect(errors).toEqual(['bad'])
    expect(ran).toEqual(['good'])
  })

  it('stops: drops the waiting, aborts the running one, accepts no more', async () => {
    const queue = createTranscodeQueue()
    let aborted = false
    const ran: string[] = []
    queue.enqueue('a', signal => new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => {
        aborted = true
        resolve()
      })
    }))
    queue.enqueue('b', async () => { ran.push('b') })
    queue.stop()
    await queue.idle()
    expect(aborted).toBe(true)
    expect(ran).toEqual([])
    expect(queue.enqueue('c', async () => { ran.push('c') })).toBe(false)
  })

  it('idle resolves at once when there is nothing to do', async () => {
    await createTranscodeQueue().idle()
  })
})

describe.skipIf(!hasFfmpeg)('with ffmpeg', () => {
  it('is available', async () => {
    expect(await ffmpegAvailable()).toBe(true)
    expect(defaultTranscoder.probe).toBe(probeMedia)
  })

  describe('probeMedia', () => {
    it('reports the size, the length and the number of frames', async () => {
      const dir = await tempDir()
      const info = await probeMedia(await clip(dir, 'a.mp4', { seconds: 2 }))
      expect(info).toMatchObject({ width: 160, height: 90, frames: 20 })
      expect(info.durationMs).toBeGreaterThan(1900)
      expect(info.durationMs).toBeLessThan(2100)
    })

    it('reports the upright size of a clip stored sideways with a rotation', async () => {
      const dir = await tempDir()
      const file = await rotated(dir, await clip(dir, 'land.mp4'))
      // As stored it is 160x90: this is what a naive probe would say.
      expect(await streams(file)).toMatchObject([{ width: 160, height: 90 }])
      expect(await probeMedia(file)).toMatchObject({ width: 90, height: 160 })
    })

    it('reads the creation time', async () => {
      const dir = await tempDir()
      const file = join(dir, 'dated.mp4')
      await ffmpeg('-f', 'lavfi', '-i', 'testsrc=s=64x36:r=5:d=1', '-pix_fmt', 'yuv420p', '-metadata', 'creation_time=2023-04-05T06:07:08Z', file)
      expect((await probeMedia(file)).takenAt).toEqual(new Date('2023-04-05T06:07:08Z'))
    })

    it('throws a MediaError that tells nothing of the file for one that is corrupt, empty or missing', async () => {
      const dir = await tempDir()
      const corrupt = join(dir, 'secret-name.mp4')
      await writeFile(corrupt, Buffer.from('this is not a video at all'.repeat(50)))
      const empty = join(dir, 'empty-one.mp4')
      await writeFile(empty, '')
      for (const file of [corrupt, empty, join(dir, 'gone.mp4')]) {
        const error = await probeMedia(file).catch((e: unknown) => e)
        expect(error).toBeInstanceOf(MediaError)
        expect((error as MediaError).message).not.toContain(dir)
        expect((error as MediaError).message).not.toMatch(/secret-name|empty-one|gone|Invalid data/)
      }
    })

    it('does not follow a playlist that points at another file', async () => {
      const dir = await tempDir()
      const target = join(dir, 'target.txt')
      await writeFile(target, 'secret')
      const trap = join(dir, 'trap.mp4')
      await writeFile(trap, `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile://${target}\n#EXT-X-ENDLIST\n`)
      await expect(probeMedia(trap)).rejects.toBeInstanceOf(MediaError)
    })

    it('gives up with a timeout MediaError', async () => {
      const dir = await tempDir()
      const error = await probeMedia(await clip(dir, 'a.mp4'), { timeoutMs: 1 }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(MediaError)
      expect((error as MediaError).message).toBe('took too long')
      expect((error as MediaError).code).toBe('timeout')
    })

    it('stops at an abort signal', async () => {
      const dir = await tempDir()
      const file = await clip(dir, 'a.mp4')
      const controller = new AbortController()
      controller.abort()
      await expect(probeMedia(file, { signal: controller.signal })).rejects.toMatchObject({ code: 'aborted' })
    })
  })

  describe('transcodeVideo', () => {
    it('makes H.264 High yuv420p in an MP4 with the index at the front, and no audio even if the source had some', async () => {
      const dir = await tempDir()
      const input = await clip(dir, 'in.mp4', { audio: true })
      expect((await streams(input)).map(s => s.codec_type).sort()).toEqual(['audio', 'video'])
      const output = join(dir, 'out.mp4')

      const result = await transcodeVideo(input, output, { maxHeight: 1080 })

      const out = await streams(output)
      expect(out).toHaveLength(1)
      expect(out[0]).toMatchObject({ codec_name: 'h264', profile: 'High', pix_fmt: 'yuv420p', width: 160, height: 90 })
      expect(result).toMatchObject({ width: 160, height: 90 })
      expect(result.durationMs).toBeGreaterThan(900)
      // `+faststart` puts moov before mdat.
      const head = (await readFile(output)).toString('latin1')
      expect(head.indexOf('moov')).toBeGreaterThan(-1)
      expect(head.indexOf('moov')).toBeLessThan(head.indexOf('mdat'))
    })

    it('scales down to just cover the stage, with even sides, and never up', async () => {
      const dir = await tempDir()
      const input = await clip(dir, 'in.mp4', { size: '320x180' })
      const output = join(dir, 'out.mp4')

      // maxHeight 100: the stage is 178x100, so 320x180 becomes 178x100.
      expect(await transcodeVideo(input, output, { maxHeight: 100 })).toMatchObject({ width: 178, height: 100 })
      // maxHeight 1080 would enlarge it, which is not done.
      expect(await transcodeVideo(input, output, { maxHeight: 1080 })).toMatchObject({ width: 320, height: 180 })

      // maxHeight 101 makes a stage of 180x101: the height is odd, and is made even.
      const result = await transcodeVideo(input, output, { maxHeight: 101 })
      expect(result.width % 2).toBe(0)
      expect(result.height % 2).toBe(0)
    })

    it('uses the portrait stage for a clip stored sideways with a rotation, and plays it upright', async () => {
      const dir = await tempDir()
      const input = await rotated(dir, await clip(dir, 'land.mp4', { size: '320x180' }))
      const output = join(dir, 'out.mp4')

      // Upright it is 180x320: the portrait stage at maxHeight 100 is 100x178.
      const result = await transcodeVideo(input, output, { maxHeight: 100 })

      expect(result).toMatchObject({ width: 100, height: 178 })
      // The output is stored upright: no rotation is left to apply.
      const [stream] = await streams(output)
      expect(stream).toMatchObject({ width: 100, height: 178 })
      expect(JSON.stringify(stream!.side_data_list ?? [])).not.toContain('rotation')
    })

    it('caps the frame rate at 30 and leaves a lower one alone', async () => {
      const dir = await tempDir()
      const output = join(dir, 'out.mp4')
      await transcodeVideo(await clip(dir, 'fast.mp4', { rate: 60 }), output, { maxHeight: 1080 })
      const [fast] = await streams(output)
      expect(frameRate(String(fast!.avg_frame_rate))).toBeLessThanOrEqual(30.5)
      expect(frameRate(String(fast!.avg_frame_rate))).toBeGreaterThan(25)

      await transcodeVideo(await clip(dir, 'slow.mp4', { rate: 10 }), output, { maxHeight: 1080 })
      const [slow] = await streams(output)
      expect(frameRate(String(slow!.avg_frame_rate))).toBeCloseTo(10, 0)
    })

    it('cuts a clip to maxSeconds', async () => {
      const dir = await tempDir()
      const input = await clip(dir, 'long.mp4', { seconds: 3 })
      const result = await transcodeVideo(input, join(dir, 'out.mp4'), { maxHeight: 1080, maxSeconds: 1 })
      expect(result.durationMs).toBeGreaterThan(900)
      expect(result.durationMs).toBeLessThan(1200)
    })

    it('throws a safe MediaError and leaves no output for a corrupt file', async () => {
      const dir = await tempDir()
      const input = join(dir, 'broken-input.mp4')
      await writeFile(input, Buffer.from('definitely not a video'.repeat(40)))
      const output = join(dir, 'out.mp4')
      const error = await transcodeVideo(input, output, { maxHeight: 1080 }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(MediaError)
      expect((error as MediaError).message).not.toContain(dir)
      await expect(stat(output)).rejects.toThrow()
    })

    it('removes a partial output when the encode is cut short', async () => {
      const dir = await tempDir()
      const input = await clip(dir, 'in.mp4')
      const output = join(dir, 'out.mp4')
      const info = await probeMedia(input)
      // A timeout that can't be met: the child is killed and the half-written file is deleted.
      const error = await transcodeVideo(input, output, { maxHeight: 1080, info, timeoutMs: 1 }).catch((e: unknown) => e)
      expect(error).toMatchObject({ code: 'timeout', message: 'took too long' })
      await expect(stat(output)).rejects.toThrow()
    })

    it('writes to a file whatever its extension, as the cache\'s temp files have none that ffmpeg knows', async () => {
      const dir = await tempDir()
      const output = join(dir, '.abc.tmp')
      await transcodeVideo(await clip(dir, 'in.mp4'), output, { maxHeight: 1080 })
      expect((await streams(output))[0]).toMatchObject({ codec_name: 'h264' })
    })
  })

  describe('extractPoster', () => {
    it('returns a PNG of the clip at its upright size', async () => {
      const dir = await tempDir()
      const mp4 = join(dir, 'out.mp4')
      await transcodeVideo(await rotated(dir, await clip(dir, 'land.mp4')), mp4, { maxHeight: 1080 })

      const poster = await extractPoster(mp4)

      expect(poster.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))
      expect(await sharp(poster).metadata()).toMatchObject({ format: 'png', width: 90, height: 160 })
    })

    it('takes the frame from about 10% of the way in', async () => {
      const dir = await tempDir()
      // testsrc draws a running clock, so frames at 0 s and 10% of 3 s differ.
      const mp4 = join(dir, 'a.mp4')
      await transcodeVideo(await clip(dir, 'in.mp4', { seconds: 3, size: '320x180' }), mp4, { maxHeight: 1080 })
      const early = await sharp(await extractPoster(mp4, { durationMs: 0 })).raw().toBuffer()
      const tenth = await sharp(await extractPoster(mp4)).raw().toBuffer()
      expect(tenth.equals(early)).toBe(false)
    })

    it('throws a MediaError for something that is not a clip', async () => {
      const dir = await tempDir()
      const file = join(dir, 'x.mp4')
      await writeFile(file, 'nothing')
      await expect(extractPoster(file)).rejects.toBeInstanceOf(MediaError)
    })
  })

  describe('transcodeAnimation', () => {
    it('makes an MP4 from a GIF, one that is long enough to need no repeat', async () => {
      const dir = await tempDir()
      const output = join(dir, 'out.mp4')
      const result = await transcodeAnimation(await animatedGif(dir, 'a.gif', 10, 200), output, { maxHeight: 1080 })
      expect(result).toMatchObject({ width: 40, height: 20 })
      expect(result.durationMs).toBeGreaterThan(1800)
      expect(result.durationMs).toBeLessThan(2400)
      expect((await streams(output))[0]).toMatchObject({ codec_name: 'h264', pix_fmt: 'yuv420p' })
    })

    it('repeats a GIF shorter than a second until it lasts at least two', async () => {
      const dir = await tempDir()
      const result = await transcodeAnimation(await animatedGif(dir, 'short.gif', 4, 100), join(dir, 'out.mp4'), { maxHeight: 1080 })
      expect(result.durationMs).toBeGreaterThanOrEqual(1900)
      expect(result.durationMs).toBeLessThan(3000)
    })

    it('makes an MP4 from an animated PNG, repeated when it is short', async () => {
      const dir = await tempDir()
      // An APNG carries no length in its header: it is found from its frames.
      const apng = await animatedApng(dir, 'a.png', 0.6)
      expect((await probeMedia(apng)).durationMs).toBe(600)
      const result = await transcodeAnimation(apng, join(dir, 'out.mp4'), { maxHeight: 1080 })
      expect(result).toMatchObject({ width: 64, height: 36 })
      expect(result.durationMs).toBeGreaterThanOrEqual(1900)
      expect(result.durationMs).toBeLessThan(3000)

      // One that is long enough is not repeated.
      const long = await transcodeAnimation(await animatedApng(dir, 'b.png', 1.6), join(dir, 'long.mp4'), { maxHeight: 1080 })
      expect(long.durationMs).toBeGreaterThan(1500)
      expect(long.durationMs).toBeLessThan(1800)
    })

    it('makes an MP4 from an animated WebP, which ffmpeg cannot decode itself', async () => {
      const dir = await tempDir()
      const webp = await animatedWebp(dir, 'a.webp', 10, 200)
      // The reason for the detour: ffmpeg cannot read it.
      await expect(ffmpeg('-i', webp, join(dir, 'direct.mp4'))).rejects.toThrow()

      const output = join(dir, 'out.mp4')
      const result = await transcodeAnimation(webp, output, { maxHeight: 1080, workDir: dir })

      expect(result).toMatchObject({ width: 40, height: 20 })
      expect(result.durationMs).toBeGreaterThan(1800)
      expect(result.durationMs).toBeLessThan(2400)
      // The frames are removed afterwards.
      expect((await readdir(dir)).filter(name => name.startsWith('.frames-'))).toEqual([])
    })

    it('repeats a short WebP, and cuts a long one to maxSeconds', async () => {
      const dir = await tempDir()
      const short = await transcodeAnimation(await animatedWebp(dir, 's.webp', 4, 100), join(dir, 's.mp4'), { maxHeight: 1080 })
      expect(short.durationMs).toBeGreaterThanOrEqual(1900)

      const long = await transcodeAnimation(await animatedWebp(dir, 'l.webp', 30, 200), join(dir, 'l.mp4'), { maxHeight: 1080, maxSeconds: 2 })
      expect(long.durationMs).toBeLessThan(2400)
      expect(long.durationMs).toBeGreaterThan(1800)
    })

    it('scales an animation down to the stage', async () => {
      const dir = await tempDir()
      const gif = join(dir, 'big.gif')
      await sharp(frames(400, 300, 4), { raw: { width: 400, height: 300 * 4, channels: 3, pageHeight: 300 } }).gif({ delay: [300, 300, 300, 300] }).toFile(gif)
      // 4:3 at maxHeight 90: the stage is 160x90, covering it takes 160x120.
      expect(await transcodeAnimation(gif, join(dir, 'out.mp4'), { maxHeight: 90 })).toMatchObject({ width: 160, height: 120 })
    })

    it('throws a MediaError for a file that is not an animation', async () => {
      const dir = await tempDir()
      const file = join(dir, 'x.gif')
      await writeFile(file, 'GIF89a but not really')
      await expect(transcodeAnimation(file, join(dir, 'out.mp4'), { maxHeight: 1080 })).rejects.toBeInstanceOf(MediaError)
    })
  })
})
