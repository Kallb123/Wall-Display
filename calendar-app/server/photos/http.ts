import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { discard } from '../sources/http'
import { PhotoProviderError } from './types'

/**
 * The body of a response, stopping as soon as it passes the limit. `who` is how
 * the message names the service ("Immich", "Unsplash"); it is written by the
 * provider, never taken from the response.
 */
export async function readBytes(response: Response, maxBytes: number, feedId: string, who: string): Promise<Buffer> {
  const tooLarge = () => new PhotoProviderError(feedId, `${who} sent more than ${Math.round(maxBytes / (1024 * 1024))} MB in one answer`)
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await discard(response)
    throw tooLarge()
  }
  if (!response.body) return Buffer.from(await response.arrayBuffer())
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > maxBytes) throw tooLarge()
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

/**
 * The body of a response written to `dest` as it arrives, never held whole in
 * memory (a video can be a gigabyte). It stops, and removes the partial file, as
 * soon as the body passes the limit, or on any other failure, and gives back the
 * number of bytes written. `who` is written by the provider, as for `readBytes`.
 * A failure that isn't ours (a broken connection, a full disk) is thrown as it
 * came, for the caller to put into its own words.
 */
export async function writeBody(response: Response, dest: string, maxBytes: number, feedId: string, who: string): Promise<number> {
  const tooLarge = () => new PhotoProviderError(feedId, `${who} sent more than ${Math.round(maxBytes / (1024 * 1024))} MB in one answer`)
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await discard(response)
    throw tooLarge()
  }
  if (!response.body) {
    await discard(response)
    return 0
  }
  const reader = response.body.getReader()
  const file = createWriteStream(dest)
  const closed = new Promise<void>((resolve, reject) => {
    file.once('error', reject)
    file.once('close', resolve)
  })
  // Without this a failure of the file before it is waited for would be an unhandled rejection.
  closed.catch(() => undefined)
  const sink = Writable.toWeb(file).getWriter()
  let received = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > maxBytes) throw tooLarge()
      await sink.write(value)
    }
    await sink.close()
    await closed
    return received
  } catch (error) {
    await sink.abort().catch(() => undefined)
    file.destroy()
    await closed.catch(() => undefined)
    await rm(dest, { force: true })
    throw error
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
