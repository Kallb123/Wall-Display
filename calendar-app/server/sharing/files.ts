import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SHARED_PHOTO_ID_PATTERN } from '../../shared/display'
import type { MediaKind } from '../../shared/photos'

// The shared photos on disk: `<dir>/<sha256>.webp`, named after a hash of their
// bytes. A shared video (PR W.3) is `<dir>/<sha256>.mp4`, with its poster next to it
// as `<dir>/<sha256>.webp`; the hash is that of the bytes that were uploaded. Only a
// name of that shape is ever written, read or removed, so no path gets in.

/** The folder, inside the shared one, where uploads are worked on. It is on the same disk, so a finished file is moved into place with a rename. */
export const SHARED_WORK_DIR_NAME = '.work'

/** The folder under the data directory that holds the shared photos. */
export const SHARED_DIR_NAME = 'shared'

/** The file name a shared photo's id is stored under, or null if it isn't an id. */
export function sharedFileName(id: string): string | null {
  return SHARED_PHOTO_ID_PATTERN.test(id) ? `${id}.webp` : null
}

/** The file name a shared video's id is stored under, or null if it isn't an id. */
export function sharedClipName(id: string): string | null {
  return SHARED_PHOTO_ID_PATTERN.test(id) ? `${id}.mp4` : null
}

/**
 * Whether `name` is the file name of a shared photo: what `/shared/<name>` serves.
 * Only the pictures (a video's poster is one): the MP4 is played from the photo cache, not from here.
 */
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

/**
 * Moves a finished MP4 from a work folder (made by `makeWorkFolder`, so on the same
 * disk) to `<id>.mp4` in `dir`: a rename, so a crash never leaves half a video under
 * a real name. If the video is already stored the new one is dropped.
 */
export function moveSharedClip(dir: string, id: string, from: string): void {
  const name = sharedClipName(id)
  if (!name) throw new Error('Not a shared video id')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  if (existsSync(file)) {
    rmSync(from, { force: true })
    return
  }
  renameSync(from, file)
}

/** Removes a shared photo's files: its picture, and the MP4 if it is a video. A file already gone, or an id that isn't one, is skipped quietly. */
export function removeSharedFile(dir: string, id: string): void {
  const name = sharedFileName(id)
  const clip = sharedClipName(id)
  if (name) rmSync(join(dir, name), { force: true })
  if (clip) rmSync(join(dir, clip), { force: true })
}

/** Whether a shared photo's files are in `dir`: its picture, and for a video the MP4 as well. */
export function sharedFileExists(dir: string, id: string, kind: MediaKind = 'photo'): boolean {
  const name = sharedFileName(id)
  if (name === null || !existsSync(join(dir, name))) return false
  return kind !== 'video' || existsSync(join(dir, `${id}.mp4`))
}

/** Makes a new folder to work on one upload in, under `<dir>/.work`, and returns its path. */
export function makeWorkFolder(dir: string): string {
  const folder = join(dir, SHARED_WORK_DIR_NAME, randomBytes(8).toString('hex'))
  mkdirSync(folder, { recursive: true })
  return folder
}

/** Removes everything in `<dir>/.work`: what uploads left behind when the server stopped in the middle of one. Called at boot, before anything is uploaded. */
export function emptyWorkFolder(dir: string): void {
  rmSync(join(dir, SHARED_WORK_DIR_NAME), { recursive: true, force: true })
}
