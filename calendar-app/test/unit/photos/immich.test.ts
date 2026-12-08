import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createImmichProvider, toListing } from '../../../server/photos/immich'
import type { ImmichProviderOptions } from '../../../server/photos/immich'
import { PhotoProviderError } from '../../../server/photos/types'
import type { PhotoListing } from '../../../server/photos/types'
import { ALBUM_A, ALBUM_B, ALBUM_C, BASE, KEY, PERSON, fixture, idOf, ids, imageResponse, immich, json, jsonResponse, server, thumbnail, videoBytes, videoResponse } from './immichServer'
import type { Handler } from './immichServer'
import { tempDir } from './helpers'

// The Immich provider against answers replayed from test/fixtures/immich/. `fetch`
// is a stub (see immichServer.ts): nothing here reaches a network.

type Settings = Parameters<typeof createImmichProvider>[0]
const settings = (changes: Partial<Settings> = {}): Settings => ({
  url: BASE,
  api_key: KEY,
  mode: 'random',
  album_ids: [],
  random: { count: 200, person_ids: [] },
  videos: false,
  live_photos: 'still',
  animations: true,
  ...changes,
})

function provider(changes: Partial<Settings>, handler: Handler = server(), options: ImmichProviderOptions = {}) {
  const stub = immich(handler)
  const log = { info: vi.fn(), warn: vi.fn() }
  return { ...stub, log, provider: createImmichProvider(settings(changes), { fetch: stub.fetch, log, ...options }) }
}

/** What a listing says, as `name: widthxheight` for the photos that have a size. */
const brief = (listing: PhotoListing[], names: Map<string, string>) =>
  listing.map(item => `${names.get(item.providerAssetId)}${item.width ? ` ${item.width}x${item.height}` : ''}`)
const byId = new Map([...ids].map(([name, id]) => [id, name]))

const failure = async (job: Promise<unknown>) => {
  try {
    await job
  } catch (error) {
    expect(error).toBeInstanceOf(PhotoProviderError)
    return error as PhotoProviderError
  }
  throw new Error('expected a PhotoProviderError')
}

describe('albums mode', () => {
  it('lists the images of an album, following nextPage until there is none', async () => {
    const { provider: immichProvider, calls } = provider({ mode: 'albums', album_ids: [ALBUM_A] })

    const listing = await immichProvider.list()

    expect(immichProvider.id).toBe('immich')
    expect(calls.map(call => [call.method, call.url.pathname])).toEqual([['POST', '/api/search/metadata'], ['POST', '/api/search/metadata']])
    expect(calls.map(call => call.body)).toEqual([
      { albumIds: [ALBUM_A], type: 'IMAGE', page: 1, size: 1000, withExif: true, withPeople: true },
      { albumIds: [ALBUM_A], type: 'IMAGE', page: 2, size: 1000, withExif: true, withPeople: true },
    ])
    // The video is left out; the selfie is stored on its side (orientation 6), so its size is turned.
    expect(brief(listing, byId)).toEqual(['beach 4032x3024', 'picnic 4032x3024', 'castle 6000x4000', 'kite 4000x3000', 'selfie 3024x4032'])
  })

  it('reads every album and lists a photo that is in two of them once', async () => {
    const { provider: immichProvider, calls } = provider({ mode: 'albums', album_ids: [ALBUM_A, ALBUM_B] })

    const listing = await immichProvider.list()

    expect(calls.map(call => call.body.albumIds[0])).toEqual([ALBUM_A, ALBUM_A, ALBUM_B])
    const names = brief(listing, byId).map(line => line.split(' ')[0])
    expect(names).toEqual(['beach', 'picnic', 'castle', 'kite', 'selfie', 'lighthouse', 'sideways'])
    expect(new Set(listing.map(item => item.providerAssetId)).size).toBe(listing.length)
  })

  it('leaves out videos, photos in the bin and archived photos (either way Immich says it)', async () => {
    const { provider: immichProvider } = provider({ mode: 'albums', album_ids: [ALBUM_B] })

    const names = (await immichProvider.list()).map(item => byId.get(item.providerAssetId))

    expect(names).toEqual(['picnic', 'lighthouse', 'sideways'])
  })

  it('turns the size of a photo saved on its side, whichever way, and gives the date taken', async () => {
    const { provider: immichProvider } = provider({ mode: 'albums', album_ids: [ALBUM_B] })

    const listing = await immichProvider.list()

    // Orientation 8 (a quarter turn the other way) swaps too; the lighthouse is upright and is not swapped.
    expect(listing.find(item => item.providerAssetId === idOf('sideways'))).toMatchObject({ width: 3000, height: 4000 })
    expect(listing.find(item => item.providerAssetId === idOf('lighthouse'))).toMatchObject({ width: 5472, height: 3648, takenAt: new Date('2020-09-05T07:30:00.000Z') })
  })

  it('stops with an error if the paging never moves on', async () => {
    const stuck = jsonResponse({ assets: { items: [], nextPage: '1' } })
    const { provider: immichProvider, calls } = provider({ mode: 'albums', album_ids: [ALBUM_A] }, () => stuck.clone())

    const error = await failure(immichProvider.list())

    expect(error.message).toContain('not understood')
    expect(calls).toHaveLength(1)
  })

  it('fails the whole listing if one album fails, so the pool is not cut down', async () => {
    const { provider: immichProvider } = provider({ mode: 'albums', album_ids: [ALBUM_A, ALBUM_B] }, call => call.body.albumIds[0] === ALBUM_B ? new Response(null, { status: 400 }) : server()(call))

    const error = await failure(immichProvider.list())

    expect(error.message).toContain('HTTP 400')
  })
})

describe('random mode', () => {
  it('asks for a random pick of images with the defaults, and lists them with what is known of their size and date', async () => {
    const { provider: immichProvider, calls } = provider({ mode: 'random' })

    const listing = await immichProvider.list()

    expect(calls).toHaveLength(1)
    expect(calls[0]!.method).toBe('POST')
    expect(calls[0]!.url.pathname).toBe('/api/search/random')
    expect(calls[0]!.body).toEqual({ size: 200, type: 'IMAGE', withExif: true, withPeople: true })
    // `snow` is stored 3000x2000 on its side; `no-exif` has no size, so none is given.
    expect(brief(listing, byId)).toEqual(['garden 4032x3024', 'harbour 5000x2800', 'snow 2000x3000', 'no-exif', 'no-date 4032x3024', 'old-bike 4032x3024'])
    expect(listing.find(item => item.providerAssetId === idOf('garden'))!.takenAt).toEqual(new Date('2024-07-04T11:11:11.000Z'))
    // Without dateTimeOriginal the date falls back to localDateTime; with no EXIF at all, too.
    expect(listing.find(item => item.providerAssetId === idOf('no-date'))!.takenAt).toEqual(new Date('2017-03-03T03:03:03.000Z'))
    expect(listing.find(item => item.providerAssetId === idOf('no-exif'))!.takenAt).toEqual(new Date('2024-06-01T10:00:00.000Z'))
  })

  it('sends the count and the person and date filters in the body', async () => {
    const { provider: immichProvider, calls } = provider({
      mode: 'random',
      random: { count: 50, person_ids: [PERSON], taken_after: '2023-01-01T00:00:00.000Z', taken_before: '2023-12-31T23:59:59.999Z' },
    })

    await immichProvider.list()

    expect(calls[0]!.body).toEqual({
      size: 50,
      type: 'IMAGE',
      withExif: true,
      withPeople: true,
      personIds: [PERSON],
      takenAfter: '2023-01-01T00:00:00.000Z',
      takenBefore: '2023-12-31T23:59:59.999Z',
    })
  })

  it('is a new batch at every listing, but keeps the photos it has fetched, up to a limit', async () => {
    const batches = [
      [{ ...(json('search-random.json') as any[])[0] }, { ...(json('search-random.json') as any[])[1] }], // eslint-disable-line @typescript-eslint/no-explicit-any
      [{ ...(json('search-random.json') as any[])[2] }], // eslint-disable-line @typescript-eslint/no-explicit-any
    ]
    let batch = 0
    const { provider: immichProvider } = provider({ mode: 'random' }, call => call.url.pathname === '/api/search/random' ? jsonResponse(batches[batch++]) : imageResponse())

    const first = await immichProvider.list()
    await immichProvider.fetch(idOf('harbour'))
    const second = await immichProvider.list()

    expect(first.map(item => byId.get(item.providerAssetId))).toEqual(['garden', 'harbour'])
    // The new batch, then the photo that was fetched; `garden` was never shown, so it goes.
    expect(second.map(item => byId.get(item.providerAssetId))).toEqual(['snow', 'harbour'])
  })

  it('keeps no more than 100 shown photos', async () => {
    const many = Array.from({ length: 130 }, (_, index) => ({
      ...(json('search-random.json') as any[])[0], // eslint-disable-line @typescript-eslint/no-explicit-any
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    }))
    let empty = false
    const { provider: immichProvider } = provider({ mode: 'random' }, call => call.url.pathname === '/api/search/random' ? jsonResponse(empty ? [] : many) : imageResponse())

    await immichProvider.list()
    for (const photo of many) await immichProvider.fetch(photo.id)
    empty = true
    const kept = await immichProvider.list()

    expect(kept).toHaveLength(100)
    // The most recently shown stay.
    expect(kept.map(item => item.providerAssetId)).toEqual(many.slice(30).map(photo => photo.id))
  })

  it('drops a photo from the pool once Immich says it is gone', async () => {
    let gone = false
    const { provider: immichProvider } = provider({ mode: 'random' }, (call) => {
      if (call.url.pathname === '/api/search/random') return jsonResponse([(json('search-random.json') as any[])[0]]) // eslint-disable-line @typescript-eslint/no-explicit-any
      return gone ? new Response(null, { status: 404 }) : imageResponse()
    })
    await immichProvider.list()
    await immichProvider.fetch(idOf('garden'))
    gone = true

    const error = await failure(immichProvider.fetch(idOf('garden')))

    expect(error.message).toBe('That photo is no longer in Immich (HTTP 404)')
  })
})

describe('memories mode', () => {
  it('asks for the memories for now, and lists the images in them once', async () => {
    const { provider: immichProvider, calls } = provider({ mode: 'memories' }, server(), { now: () => new Date('2026-10-31T09:30:00.000Z') })

    const listing = await immichProvider.list()

    expect(calls).toHaveLength(1)
    expect(calls[0]!.method).toBe('GET')
    expect(calls[0]!.url.pathname).toBe('/api/memories')
    expect(calls[0]!.url.searchParams.get('for')).toBe('2026-10-31T09:30:00.000Z')
    expect(calls[0]!.init.body).toBeUndefined()
    // `pumpkins` is in both memories, and the video is left out.
    expect(brief(listing, byId)).toEqual(['pumpkins 4032x3024', 'costumes 3000x4000', 'bonfire 4032x3024'])
  })

  it('falls back to a random pick when there are no memories today, and says so once', async () => {
    const { provider: immichProvider, calls, log } = provider({ mode: 'memories' }, server({ memories: json('memories-empty.json') }))

    const first = await immichProvider.list()
    await immichProvider.list()

    expect(calls.map(call => call.url.pathname)).toEqual(['/api/memories', '/api/search/random', '/api/memories', '/api/search/random'])
    expect(calls[1]!.body).toEqual({ size: 200, type: 'IMAGE', withExif: true, withPeople: true })
    expect(first).toHaveLength(6)
    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.info.mock.calls[0]![0]).toContain('no memories today')
  })

  it('falls back when the memories hold only videos, and goes back to memories when they come', async () => {
    let memories: unknown = [{ ...(json('memories.json') as any[])[0], assets: [(json('memories.json') as any[])[0].assets[2]] }] // eslint-disable-line @typescript-eslint/no-explicit-any
    const { provider: immichProvider, log } = provider({ mode: 'memories' }, call => server({ memories })(call))

    expect(await immichProvider.list()).toHaveLength(6)
    memories = json('memories.json')
    expect(await immichProvider.list()).toHaveLength(3)

    expect(log.info.mock.calls.map(args => args[0])).toEqual([
      '[photos] immich: no memories today, so random photos are shown instead',
      '[photos] immich: there are memories again',
    ])
  })

  it('applies the random filters to the fallback', async () => {
    const { provider: immichProvider, calls } = provider(
      { mode: 'memories', random: { count: 10, person_ids: [PERSON] } },
      server({ memories: [] }),
    )

    await immichProvider.list()

    expect(calls[1]!.body).toEqual({ size: 10, type: 'IMAGE', withExif: true, withPeople: true, personIds: [PERSON] })
  })

  it('does not fall back when Immich cannot be reached', async () => {
    const { provider: immichProvider, calls } = provider({ mode: 'memories' }, () => new Response(null, { status: 503 }))

    await failure(immichProvider.list())

    expect(calls).toHaveLength(1)
  })
})

describe('the asset mapping', () => {
  const base = { id: '3f1c5a0e-3b7d-4c1a-9e57-6a1d2b8c4f90', type: 'IMAGE' }

  it('prefers the EXIF date, then the local date, then the date the file was created', () => {
    const all = { ...base, localDateTime: '2020-01-02T00:00:00Z', fileCreatedAt: '2020-01-03T00:00:00Z', exifInfo: { dateTimeOriginal: '2020-01-01T00:00:00Z' } }

    expect(toListing(all)!.takenAt).toEqual(new Date('2020-01-01T00:00:00Z'))
    expect(toListing({ ...all, exifInfo: undefined })!.takenAt).toEqual(new Date('2020-01-02T00:00:00Z'))
    expect(toListing({ ...all, exifInfo: undefined, localDateTime: undefined })!.takenAt).toEqual(new Date('2020-01-03T00:00:00Z'))
    expect(toListing({ ...all, exifInfo: { dateTimeOriginal: 'not a date' }, localDateTime: null })!.takenAt).toEqual(new Date('2020-01-03T00:00:00Z'))
    expect(toListing(base)!.takenAt).toBeNull()
  })

  it('turns the size for orientations 5 to 8, as text or a number, and not for the others', () => {
    const sized = (orientation: string | number | null | undefined) => toListing({ ...base, exifInfo: { exifImageWidth: 400, exifImageHeight: 300, orientation } })!
    for (const turned of ['5', '6', '7', '8', 5, 6, 7, 8]) expect(sized(turned), String(turned)).toMatchObject({ width: 300, height: 400 })
    for (const upright of ['1', '2', '3', '4', 1, 4, null, undefined, 'Rotate 90 CW']) expect(sized(upright), String(upright)).toMatchObject({ width: 400, height: 300 })
  })

  it('gives no size when EXIF has none, or a nonsense one', () => {
    expect(toListing(base)).not.toHaveProperty('width')
    expect(toListing({ ...base, exifInfo: { exifImageWidth: 0, exifImageHeight: 300 } })).not.toHaveProperty('width')
    expect(toListing({ ...base, exifInfo: { exifImageWidth: 400, exifImageHeight: null } })).not.toHaveProperty('height')
  })

  describe('details', () => {
    const asset = {
      ...base,
      originalFileName: 'IMG_0042.jpg',
      people: [{ name: 'Ada' }, { name: '' }, { name: '  Grace  ' }, { name: 'Ada' }, {}],
      exifInfo: { city: 'Keswick', state: 'Cumbria', country: 'United Kingdom', description: 'Sunrise   over\nthe lake', make: 'FUJIFILM', model: 'X-T5', lensModel: 'XF16-55mm' },
    }

    it('says where, what, with what and who, and links to the photo in Immich', () => {
      expect(toListing(asset, 'https://photos.example.com')!.details).toEqual({
        description: 'Sunrise over the lake',
        location: 'Keswick, Cumbria, United Kingdom',
        camera: 'FUJIFILM X-T5 · XF16-55mm',
        file_name: 'IMG_0042.jpg',
        people: ['Ada', 'Grace'],
        source_url: `https://photos.example.com/photos/${base.id}`,
      })
    })

    it('keeps a path of the address in the link, and drops a trailing slash', () => {
      expect(toListing(base, 'http://nas.local:2283/immich/')!.details).toEqual({ source_url: `http://nas.local:2283/immich/photos/${base.id}` })
    })

    it('gives no link when the address carries credentials, is not valid, or is not given', () => {
      expect(toListing(base, 'https://user:secret@photos.example.com')!.details).toBeNull()
      expect(toListing(base, 'https://user@photos.example.com')!.details).toBeNull()
      expect(toListing(base, 'not an address')!.details).toBeNull()
      expect(toListing(base)!.details).toBeNull()
    })

    it('does not repeat the make when the model starts with it, and copes with one of them missing', () => {
      const camera = (exifInfo: Record<string, unknown>) => toListing({ ...base, exifInfo })!.details?.camera
      expect(camera({ make: 'Canon', model: 'Canon EOS R5' })).toBe('Canon EOS R5')
      expect(camera({ make: 'Apple', model: 'iPhone 15', lensModel: 'iPhone 15 back camera' })).toBe('Apple iPhone 15 · iPhone 15 back camera')
      expect(camera({ make: 'Apple' })).toBe('Apple')
      expect(camera({ model: 'X100V' })).toBe('X100V')
      expect(camera({ lensModel: 'XF35mm' })).toBe('XF35mm')
    })

    it('joins only the parts of the place that are there', () => {
      expect(toListing({ ...base, exifInfo: { country: 'Norway', city: '  ' } })!.details?.location).toBe('Norway')
    })

    it('leaves out what is missing, odd or the wrong type, and cleans and caps text', () => {
      expect(toListing({ ...base, exifInfo: { description: '   ', city: null } })!.details).toBeNull()
      const long = toListing({ ...base, exifInfo: { description: `a\u0000b ${'x'.repeat(500)}` } })!.details!.description!
      expect(long.startsWith('a b x')).toBe(true)
      expect(long).toHaveLength(300)
    })

    it('does not skip an asset whose extra fields are not what was expected', async () => {
      const odd = { ...base, originalFileName: 42, people: 'nobody', exifInfo: { city: 7, make: {}, model: [], description: false } }
      const { provider: immichProvider } = provider({ mode: 'random' }, server({ random: [odd] }))

      const listing = await immichProvider.list()

      expect(listing).toHaveLength(1)
      // Only the link, which needs none of the odd fields.
      expect(listing[0]!.details).toEqual({ source_url: `${BASE}/photos/${base.id}` })
    })

    it('lists the details with the link to the configured address, over the provider', async () => {
      const { provider: immichProvider } = provider({ mode: 'random' }, server({ random: [asset] }))

      expect((await immichProvider.list())[0]!.details).toMatchObject({ location: 'Keswick, Cumbria, United Kingdom', source_url: `${BASE}/photos/${base.id}` })
    })
  })

  it('skips what is not a photo to show', () => {
    expect(toListing({ ...base, type: 'VIDEO' })).toBeNull()
    expect(toListing({ ...base, type: 'AUDIO' })).toBeNull()
    expect(toListing({ ...base, isTrashed: true })).toBeNull()
    expect(toListing({ ...base, isArchived: true })).toBeNull()
    expect(toListing({ ...base, visibility: 'archive' })).toBeNull()
    expect(toListing({ ...base, visibility: 'hidden' })).toBeNull()
    expect(toListing({ ...base, visibility: 'timeline' })).not.toBeNull()
    // An id that couldn't go in an address is never listed.
    expect(toListing({ ...base, id: '../etc/passwd' })).toBeNull()
  })

  it('skips an item that is not shaped like an asset instead of failing the listing', async () => {
    const { provider: immichProvider } = provider({ mode: 'random' }, server({ random: [null, 'text', { id: 5 }, { id: base.id }, { ...base, exifInfo: 'odd' }] }))

    const listing = await immichProvider.list()

    expect(listing.map(item => item.providerAssetId)).toEqual([base.id])
  })
})

describe('the address', () => {
  it('puts every call under <url>/api, whether or not the address ends in a slash or has a path', async () => {
    for (const [url, prefix] of [[BASE, ''], [`${BASE}/`, ''], [`${BASE}/immich`, '/immich'], [`${BASE}/immich//`, '/immich'], [`${BASE}/?token=1#top`, '']] as const) {
      const { provider: immichProvider, calls } = provider({ mode: 'memories', url }, (call) => {
        if (call.url.pathname === `${prefix}/api/memories`) return jsonResponse(json('memories.json'))
        if (call.url.pathname === `${prefix}/api/search/random`) return jsonResponse([])
        return imageResponse()
      })

      await immichProvider.list()
      await immichProvider.fetch(idOf('pumpkins'))

      expect(calls.map(call => call.url.origin + call.url.pathname), url).toEqual([
        `${BASE}${prefix}/api/memories`,
        `${BASE}${prefix}/api/assets/${idOf('pumpkins')}/thumbnail`,
      ])
      // Nothing from the configured address' own query goes on.
      expect(calls[1]!.url.search).toBe('?size=preview')
    }
  })

  it('is an error, without the address, if it is not a URL at all', async () => {
    const { provider: immichProvider } = provider({ url: 'not a url' })

    const error = await failure(immichProvider.list())

    expect(error.message).toBe('The Immich address is not valid')
  })
})

describe('fetch', () => {
  const id = () => idOf('beach')

  it('asks for the preview thumbnail, never the original, and answers its bytes', async () => {
    const { provider: immichProvider, calls } = provider({ mode: 'albums', album_ids: [ALBUM_A] })

    const bytes = await immichProvider.fetch(id())

    expect(bytes.equals(thumbnail())).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.method).toBe('GET')
    expect(calls[0]!.url.pathname).toBe(`/api/assets/${id()}/thumbnail`)
    expect(calls[0]!.url.search).toBe('?size=preview')
    expect(calls.some(call => call.url.pathname.endsWith('/original'))).toBe(false)
  })

  it('sends only valid ids, so nothing can add a path or a query to the address', async () => {
    const { provider: immichProvider, calls } = provider({})
    const bad = ['', 'beach', '../../api/users/me', `${id()}/original`, `${id()}?size=fullsize`, `${id()}#x`, `${id()}\n`, `${id()} `, ` ${id()}`, '%2e%2e', id().slice(1), `${id()}0`, 'g'.repeat(36), id().replaceAll('-', '')]

    for (const value of bad) {
      const error = await failure(immichProvider.fetch(value))
      expect(error.message, JSON.stringify(value)).toBe('That is not a photo in Immich')
    }

    expect(calls).toHaveLength(0)
  })

  it('accepts a UUID in capitals', async () => {
    const { provider: immichProvider, calls } = provider({})

    await immichProvider.fetch(id().toUpperCase())

    expect(calls[0]!.url.pathname).toBe(`/api/assets/${id()}/thumbnail`)
  })

  it('is an error if Immich answers with something that is not an image', async () => {
    const { provider: immichProvider } = provider({}, () => new Response('<html>login</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }))

    expect((await failure(immichProvider.fetch(id()))).message).toBe('Immich did not send an image')
  })

  it('is an error if the image is empty or too large', async () => {
    const empty = provider({}, () => new Response(new Uint8Array(0), { headers: { 'Content-Type': 'image/jpeg' } }))
    expect((await failure(empty.provider.fetch(id()))).message).toBe('Immich did not send an image')

    const large = provider({}, () => new Response('x', { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(64 * 1024 * 1024) } }))
    expect((await failure(large.provider.fetch(id()))).message).toContain('more than 32 MB')
  })
})

describe('what is sent', () => {
  it('puts the API key in the x-api-key header of every kind of call, and asks for JSON or an image', async () => {
    const { provider: albums, calls } = provider({ mode: 'albums', album_ids: [ALBUM_A] })
    await albums.list()
    await albums.fetch(idOf('beach'))
    const random = provider({ mode: 'random' })
    await random.provider.list()
    const memories = provider({ mode: 'memories' })
    await memories.provider.list()

    const all = [...calls, ...random.calls, ...memories.calls]
    expect(all.length).toBeGreaterThan(4)
    for (const call of all) {
      expect(call.headers['x-api-key'], call.url.pathname).toBe(KEY)
      expect(call.headers.Accept, call.url.pathname).toBe(call.url.pathname.endsWith('/thumbnail') ? 'image/*' : 'application/json')
      // Not in the address, and no other kind of credential.
      expect(call.url.href).not.toContain(KEY)
      expect(call.headers).not.toHaveProperty('Authorization')
    }
    expect(all.filter(call => call.method === 'POST').every(call => call.headers['Content-Type'] === 'application/json')).toBe(true)
  })

  it('has a timeout on every request, and does not follow redirects with the key', async () => {
    const { provider: immichProvider, calls } = provider({ mode: 'albums', album_ids: [ALBUM_A] })
    await immichProvider.list()
    await immichProvider.fetch(idOf('beach'))

    for (const call of calls) {
      expect(call.init.signal, call.url.pathname).toBeInstanceOf(AbortSignal)
      expect(call.init.redirect).toBe('manual')
    }
  })
})

describe('errors', () => {
  const secrets = (error: PhotoProviderError) => {
    // Nothing that could identify the server, the request or the key; and nothing kept as a cause.
    expect(error.message).not.toContain(KEY)
    expect(error.message).not.toContain('immich.example.test')
    expect(error.message).not.toContain('2283')
    expect(error.message).not.toContain('http')
    expect(error.message).not.toContain('?')
    expect(error.cause).toBeUndefined()
    expect(error.provider).toBe('immich')
  }

  const both = (handler: Handler, options: ImmichProviderOptions = {}) => {
    const { provider: immichProvider } = provider({ mode: 'random' }, handler, options)
    return [() => immichProvider.list(), () => immichProvider.fetch(idOf('beach'))] as const
  }

  it.each([401, 403])('says the API key was refused for a %i, when listing and when fetching', async (status) => {
    for (const run of both(() => new Response(JSON.stringify({ message: `bad key ${KEY}` }), { status }))) {
      const error = await failure(run())
      expect(error.message).toBe(`Immich refused the API key (HTTP ${status})`)
      secrets(error)
    }
  })

  it.each([500, 502, 503])('says Immich could not be reached for a %i', async (status) => {
    for (const run of both(() => new Response('upstream said http://10.0.0.5:2283/api?key=abc', { status }))) {
      const error = await failure(run())
      expect(error.message).toBe(`Immich could not be reached: it answered with an error (HTTP ${status})`)
      secrets(error)
    }
  })

  it('says Immich could not be reached when the connection fails, without the address or the key in the message', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error(`connect ECONNREFUSED 10.0.0.5:2283 for ${BASE}/api/search/random?key=${KEY}`), { code: 'ECONNREFUSED' }),
    })
    for (const run of both(() => { throw refused })) {
      const error = await failure(run())
      expect(error.message).toBe('Immich could not be reached (ECONNREFUSED)')
      secrets(error)
    }
    const unknown = both(() => { throw new Error(`boom ${KEY}`) })
    expect((await failure(unknown[0]())).message).toBe('Immich could not be reached')
  })

  it('times out, with the signal the request was given, in the listing and in the thumbnail', async () => {
    const hang: Handler = call => new Promise((_resolve, reject) => {
      call.init.signal!.addEventListener('abort', () => reject(call.init.signal!.reason))
    })
    for (const run of both(hang, { timeoutMs: 20 })) {
      const error = await failure(run())
      expect(error.message).toBe('Immich could not be reached (no answer within 0.02 s)')
      secrets(error)
    }
  })

  it('times out while the body is coming, too', async () => {
    const stalled: Handler = call => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('['))
        call.init.signal!.addEventListener('abort', () => controller.error(call.init.signal!.reason))
      },
    }), { headers: { 'Content-Type': 'application/json' } })
    const { provider: immichProvider } = provider({ mode: 'random' }, stalled, { timeoutMs: 20 })

    const error = await failure(immichProvider.list())

    expect(error.message).toContain('no answer within')
  })

  it('explains the other statuses without echoing anything', async () => {
    const say = async (status: number, run: 0 | 1) => (await failure(both(() => new Response(null, { status }))[run]())).message
    expect(await say(301, 0)).toContain('use the address it redirects to')
    expect(await say(307, 1)).toContain('HTTP 307')
    expect(await say(400, 0)).toContain('check photos.immich')
    expect(await say(404, 0)).toContain('check photos.immich.url')
    expect(await say(404, 1)).toBe('That photo is no longer in Immich (HTTP 404)')
    expect(await say(429, 0)).toBe('Immich answered with an unexpected status (HTTP 429)')
  })

  it('is an error if the answer is not JSON, or not a list', async () => {
    const html = both(() => new Response('<html>' + KEY + '</html>', { headers: { 'Content-Type': 'text/html' } }))
    const notJson = await failure(html[0]())
    expect(notJson.message).toBe('Immich did not answer with JSON; check photos.immich.url')
    secrets(notJson)

    const object = both(() => jsonResponse({ message: 'hello' }))
    expect((await failure(object[0]())).message).toBe('Immich answered in a form that was not understood')
  })

  it('never logs the key or the address, in any mode', async () => {
    const cases: [Partial<Settings>, Handler][] = [
      [{ mode: 'albums', album_ids: [ALBUM_A, ALBUM_B] }, server()],
      [{ mode: 'random' }, server()],
      [{ mode: 'memories' }, server({ memories: [] })],
      [{ mode: 'random' }, () => new Response(null, { status: 401 })],
    ]
    for (const [changes, handler] of cases) {
      const { provider: immichProvider, log } = provider(changes, handler)
      await immichProvider.list().catch(() => undefined)
      await immichProvider.fetch(idOf('beach')).catch(() => undefined)
      const logged = JSON.stringify([...log.info.mock.calls, ...log.warn.mock.calls])
      expect(logged).not.toContain(KEY)
      expect(logged).not.toContain('immich.example.test')
    }
  })
})

// Videos, Live Photos and GIFs (PR 4.8).
describe('videos, Live Photos and animations', () => {
  const named = (listing: PhotoListing[]) => listing.map(item => byId.get(item.providerAssetId))
  const item = (listing: PhotoListing[], name: string) => listing.find(candidate => candidate.providerAssetId === idOf(name))!
  const album = { mode: 'albums', album_ids: [ALBUM_C] } as const
  const checksum = (name: string) => (json(`asset-${name}.json`) as { checksum: string }).checksum

  describe('what is asked for', () => {
    it('asks for images only, as it always has, unless videos are wanted', async () => {
      const albums = provider({ mode: 'albums', album_ids: [ALBUM_A], live_photos: 'motion', animations: true })
      await albums.provider.list()
      const random = provider({ mode: 'random', live_photos: 'motion' })
      await random.provider.list()

      expect(albums.calls.map(call => call.body)).toEqual([
        { albumIds: [ALBUM_A], type: 'IMAGE', page: 1, size: 1000, withExif: true, withPeople: true },
        { albumIds: [ALBUM_A], type: 'IMAGE', page: 2, size: 1000, withExif: true, withPeople: true },
      ])
      expect(random.calls[0]!.body).toEqual({ size: 200, type: 'IMAGE', withExif: true, withPeople: true })
    })

    it('asks for every type, in one pass, with videos, and keeps only images and videos', async () => {
      const albums = provider({ mode: 'albums', album_ids: [ALBUM_A], videos: true })
      const listing = await albums.provider.list()
      const random = provider({ mode: 'random', videos: true })
      await random.provider.list()

      expect(albums.calls.map(call => call.body)).toEqual([
        { albumIds: [ALBUM_A], page: 1, size: 1000, withExif: true, withPeople: true },
        { albumIds: [ALBUM_A], page: 2, size: 1000, withExif: true, withPeople: true },
      ])
      expect(random.calls[0]!.body).toEqual({ size: 200, withExif: true, withPeople: true })
      expect(random.calls[0]!.body).not.toHaveProperty('type')
      expect(named(listing)).toEqual(['beach', 'picnic', 'clip', 'castle', 'kite', 'selfie'])
    })
  })

  describe('videos', () => {
    it('lists a video with its length, size, date, version and details', async () => {
      const { provider: immichProvider } = provider({ ...album, videos: true })

      const holiday = item(await immichProvider.list(), 'holiday')

      expect(holiday).toMatchObject({
        kind: 'video',
        durationMs: 65_250,
        width: 1920,
        height: 1080,
        takenAt: new Date('2024-05-01T10:00:00.000Z'),
        version: checksum('holiday'),
        details: { file_name: 'holiday.MOV', location: 'Leeds, United Kingdom', source_url: `${BASE}/photos/${idOf('holiday')}` },
      })
    })

    it('leaves out the hidden motion part of a Live Photo, the bin, the archive, audio and anything else', async () => {
      const { provider: immichProvider } = provider({ ...album, videos: true, live_photos: 'still' })

      expect(named(await immichProvider.list())).toEqual(['sunset', 'holiday', 'livephoto', 'dance', 'logo', 'zero-length'])
    })

    it('leaves out every video without the switch, and lists nothing as moving but the GIFs', async () => {
      const { provider: immichProvider } = provider({ ...album })

      const listing = await immichProvider.list()

      expect(named(listing)).toEqual(['sunset', 'livephoto', 'dance', 'logo'])
      expect(listing.map(entry => entry.kind)).toEqual([undefined, undefined, 'animation', 'animation'])
    })

    it('does not know the length of a video that has none, or one it can\'t read, rather than guessing', async () => {
      const { provider: immichProvider } = provider({ ...album, videos: true })
      expect(item(await immichProvider.list(), 'zero-length')).toMatchObject({ kind: 'video', durationMs: null })

      const asset = json('asset-holiday.json') as Parameters<typeof toListing>[0]
      const rules = { videos: true, live: 'still', animations: false } as const
      const length = (duration: string | undefined) => toListing({ ...asset, duration }, undefined, rules)!.durationMs
      expect(length('0:00:07.12000')).toBe(7120)
      expect(length('1:02:03.5')).toBe(3_723_500)
      expect(length('0:00:00.00000')).toBeNull()
      expect(length('soon')).toBeNull()
      expect(length('')).toBeNull()
      expect(length(undefined)).toBeNull()
    })

    it('lists videos from a random pick and from memories only with videos on', async () => {
      const on = provider({ mode: 'memories', videos: true })
      const off = provider({ mode: 'memories' })

      expect(named(await on.provider.list())).toContain('trick-or-treat')
      expect(named(await off.provider.list())).not.toContain('trick-or-treat')
    })

    it('has no version for a video whose checksum is missing', () => {
      const asset = json('asset-holiday.json') as Parameters<typeof toListing>[0]
      const listing = toListing({ ...asset, checksum: undefined }, undefined, { videos: true, live: 'still', animations: false })!

      expect(listing.kind).toBe('video')
      expect(listing).not.toHaveProperty('version')
    })
  })

  describe('Live Photos', () => {
    it('are photos with `still`', async () => {
      const { provider: immichProvider } = provider({ ...album, videos: true, live_photos: 'still' })

      const live = item(await immichProvider.list(), 'livephoto')

      expect(live.kind).toBeUndefined()
      expect(live).not.toHaveProperty('version')
    })

    it('are listed under the photo\'s own id as a video, with `motion`, whether or not videos are on', async () => {
      for (const videos of [false, true]) {
        const { provider: immichProvider } = provider({ ...album, videos, live_photos: 'motion' })

        const listing = await immichProvider.list()

        expect(item(listing, 'livephoto')).toMatchObject({
          providerAssetId: idOf('livephoto'),
          kind: 'video',
          durationMs: null,
          width: 4032,
          height: 3024,
          takenAt: new Date('2024-06-02T08:30:00.000Z'),
          version: `${checksum('livephoto')}:${idOf('livephoto-motion')}`,
          details: { file_name: 'livephoto.JPG', source_url: `${BASE}/photos/${idOf('livephoto')}` },
        })
        // The motion part is not an item of its own.
        expect(named(listing)).not.toContain('livephoto-motion')
      }
    })

    it('change their version when the motion part does', () => {
      const asset = json('asset-livephoto.json') as Parameters<typeof toListing>[0]
      const rules = { videos: false, live: 'motion', animations: false } as const

      expect(toListing({ ...asset, livePhotoVideoId: idOf('beach') }, undefined, rules)!.version).not.toBe(toListing(asset, undefined, rules)!.version)
      // An id that can't be fetched is no motion part at all.
      expect(toListing({ ...asset, livePhotoVideoId: '../x' }, undefined, rules)!.kind).toBeUndefined()
    })
  })

  describe('animations', () => {
    it('lists a GIF as an animation with its checksum as the version', async () => {
      const { provider: immichProvider } = provider({ ...album })

      expect(item(await immichProvider.list(), 'dance')).toMatchObject({ kind: 'animation', version: checksum('dance'), width: 480, height: 270 })
    })

    it('lists it as a photo with `animations` off', async () => {
      const { provider: immichProvider } = provider({ ...album, animations: false })

      const listing = await immichProvider.list()

      expect(item(listing, 'dance').kind).toBeUndefined()
      expect(listing.some(entry => entry.kind !== undefined)).toBe(false)
    })

    it('goes by the file name when Immich says no mime type, and does not take a JPEG for one', () => {
      const asset = json('asset-dance.json') as Parameters<typeof toListing>[0]
      const rules = { videos: false, live: 'still', animations: true } as const

      expect(toListing({ ...asset, originalMimeType: undefined }, undefined, rules)!.kind).toBe('animation')
      expect(toListing({ ...asset, originalMimeType: undefined, originalFileName: 'dance.jpg' }, undefined, rules)!.kind).toBeUndefined()
      expect(toListing({ ...asset, originalMimeType: 'image/jpeg' }, undefined, rules)!.kind).toBeUndefined()
    })

    it('shows a Live Photo in motion as the motion, not as an animation', () => {
      const asset = json('asset-dance.json') as Parameters<typeof toListing>[0]

      const listing = toListing({ ...asset, livePhotoVideoId: idOf('livephoto-motion') }, undefined, { videos: false, live: 'motion', animations: true })

      expect(listing!.kind).toBe('video')
    })
  })

  describe('fetchFile', () => {
    const files = async () => join(await tempDir(), 'source')
    const listed = async (changes: Partial<Settings> = {}, handler: Handler = server(), options: ImmichProviderOptions = {}) => {
      const made = provider({ ...album, videos: true, live_photos: 'motion', ...changes }, handler, options)
      await made.provider.list()
      made.calls.length = 0
      return made
    }

    it('downloads a video from the playback endpoint, with the key and no redirects', async () => {
      const { provider: immichProvider, calls } = await listed()
      const dest = await files()

      await immichProvider.fetchFile!(idOf('holiday'), dest)

      expect((await readFile(dest)).equals(videoBytes(idOf('holiday')))).toBe(true)
      expect(calls).toHaveLength(1)
      expect(calls[0]!.method).toBe('GET')
      expect(calls[0]!.url.pathname).toBe(`/api/assets/${idOf('holiday')}/video/playback`)
      expect(calls[0]!.headers['x-api-key']).toBe(KEY)
      expect(calls[0]!.headers.Accept).toBe('video/*')
      expect(calls[0]!.url.href).not.toContain(KEY)
      expect(calls[0]!.init.redirect).toBe('manual')
      expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal)
    })

    it('asks for the motion part of a Live Photo, not for the photo', async () => {
      const { provider: immichProvider, calls } = await listed()
      const dest = await files()

      await immichProvider.fetchFile!(idOf('livephoto'), dest)

      expect(calls.map(call => call.url.pathname)).toEqual([`/api/assets/${idOf('livephoto-motion')}/video/playback`])
      expect((await readFile(dest)).equals(videoBytes(idOf('livephoto-motion')))).toBe(true)
    })

    it('downloads the original of a GIF', async () => {
      const { provider: immichProvider, calls } = await listed()
      const dest = await files()

      await immichProvider.fetchFile!(idOf('dance'), dest)

      expect(calls.map(call => call.url.pathname)).toEqual([`/api/assets/${idOf('dance')}/original`])
      expect(calls[0]!.headers.Accept).toBe('image/*')
      expect((await readFile(dest)).equals(fixture('dance.gif'))).toBe(true)
    })

    it('finds out what an id is from Immich when it has not been listed (after a restart)', async () => {
      const video = provider({ ...album, videos: true, live_photos: 'motion' })
      const live = provider({ ...album, live_photos: 'motion' })
      const gif = provider({ ...album })

      await video.provider.fetchFile!(idOf('holiday'), await files())
      await live.provider.fetchFile!(idOf('livephoto'), await files())
      await gif.provider.fetchFile!(idOf('dance'), await files())

      expect(video.calls.map(call => call.url.pathname)).toEqual([`/api/assets/${idOf('holiday')}`, `/api/assets/${idOf('holiday')}/video/playback`])
      expect(video.calls[0]!.headers.Accept).toBe('application/json')
      expect(live.calls.map(call => call.url.pathname)).toEqual([`/api/assets/${idOf('livephoto')}`, `/api/assets/${idOf('livephoto-motion')}/video/playback`])
      expect(gif.calls.map(call => call.url.pathname)).toEqual([`/api/assets/${idOf('dance')}`, `/api/assets/${idOf('dance')}/original`])
      // Asked about once: a second download knows already.
      await video.provider.fetchFile!(idOf('holiday'), await files())
      expect(video.calls).toHaveLength(3)
    })

    it('says so when an id is not something that moves, or is not an id', async () => {
      const { provider: immichProvider, calls } = provider({ ...album, videos: false }, call => /\/assets\/[^/]+$/.test(call.url.pathname) ? jsonResponse(json('asset-holiday.json')) : server()(call))

      expect((await failure(immichProvider.fetchFile!(idOf('holiday'), await files()))).message).toBe('That is not a video or an animation in Immich')
      for (const value of ['', '../../api/users/me', `${idOf('holiday')}/original`, `${idOf('holiday')}?x=1`]) {
        expect((await failure(immichProvider.fetchFile!(value, await files()))).message).toBe('That is not a photo in Immich')
      }
      expect(calls).toHaveLength(1)
    })

    it('accepts a UUID in capitals', async () => {
      const { provider: immichProvider, calls } = await listed()

      await immichProvider.fetchFile!(idOf('holiday').toUpperCase(), await files())

      expect(calls.at(-1)!.url.pathname).toBe(`/api/assets/${idOf('holiday')}/video/playback`)
    })

    describe('turns a GIF of one frame into a photo', () => {
      it('knows it after the first download, and lists it as a photo from then on', async () => {
        const { provider: immichProvider, calls } = await listed()
        const dest = await files()

        const error = await failure(immichProvider.fetchFile!(idOf('logo'), dest))

        expect(error.message).toBe('That GIF has only one frame, so it is shown as a photo')
        expect(existsSync(dest)).toBe(false)
        const again = await failure(immichProvider.fetchFile!(idOf('logo'), dest))
        expect(again.message).toBe(error.message)
        // Not downloaded a second time.
        expect(calls.map(call => call.url.pathname)).toEqual([`/api/assets/${idOf('logo')}/original`])

        const listing = await immichProvider.list()
        expect(item(listing, 'logo').kind).toBeUndefined()
        expect(item(listing, 'logo')).not.toHaveProperty('version')
        expect(item(listing, 'dance').kind).toBe('animation')
      })

      it('is an animation again if the file changes', async () => {
        let changed = false
        const handler: Handler = (call) => {
          if (call.url.pathname === '/api/search/metadata' && call.body.albumIds[0] === ALBUM_C && changed) {
            const page = json('search-metadata-album-c.json') as { assets: { items: { id: string, checksum: string }[] } }
            return jsonResponse({ ...page, assets: { ...page.assets, items: page.assets.items.map(entry => entry.id === idOf('logo') ? { ...entry, checksum: 'bmV3' } : entry) } })
          }
          return server()(call)
        }
        const { provider: immichProvider } = await listed({}, handler)
        await failure(immichProvider.fetchFile!(idOf('logo'), await files()))
        expect(item(await immichProvider.list(), 'logo').kind).toBeUndefined()

        changed = true
        const listing = await immichProvider.list()

        expect(item(listing, 'logo')).toMatchObject({ kind: 'animation', version: 'bmV3' })
      })

      it('does not call a GIF that has frames a photo', async () => {
        const { provider: immichProvider } = await listed()

        await immichProvider.fetchFile!(idOf('dance'), await files())

        expect(item(await immichProvider.list(), 'dance').kind).toBe('animation')
      })
    })

    describe('what goes wrong', () => {
      const bad = (handler: Handler, options: ImmichProviderOptions = {}) => listed({}, call => /\/(video\/playback|original)$/.test(call.url.pathname) ? handler(call) : server()(call), options)
      const cleanly = (error: PhotoProviderError) => {
        for (const text of [KEY, 'immich.example.test', '2283', 'http', '?']) expect(error.message).not.toContain(text)
        expect(error.cause).toBeUndefined()
        expect(error.provider).toBe('immich')
      }

      it.each([401, 403])('says the key was refused for a %i', async (status) => {
        const { provider: immichProvider } = await bad(() => new Response(`bad key ${KEY}`, { status }))

        const error = await failure(immichProvider.fetchFile!(idOf('holiday'), await files()))

        expect(error.message).toBe(`Immich refused the API key (HTTP ${status})`)
        cleanly(error)
      })

      it.each([500, 503])('says Immich could not be reached for a %i', async (status) => {
        const { provider: immichProvider } = await bad(() => new Response('upstream said http://10.0.0.5:2283/api', { status }))

        const error = await failure(immichProvider.fetchFile!(idOf('holiday'), await files()))

        expect(error.message).toBe(`Immich could not be reached: it answered with an error (HTTP ${status})`)
        cleanly(error)
      })

      it('says a video that is not there any more is gone, and forgets it', async () => {
        const { provider: immichProvider } = await bad(() => new Response(null, { status: 404 }))

        const error = await failure(immichProvider.fetchFile!(idOf('holiday'), await files()))
        const gif = await failure(immichProvider.fetchFile!(idOf('dance'), await files()))

        expect(error.message).toBe('That video is no longer in Immich (HTTP 404)')
        expect(gif.message).toBe('That animation is no longer in Immich (HTTP 404)')
        cleanly(error)
      })

      it('does not follow a redirect', async () => {
        const { provider: immichProvider } = await bad(() => new Response(null, { status: 302, headers: { Location: 'http://elsewhere.test/' } }))

        const error = await failure(immichProvider.fetchFile!(idOf('holiday'), await files()))

        expect(error.message).toContain('HTTP 302')
        expect(error.message).not.toContain('elsewhere')
      })

      it('says Immich could not be reached when the connection fails, without anything from the error', async () => {
        const { provider: immichProvider } = await bad(() => { throw Object.assign(new TypeError(`fetch failed ${BASE} ${KEY}`), { cause: Object.assign(new Error(KEY), { code: 'ECONNRESET' }) }) })

        const error = await failure(immichProvider.fetchFile!(idOf('holiday'), await files()))

        expect(error.message).toBe('Immich could not be reached (ECONNRESET)')
        cleanly(error)
      })

      it('times out by its own limit, which is longer than the usual one, while the body is coming too', async () => {
        const stalled: Handler = call => new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(10))
            call.init.signal!.addEventListener('abort', () => controller.error(call.init.signal!.reason))
          },
        }), { headers: { 'Content-Type': 'video/mp4' } })
        // The usual timeout is too short to matter: the download has its own.
        const { provider: immichProvider } = await bad(stalled, { timeoutMs: 1, videoTimeoutMs: 30 })
        const dest = await files()

        const error = await failure(immichProvider.fetchFile!(idOf('holiday'), dest))

        expect(error.message).toBe('Immich could not be reached (no answer within 0.03 s)')
        expect(existsSync(dest)).toBe(false)
      })

      it('times out when there is no answer at all', async () => {
        const { provider: immichProvider } = await bad(call => new Promise((_resolve, reject) => {
          call.init.signal!.addEventListener('abort', () => reject(call.init.signal!.reason))
        }), { videoTimeoutMs: 20 })

        expect((await failure(immichProvider.fetchFile!(idOf('holiday'), await files()))).message).toBe('Immich could not be reached (no answer within 0.02 s)')
      })

      it('is an error if what comes is not a video (or, for a GIF, not an image)', async () => {
        const html = await bad(() => new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } }))
        const jpeg = await bad(() => imageResponse())
        const video = await bad(() => videoResponse('x'))

        expect((await failure(html.provider.fetchFile!(idOf('holiday'), await files()))).message).toBe('Immich did not send a video')
        expect((await failure(jpeg.provider.fetchFile!(idOf('livephoto'), await files()))).message).toBe('Immich did not send a video')
        expect((await failure(html.provider.fetchFile!(idOf('dance'), await files()))).message).toBe('Immich did not send an image')
        expect((await failure(video.provider.fetchFile!(idOf('dance'), await files()))).message).toBe('Immich did not send an image')
      })

      it('is an error if the body is empty, and leaves no file', async () => {
        const { provider: immichProvider } = await bad(() => new Response(new Uint8Array(0), { headers: { 'Content-Type': 'video/mp4' } }))
        const dest = await files()

        expect((await failure(immichProvider.fetchFile!(idOf('holiday'), dest))).message).toBe('Immich did not send a video')
        expect(existsSync(dest)).toBe(false)
      })

      it('refuses a body that says it is too large without reading it', async () => {
        const { provider: immichProvider } = await bad(() => new Response('x', { headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(3 * 1024 * 1024 * 1024) } }))
        const gif = await bad(() => new Response('x', { headers: { 'Content-Type': 'image/gif', 'Content-Length': String(65 * 1024 * 1024) } }))
        const dest = await files()

        expect((await failure(immichProvider.fetchFile!(idOf('holiday'), dest))).message).toBe('Immich sent more than 2048 MB in one answer')
        expect((await failure(gif.provider.fetchFile!(idOf('dance'), dest))).message).toBe('Immich sent more than 64 MB in one answer')
        expect(existsSync(dest)).toBe(false)
      })

      it('stops a body that grows past the limit with no length given, and removes the partial file', async () => {
        let sent = 0
        const endless: Handler = () => new Response(new ReadableStream({
          pull(controller) {
            sent += 1
            controller.enqueue(new Uint8Array(1024 * 1024))
          },
        }), { headers: { 'Content-Type': 'image/gif' } })
        const { provider: immichProvider } = await bad(endless)
        const dest = await files()

        const error = await failure(immichProvider.fetchFile!(idOf('dance'), dest))

        expect(error.message).toBe('Immich sent more than 64 MB in one answer')
        expect(existsSync(dest)).toBe(false)
        // It stopped reading soon after the limit rather than draining the stream.
        expect(sent).toBeLessThan(80)
      })

      it('removes the partial file when the connection breaks half way, without what the error said', async () => {
        const broken: Handler = () => new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(1000))
          },
          pull() {
            throw Object.assign(new Error(`socket closed to ${BASE}`), { code: 'ECONNRESET' })
          },
        }), { headers: { 'Content-Type': 'video/mp4' } })
        const { provider: immichProvider, log } = await bad(broken)
        const dest = await files()
        await writeFile(dest, 'left from before')

        const error = await failure(immichProvider.fetchFile!(idOf('holiday'), dest))

        expect(error.message).toBe('Immich could not be reached (ECONNRESET)')
        expect(existsSync(dest)).toBe(false)
        cleanly(error)
        expect(JSON.stringify([...log.info.mock.calls, ...log.warn.mock.calls])).not.toContain(KEY)
      })
    })
  })
})
