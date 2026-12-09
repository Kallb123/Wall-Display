import type { H3Event } from 'h3'

// Reading a multipart upload within limits, for every route that takes one (the
// special day art, the shared photos). Only h3, so a test can call it with a stub event.

/** Room for the multipart framing and the part headers around the files themselves. */
export const MULTIPART_OVERHEAD = 64 * 1024

const MB = 1024 * 1024

export interface MultipartLimits {
  /** The most bytes the whole body may have (the files; the framing gets `MULTIPART_OVERHEAD` on top). */
  maxTotalBytes: number
  /** The most bytes one file may have. */
  maxFileBytes: number
  /** The most `fileField` parts. Left out: no limit, and the caller takes the ones it wants. */
  maxFiles?: number
  /** The name of the parts that hold files. Default: `file`. */
  fileField?: string
  /** What a request with more files than `maxFiles` is told. */
  tooManyFiles?: string
}

export interface MultipartUpload {
  /** The data of each `fileField` part that has a file name, in order. */
  files: Buffer[]
  /** The other parts, as text: a later part of the same name replaces an earlier one. */
  fields: Record<string, string>
}

const megabytes = (bytes: number): string => `${Math.round(bytes / MB * 10) / 10} MB`.replace(/\.0 MB$/, ' MB')

/**
 * The files and fields of a multipart upload. The size is checked against the
 * request's `Content-Length` before the body is read, so a huge upload is turned
 * away without being buffered: 411 with no length, 413 when it says it is too big.
 * Then, as the parts are read, a file over its limit, more files than allowed, or
 * more bytes in all than `maxTotalBytes` is a 413 as well. Throws h3 errors with
 * a message that says the limit in MB.
 */
export async function readMultipartUpload(event: H3Event, limits: MultipartLimits): Promise<MultipartUpload> {
  const { maxTotalBytes, maxFileBytes, maxFiles, fileField = 'file' } = limits
  const length = getRequestHeader(event, 'content-length')
  if (length === undefined) throw createError({ statusCode: 411, statusMessage: 'Length Required', message: 'Content-Length is required' })
  const tooLarge = () => createError({ statusCode: 413, statusMessage: 'Payload Too Large', message: `The upload is too large, the most is ${megabytes(maxTotalBytes)}` })
  if (!/^\d+$/.test(length) || Number(length) > maxTotalBytes + MULTIPART_OVERHEAD) throw tooLarge()

  const parts = await readMultipartFormData(event)
  const files: Buffer[] = []
  const fields: Record<string, string> = {}
  let total = 0
  for (const part of parts ?? []) {
    if (part.name === fileField && part.filename !== undefined) {
      if (maxFiles !== undefined && files.length >= maxFiles) {
        throw createError({ statusCode: 413, statusMessage: 'Payload Too Large', message: limits.tooManyFiles ?? `Too many files, the most is ${maxFiles} at once` })
      }
      if (part.data.length > maxFileBytes) {
        throw createError({ statusCode: 413, statusMessage: 'Payload Too Large', message: `The file is too large, the most is ${megabytes(maxFileBytes)}` })
      }
      total += part.data.length
      if (total > maxTotalBytes) throw tooLarge()
      // Not copied: a share can be 250 MB, and h3 gives each part its own buffer.
      files.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data))
    } else if (part.name !== undefined && part.filename === undefined) {
      fields[part.name] = part.data.toString('utf8')
    }
  }
  return { files, fields }
}
