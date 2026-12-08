import { execFile } from 'node:child_process'
import { mkdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { createLocalProvider, resolveInside, supportedExtensions } from '../../../server/photos/local'
import { ffmpegAvailable } from '../../../server/photos/transcode'
import { PhotoProviderError } from '../../../server/photos/types'
import { tempDir } from './helpers'

const picture = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#4080c0' } })

async function folder() {
  const dir = await tempDir()
  await writeFile(join(dir, 'landscape.jpg'), await picture(160, 90).jpeg().toBuffer())
  await mkdir(join(dir, 'holiday', 'day-2'), { recursive: true })
  await writeFile(join(dir, 'holiday', 'portrait.PNG'), await picture(90, 160).png().toBuffer())
  await writeFile(join(dir, 'holiday', 'day-2', 'square.webp'), await picture(100, 100).webp().toBuffer())
  return dir
}

const quiet = () => ({ info: vi.fn(), warn: vi.fn() })

describe('the local provider', () => {
  it('lists the pictures in the folder and its sub-folders, with their sizes', async () => {
    const provider = createLocalProvider({ path: await folder(), log: quiet() })

    const listing = await provider.list()

    expect(provider.id).toBe('local')
    expect(listing.map(({ providerAssetId, width, height }) => ({ providerAssetId, width, height }))).toEqual([
      { providerAssetId: 'holiday/day-2/square.webp', width: 100, height: 100 },
      { providerAssetId: 'holiday/portrait.PNG', width: 90, height: 160 },
      { providerAssetId: 'landscape.jpg', width: 160, height: 90 },
    ])
  })

  it('leaves out hidden files and folders, other files, and pictures that can\'t be read', async () => {
    const dir = await folder()
    const log = quiet()
    await writeFile(join(dir, '.hidden.jpg'), await picture(16, 9).jpeg().toBuffer())
    await mkdir(join(dir, '.thumbnails'))
    await writeFile(join(dir, '.thumbnails', 'a.jpg'), await picture(16, 9).jpeg().toBuffer())
    await writeFile(join(dir, 'notes.txt'), 'not a photo')
    await writeFile(join(dir, 'drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
    await writeFile(join(dir, 'broken.jpg'), 'this is not a jpeg')
    await writeFile(join(dir, 'noext'), await picture(16, 9).jpeg().toBuffer())

    const ids = (await createLocalProvider({ path: dir, log }).list()).map(item => item.providerAssetId)

    expect(ids).toEqual(['holiday/day-2/square.webp', 'holiday/portrait.PNG', 'landscape.jpg'])
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toMatch(/1 file .* could not be read/)
  })

  it('does not repeat the warning about unreadable files at every listing', async () => {
    const dir = await folder()
    await writeFile(join(dir, 'broken.jpg'), 'nope')
    const log = quiet()
    const provider = createLocalProvider({ path: dir, log })

    await provider.list()
    await provider.list()

    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  it('gives a photo\'s size as it is shown, turned upright by its EXIF orientation', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'phone.jpg'), await picture(400, 200).jpeg().withMetadata({ orientation: 6 }).toBuffer())

    const [listing] = await createLocalProvider({ path: dir, log: quiet() }).list()

    expect(listing).toMatchObject({ providerAssetId: 'phone.jpg', width: 200, height: 400 })
  })

  it('reads when a photo was taken from its EXIF, and says nothing if it has no date', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'dated.jpg'), await picture(160, 90).jpeg().withExif({ IFD2: { DateTimeOriginal: '2023:05:06 07:08:09' } }).toBuffer())
    await writeFile(join(dir, 'undated.jpg'), await picture(160, 90).jpeg().toBuffer())

    const listing = await createLocalProvider({ path: dir, log: quiet() }).list()

    expect(listing.find(item => item.providerAssetId === 'dated.jpg')?.takenAt).toEqual(new Date('2023-05-06T07:08:09Z'))
    expect(listing.find(item => item.providerAssetId === 'undated.jpg')?.takenAt).toBeNull()
  })

  it('sees a new picture at the next listing, and one that has changed', async () => {
    const dir = await folder()
    const provider = createLocalProvider({ path: dir, log: quiet() })
    await provider.list()

    await writeFile(join(dir, 'new.jpg'), await picture(320, 180).jpeg().toBuffer())
    await writeFile(join(dir, 'landscape.jpg'), await picture(200, 100).jpeg().toBuffer())
    const listing = await provider.list()

    expect(listing.map(item => item.providerAssetId)).toContain('new.jpg')
    expect(listing.find(item => item.providerAssetId === 'landscape.jpg')).toMatchObject({ width: 200, height: 100 })
  })

  it('follows a link to a folder, once, even when it points back up', async () => {
    const dir = await folder()
    const outside = await tempDir()
    await writeFile(join(outside, 'elsewhere.jpg'), await picture(16, 9).jpeg().toBuffer())
    await symlink(outside, join(dir, 'album'))
    await symlink(dir, join(dir, 'holiday', 'loop'))

    const ids = (await createLocalProvider({ path: dir, log: quiet() }).list()).map(item => item.providerAssetId)

    expect(ids).toContain('album/elsewhere.jpg')
    expect(ids.filter(id => id.endsWith('landscape.jpg'))).toEqual(['landscape.jpg'])
  })

  it('fails with a provider error, naming the folder, when it is missing', async () => {
    const dir = await tempDir()
    const provider = createLocalProvider({ path: join(dir, 'not-there'), log: quiet() })

    await expect(provider.list()).rejects.toBeInstanceOf(PhotoProviderError)
    await expect(provider.list()).rejects.toThrow(/not-there was not found/)
  })

  it('fails with a provider error when the path is a file', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a-file'), 'x')

    await expect(createLocalProvider({ path: join(dir, 'a-file'), log: quiet() }).list()).rejects.toBeInstanceOf(PhotoProviderError)
  })

  it('lists an empty folder as no photos', async () => {
    expect(await createLocalProvider({ path: await tempDir(), log: quiet() }).list()).toEqual([])
  })

  describe('fetch', () => {
    it('reads a photo by its id', async () => {
      const dir = await folder()
      const provider = createLocalProvider({ path: dir, log: quiet() })

      const bytes = await provider.fetch('holiday/day-2/square.webp')

      expect(await sharp(bytes).metadata()).toMatchObject({ format: 'webp', width: 100 })
    })

    it('refuses an id that would leave the folder, and does not say what is there', async () => {
      const dir = await folder()
      await writeFile(join(dir, '..', 'secret.jpg'), 'secret').catch(() => {})
      const provider = createLocalProvider({ path: join(dir, 'holiday'), log: quiet() })

      for (const id of ['../landscape.jpg', 'day-2/../../landscape.jpg', '/etc/passwd', `${dir}/landscape.jpg`, '..', '', 'a\0b.jpg', '.hidden.jpg', 'day-2/./square.webp']) {
        await expect(provider.fetch(id), id).rejects.toThrow(/not a photo in the folder/)
      }
    })

    it('fails with a provider error when the photo has gone', async () => {
      const provider = createLocalProvider({ path: await folder(), log: quiet() })

      await expect(provider.fetch('gone.jpg')).rejects.toBeInstanceOf(PhotoProviderError)
    })
  })
})

describe('resolveInside', () => {
  const root = '/srv/photos'

  it('joins a relative path to the folder', () => {
    expect(resolveInside(root, 'a/b.jpg')).toBe('/srv/photos/a/b.jpg')
    expect(resolveInside('/srv/photos/', 'a.jpg')).toBe('/srv/photos/a.jpg')
  })

  it('refuses anything that is not a plain path inside the folder', () => {
    for (const id of ['', '..', '../x.jpg', 'a/../../x.jpg', 'a/..', '/x.jpg', '//x', 'a//b.jpg', 'a/', '.hidden', 'a/.b.jpg', 'a\\b.jpg', 'a\0b', '..%2fx']) {
      expect(resolveInside(root, id), JSON.stringify(id)).toBeNull()
    }
  })

  it('does not take a sibling folder with the same start for the folder itself', () => {
    expect(resolveInside(root, '../photos-private/x.jpg')).toBeNull()
  })
})

describe('supportedExtensions', () => {
  it('has the usual photo types and not SVG', async () => {
    const extensions = await supportedExtensions()

    for (const extension of ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.tif', '.tiff', '.avif']) expect(extensions.has(extension)).toBe(true)
    expect(extensions.has('.svg')).toBe(false)
  })
})

// Videos and animations (PR 4.6). Real clips made with ffmpeg and animated GIFs
// made with sharp, in temporary folders; nothing is kept in the repository.
const exec = promisify(execFile)
const hasFfmpeg = await ffmpegAvailable()
if (!hasFfmpeg) console.warn('[local.test] ffmpeg or ffprobe is not installed: the tests of video files are skipped')

async function makeClip(file: string, { size = '160x90', seconds = 1, created }: { size?: string, seconds?: number, created?: string } = {}) {
  await exec('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', `testsrc=s=${size}:r=10:d=${seconds}`, '-pix_fmt', 'yuv420p',
    ...(created ? ['-metadata', `creation_time=${created}`] : []), file])
}

async function makeGif(file: string, frames: number) {
  const data = Buffer.concat(Array.from({ length: frames }, (_, i) => Buffer.alloc(40 * 20 * 3, i * 60)))
  await sharp(data, { raw: { width: 40, height: 20 * frames, channels: 3, pageHeight: 20 } }).gif({ delay: Array(frames).fill(100), loop: 0 }).toFile(file)
}

describe('the local provider and animations', () => {
  it('lists a GIF with several frames as an animation, and a single-frame GIF as a photo', async () => {
    const dir = await folder()
    await makeGif(join(dir, 'moving.gif'), 4)
    await makeGif(join(dir, 'still.gif'), 1)

    const listing = await createLocalProvider({ path: dir, log: quiet() }).list()

    expect(listing.find(item => item.providerAssetId === 'moving.gif')).toMatchObject({ kind: 'animation', width: 40, height: 20 })
    const still = listing.find(item => item.providerAssetId === 'still.gif')!
    expect(still.kind).toBeUndefined()
    // The other pictures are photos, as before.
    expect(listing.filter(item => item.kind === 'animation')).toHaveLength(1)
  })

  it('lists an animation as a photo when animations are off', async () => {
    const dir = await tempDir()
    await makeGif(join(dir, 'moving.gif'), 4)

    const [listing] = await createLocalProvider({ path: dir, animations: false, log: quiet() }).list()

    expect(listing).toMatchObject({ providerAssetId: 'moving.gif', width: 40, height: 20 })
    expect(listing!.kind).toBeUndefined()
  })

  it('asks the check only about files that can have frames', async () => {
    const dir = await folder()
    const animated = vi.fn(async () => true)

    const listing = await createLocalProvider({ path: dir, animated, log: quiet() }).list()

    // `portrait.PNG` and `square.webp`, not the JPEG.
    expect(animated).toHaveBeenCalledTimes(2)
    expect(listing.find(item => item.providerAssetId === 'landscape.jpg')!.kind).toBeUndefined()
    expect(listing.find(item => item.providerAssetId === 'holiday/portrait.PNG')!.kind).toBe('animation')
  })

  it('gives every listing a version that changes with the file, and reads a file again only when it changed', async () => {
    const dir = await tempDir()
    const file = join(dir, 'a.jpg')
    await writeFile(file, await picture(160, 90).jpeg().toBuffer())
    await utimes(file, 1_700_000_000, 1_700_000_000)
    const provider = createLocalProvider({ path: dir, log: quiet() })

    const [first] = await provider.list()
    const [again] = await provider.list()
    await writeFile(file, await picture(160, 90).jpeg().toBuffer())
    await utimes(file, 1_700_000_100, 1_700_000_100)
    const [changed] = await provider.list()

    expect(first!.version).toMatch(/^\d+:1700000000000$/)
    expect(again).toBe(first)
    expect(changed!.version).toMatch(/^\d+:1700000100000$/)
  })

  it('copies a file to where the transcoder will read it, and refuses a path outside the folder', async () => {
    const dir = await folder()
    const out = await tempDir()
    const provider = createLocalProvider({ path: dir, log: quiet() })

    await provider.fetchFile!('holiday/portrait.PNG', join(out, 'copy.png'))

    expect(await readFile(join(out, 'copy.png'))).toEqual(await readFile(join(dir, 'holiday', 'portrait.PNG')))
    await expect(provider.fetchFile!('../x', join(out, 'x'))).rejects.toBeInstanceOf(PhotoProviderError)
    await expect(provider.fetchFile!('gone.jpg', join(out, 'x'))).rejects.toBeInstanceOf(PhotoProviderError)
  })
})

describe('the local provider and videos', () => {
  it('leaves video files out unless videos is on', async () => {
    const dir = await folder()
    await writeFile(join(dir, 'clip.mp4'), 'not really a video')

    const listing = await createLocalProvider({ path: dir, log: quiet() }).list()

    expect(listing.map(item => item.providerAssetId)).not.toContain('clip.mp4')
  })

  it('lists the video extensions in any case, with the probe\'s size and length, and a date from the container', async () => {
    const dir = await folder()
    for (const name of ['a.mp4', 'b.M4V', 'c.mov', 'd.webm', 'sub.txt']) await writeFile(join(dir, name), name)
    const probe = vi.fn(async () => ({ width: 1080, height: 1920, durationMs: 4200, takenAt: new Date('2023-04-05T06:07:08Z') }))

    const listing = await createLocalProvider({ path: dir, videos: true, probe, log: quiet() }).list()

    const videos = listing.filter(item => item.kind === 'video')
    expect(videos.map(item => item.providerAssetId)).toEqual(['a.mp4', 'b.M4V', 'c.mov', 'd.webm'])
    expect(videos[0]).toMatchObject({ width: 1080, height: 1920, durationMs: 4200, takenAt: new Date('2023-04-05T06:07:08Z'), details: { file_name: 'a.mp4' } })
    expect(videos[0]!.version).toMatch(/^\d+:\d+$/)
    expect(listing.map(item => item.providerAssetId)).not.toContain('sub.txt')
  })

  it('takes the date from the file when the container has none, and leaves out a video that can\'t be probed', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'good.mp4'), 'x')
    await writeFile(join(dir, 'bad.mp4'), 'y')
    await utimes(join(dir, 'good.mp4'), 1_700_000_000, 1_700_000_000)
    const probe = async (file: string) => {
      if (file.endsWith('bad.mp4')) throw new Error('unreadable')
      return { width: 160, height: 90, durationMs: 1000, takenAt: null }
    }
    const log = quiet()

    const listing = await createLocalProvider({ path: dir, videos: true, probe, log }).list()

    expect(listing).toHaveLength(1)
    expect(listing[0]).toMatchObject({ providerAssetId: 'good.mp4', takenAt: new Date(1_700_000_000_000) })
    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  it('probes a file again only when it has changed', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.mp4'), 'x')
    const probe = vi.fn(async () => ({ width: 160, height: 90, durationMs: 1000, takenAt: null }))
    const provider = createLocalProvider({ path: dir, videos: true, probe, log: quiet() })

    await provider.list()
    await provider.list()
    expect(probe).toHaveBeenCalledTimes(1)

    await writeFile(join(dir, 'a.mp4'), 'a longer file now')
    await provider.list()
    expect(probe).toHaveBeenCalledTimes(2)
  })

  describe.skipIf(!hasFfmpeg)('with real clips', () => {
    it('reads a real clip\'s size, length and creation time with ffprobe', async () => {
      const dir = await tempDir()
      await makeClip(join(dir, 'real.mp4'), { size: '160x90', seconds: 2, created: '2023-04-05T06:07:08Z' })

      const [listing] = await createLocalProvider({ path: dir, videos: true, log: quiet() }).list()

      expect(listing).toMatchObject({ providerAssetId: 'real.mp4', kind: 'video', width: 160, height: 90, takenAt: new Date('2023-04-05T06:07:08Z') })
      expect(listing!.durationMs).toBeGreaterThan(1800)
      expect(listing!.durationMs).toBeLessThan(2300)
    })

    it('leaves out a file that only claims to be a video', async () => {
      const dir = await tempDir()
      await writeFile(join(dir, 'fake.mp4'), 'this is not a video')

      expect(await createLocalProvider({ path: dir, videos: true, log: quiet() }).list()).toEqual([])
    })
  })
})
