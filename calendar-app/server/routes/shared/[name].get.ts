import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SHARED_FILE_NAME } from '../../sharing/files'

// Serves a shared photo at /shared/<sha256>.webp (PR W.1): the `url` of each photo in
// GET /api/shared, for the settings page's list. It is outside /api, so the PIN doesn't
// ask for it. Only a name of the right shape is ever looked up, so no path gets in. The
// name is a hash of the contents, so the file never changes and can be cached for good.
// The file is the cleaned WebP the server made, never what was uploaded.
export default defineEventHandler(async (event) => {
  const name = getRouterParam(event, 'name') ?? ''
  if (!SHARED_FILE_NAME.test(name)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: 'No such photo' })

  let bytes: Buffer
  try {
    bytes = await readFile(join(useSharedDir(), name))
  } catch {
    throw createError({ statusCode: 404, statusMessage: 'Not Found', message: 'No such photo' })
  }
  setResponseHeaders(event, {
    'Content-Type': 'image/webp',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  })
  return bytes
})
