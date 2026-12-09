import type { H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MULTIPART_OVERHEAD, readMultipartUpload } from '../../../server/utils/uploads'

// The helper uses Nitro's auto-imported h3 functions, which are globals there. Here they are
// stand-ins: what is tested is the order of the checks (the length before the body is read)
// and the limits, not h3's own parsing, which the e2e tests of the routes cover.

interface Part { name?: string, filename?: string, data: Buffer }

let headers: Record<string, string> = {}
let parts: Part[] | undefined = []
const readBody = vi.fn(async () => parts)

beforeEach(() => {
  headers = {}
  parts = []
  readBody.mockClear()
  vi.stubGlobal('getRequestHeader', (_event: unknown, name: string) => headers[name])
  vi.stubGlobal('readMultipartFormData', readBody)
  vi.stubGlobal('createError', (error: { statusCode: number, message: string }) => Object.assign(new Error(error.message), { statusCode: error.statusCode }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const MB = 1024 * 1024
const limits = { maxTotalBytes: 100 * MB, maxFileBytes: 25 * MB, maxFiles: 3 }
const file = (bytes: number, name = 'file'): Part => ({ name, filename: 'p.jpg', data: Buffer.alloc(bytes, 1) })
const read = (extra: Partial<Parameters<typeof readMultipartUpload>[1]> = {}) => readMultipartUpload({} as H3Event, { ...limits, ...extra })

describe('readMultipartUpload', () => {
  it('answers 411 with no Content-Length, without reading the body', async () => {
    await expect(read()).rejects.toMatchObject({ statusCode: 411, message: 'Content-Length is required' })
    expect(readBody).not.toHaveBeenCalled()
  })

  it('answers 413 for a length over the total plus the framing, or one that is not a number, without reading the body', async () => {
    headers['content-length'] = String(100 * MB + MULTIPART_OVERHEAD + 1)
    await expect(read()).rejects.toMatchObject({ statusCode: 413, message: 'The upload is too large, the most is 100 MB' })
    headers['content-length'] = '12abc'
    await expect(read()).rejects.toMatchObject({ statusCode: 413 })
    expect(readBody).not.toHaveBeenCalled()

    headers['content-length'] = String(100 * MB + MULTIPART_OVERHEAD)
    await expect(read()).resolves.toEqual({ files: [], fields: {} })
  })

  it('returns the files in order and the other parts as text', async () => {
    headers['content-length'] = '1000'
    parts = [file(3), { name: 'caption', data: Buffer.from('Beach day') }, file(5), { name: 'hold', data: Buffer.from('10') }, { name: 'other', filename: 'x.txt', data: Buffer.from('ignored') }]

    const upload = await read()

    expect(upload.files.map(data => data.length)).toEqual([3, 5])
    expect(upload.fields).toEqual({ caption: 'Beach day', hold: '10' })
  })

  it('takes only the parts of the file field, whatever the field is called', async () => {
    headers['content-length'] = '1000'
    parts = [file(3, 'photo'), file(4, 'file')]
    expect((await read({ fileField: 'photo' })).files.map(data => data.length)).toEqual([3])
  })

  it('answers 413 for a file over the file limit, naming it in MB', async () => {
    headers['content-length'] = '1000'
    parts = [file(25 * MB + 1)]
    await expect(read()).rejects.toMatchObject({ statusCode: 413, message: 'The file is too large, the most is 25 MB' })
    parts = [file(25 * MB)]
    await expect(read()).resolves.toMatchObject({ files: [expect.any(Buffer)] })
  })

  it('answers 413 for more files than allowed, with the message the route gives', async () => {
    headers['content-length'] = '1000'
    parts = [file(1), file(1), file(1), file(1)]
    await expect(read()).rejects.toMatchObject({ statusCode: 413, message: 'Too many files, the most is 3 at once' })
    await expect(read({ tooManyFiles: 'Too many photos, the most is 3 at once' })).rejects.toMatchObject({ message: 'Too many photos, the most is 3 at once' })
    parts = [file(1), file(1), file(1)]
    await expect(read()).resolves.toMatchObject({ files: expect.any(Array) })
  })

  it('answers 413 when the files add up to more than the total, though none is over its own limit', async () => {
    headers['content-length'] = '1000'
    parts = [file(24 * MB), file(24 * MB), file(24 * MB)]
    await expect(read({ maxTotalBytes: 60 * MB })).rejects.toMatchObject({ statusCode: 413, message: 'The upload is too large, the most is 60 MB' })
    await expect(read({ maxTotalBytes: 72 * MB })).resolves.toMatchObject({ files: expect.any(Array) })
  })

  it('does not limit the number of files when it is not asked to', async () => {
    headers['content-length'] = '1000'
    parts = Array.from({ length: 30 }, () => file(1))
    expect((await read({ maxFiles: undefined })).files).toHaveLength(30)
  })

  it('has no parts to give when the body is not multipart', async () => {
    headers['content-length'] = '10'
    parts = undefined
    expect(await read()).toEqual({ files: [], fields: {} })
  })
})
