import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { PHOTO_SOURCES } from '../../../shared/display'
import type { PhotoSource } from '../../../shared/display'
import type { PhotoRendition } from '../../../shared/photos'
import { PhotoRenderError } from '../../../server/photos/render'
import type { RenderedPhoto } from '../../../server/photos/render'
import type { Random } from '../../../server/photos/playlist'
import { MediaError } from '../../../server/photos/transcode'
import type { Transcoder } from '../../../server/photos/transcode'
import { PhotoProviderError } from '../../../server/photos/types'
import type { PhotoListing, PhotoProvider } from '../../../server/photos/types'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

/** A folder that is removed after the test. */
export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wallcal-photos-'))
  dirs.push(dir)
  return dir
}

/** A small seeded random number generator (mulberry32), so a shuffle is the same every run. */
export function seeded(seed: number): Random {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface FakeProvider {
  provider: PhotoProvider
  /** What `list()` answers: the id of each photo, and its size if the provider knows it (and its kind and length, for a clip). */
  items: Map<string, Pick<PhotoListing, 'width' | 'height' | 'kind' | 'durationMs' | 'version'> | undefined>
  /** The ids `fetch()` was asked for, in order. */
  fetched: string[]
  /** The ids `fetchFile()` was asked for, in order. */
  fetchedFiles: string[]
  listFails: boolean
  fetchFails: boolean
  listCalls: number
}

/** A provider with a pool the test edits, that can be made to fail. */
export function fakeProvider(id: string, ids: string[] = [], extra: { source?: PhotoSource, name?: string, refreshIntervalMs?: number } = {}): FakeProvider {
  const fake: FakeProvider = {
    items: new Map(ids.map(item => [item, { width: 1600, height: 900 }])),
    fetched: [],
    fetchedFiles: [],
    listFails: false,
    fetchFails: false,
    listCalls: 0,
    provider: {
      id,
      source: extra.source ?? ((PHOTO_SOURCES as readonly string[]).includes(id) ? id as PhotoSource : 'local'),
      ...(extra.name === undefined ? {} : { name: extra.name }),
      ...(extra.refreshIntervalMs === undefined ? {} : { refreshIntervalMs: extra.refreshIntervalMs }),
      async list() {
        fake.listCalls++
        if (fake.listFails) throw new PhotoProviderError(id, 'The server did not answer')
        return [...fake.items].map(([providerAssetId, size]): PhotoListing => ({ providerAssetId, ...size }))
      },
      async fetch(providerAssetId) {
        if (fake.fetchFails) throw new PhotoProviderError(id, 'The server did not answer')
        fake.fetched.push(providerAssetId)
        return Buffer.from(providerAssetId)
      },
      async fetchFile(providerAssetId, dest) {
        if (fake.fetchFails) throw new PhotoProviderError(id, 'The server did not answer')
        fake.fetchedFiles.push(providerAssetId)
        await writeFile(dest, providerAssetId)
      },
    },
  }
  return fake
}

/**
 * A render that doesn't draw anything: the "image" is the photo's id padded to
 * `bytes` (with the rendition after it, for a portrait one), so every photo is a
 * different file of a known size, and its two renditions are two files. `sizes` gives a
 * photo's true size by id (default 1600×900), and the id `bad` can't be rendered.
 */
export function fakeRender(sizes: Record<string, [number, number]> = {}, bytes = 100) {
  return async (input: Buffer, rendition: PhotoRendition = 'landscape'): Promise<RenderedPhoto> => {
    const id = input.toString()
    if (id === 'bad' || id.endsWith('/bad')) throw new PhotoRenderError('The photo can\'t be read')
    const [width, height] = sizes[id] ?? [1600, 900]
    return { data: Buffer.from((rendition === 'landscape' ? id : `${id}@${rendition}`).padEnd(bytes, '.')), width, height, orientation: height > width ? 'portrait' : 'landscape' }
  }
}

/** A log that says nothing, whose calls a test can read. */
export function quietLog() {
  return { info: () => {}, warn: () => {}, error: () => {} }
}

export interface FakeTranscoder {
  transcoder: Transcoder
  /** The ids (what the fake provider wrote into the source file) that were transcoded, in order. */
  transcoded: string[]
  /** The cached clips a poster was cut from. */
  posters: string[]
  /** The options each transcode got. */
  options: Parameters<Transcoder['transcodeVideo']>[2][]
  /** Ids that fail, with the error. */
  failing: Map<string, Error>
  /** While set, a transcode waits for it before it finishes. */
  gate?: Promise<void>
  /** The length of the output by id. Default 3000 ms. */
  lengths: Map<string, number>
  /** The upright size of the source by id. Default 1920×1080. */
  sizes: Map<string, [number, number]>
}

/** A transcoder that runs no ffmpeg: the "clip" is the text `clip of <id>`, so each item's clip is a different file. */
export function fakeTranscoder(): FakeTranscoder {
  const fake: FakeTranscoder = {
    transcoded: [],
    posters: [],
    options: [],
    failing: new Map(),
    lengths: new Map(),
    sizes: new Map(),
    transcoder: {
      probe: async (file) => {
        const [width, height] = fake.sizes.get((await readFile(file)).toString()) ?? [1920, 1080]
        return { width, height, durationMs: 5000, takenAt: null }
      },
      transcodeVideo: async (input, output, options) => make(input, output, options),
      transcodeAnimation: async (input, output, options) => make(input, output, options),
      extractPoster: async (mp4) => {
        fake.posters.push(mp4)
        return Buffer.from((await readFile(mp4)).toString().replace('clip of ', ''))
      },
    },
  }
  async function make(input: string, output: string, options: Parameters<Transcoder['transcodeVideo']>[2]) {
    const id = (await readFile(input)).toString()
    fake.transcoded.push(id)
    fake.options.push(options)
    await fake.gate
    const failure = fake.failing.get(id)
    if (failure) throw failure
    await writeFile(output, `clip of ${id}`)
    return { width: 1280, height: 720, durationMs: fake.lengths.get(id) ?? 3000 }
  }
  return fake
}

export { MediaError }
