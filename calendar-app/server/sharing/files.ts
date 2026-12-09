import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SHARED_PHOTO_ID_PATTERN } from '../../shared/display'

// The shared photos on disk: `<dir>/<sha256>.webp`, named after a hash of their
// bytes. Only a name of that shape is ever written, read or removed, so no path gets in.

/** The folder under the data directory that holds the shared photos. */
export const SHARED_DIR_NAME = 'shared'

/** The file name a shared photo's id is stored under, or null if it isn't an id. */
export function sharedFileName(id: string): string | null {
  return SHARED_PHOTO_ID_PATTERN.test(id) ? `${id}.webp` : null
}

/** Whether `name` is the file name of a shared photo: what `/shared/<name>` serves. */
export const SHARED_FILE_NAME = /^[0-9a-f]{64}\.webp$/

/**
 * Stores the bytes in `dir` (made if need be) as `<id>.webp`. Nothing happens if the
 * file is already there. It is written under a temporary name and renamed, so a crash
 * never leaves half a picture under a real name.
 */
export function writeSharedFile(dir: string, id: string, data: Buffer): void {
  const name = sharedFileName(id)
  if (!name) throw new Error('Not a shared photo id')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  if (existsSync(file)) return
  const temp = join(dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(temp, data)
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/** Removes a shared photo's file. A file already gone, or an id that isn't one, is skipped quietly. */
export function removeSharedFile(dir: string, id: string): void {
  const name = sharedFileName(id)
  if (name) rmSync(join(dir, name), { force: true })
}

/** Whether a shared photo's file is in `dir`. */
export function sharedFileExists(dir: string, id: string): boolean {
  const name = sharedFileName(id)
  return name !== null && existsSync(join(dir, name))
}
