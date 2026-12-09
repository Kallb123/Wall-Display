import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SHARED_FILE_NAME, emptyWorkFolder, makeWorkFolder, moveSharedClip, removeSharedFile, sharedClipName, sharedFileExists, sharedFileName, writeSharedFile } from '../../../server/sharing/files'
import { tempDir } from '../photos/helpers'

const id = 'ab'.repeat(32)

describe('the shared photo files', () => {
  it('writes a photo under its id, makes the folder, and leaves no temporary file', async () => {
    const dir = join(await tempDir(), 'shared')
    writeSharedFile(dir, id, Buffer.from('picture'))

    expect(readdirSync(dir)).toEqual([`${id}.webp`])
    expect(readFileSync(join(dir, `${id}.webp`)).toString()).toBe('picture')
    expect(sharedFileExists(dir, id)).toBe(true)
  })

  it('leaves a file that is already there alone', async () => {
    const dir = await tempDir()
    writeSharedFile(dir, id, Buffer.from('first'))
    writeSharedFile(dir, id, Buffer.from('second'))
    expect(readFileSync(join(dir, `${id}.webp`)).toString()).toBe('first')
  })

  it('removes a file, and a missing one is no error', async () => {
    const dir = await tempDir()
    writeSharedFile(dir, id, Buffer.from('picture'))
    removeSharedFile(dir, id)
    removeSharedFile(dir, id)
    expect(existsSync(join(dir, `${id}.webp`))).toBe(false)
    expect(sharedFileExists(dir, id)).toBe(false)
  })

  it('only ever takes the name of a hash, so no path gets in', async () => {
    const dir = await tempDir()
    for (const bad of ['../x', `${id}/../../x`, 'ABCDEF'.repeat(11).slice(0, 64), id.slice(1), `${id}.webp`, '']) {
      expect(sharedFileName(bad)).toBeNull()
      expect(() => writeSharedFile(dir, bad, Buffer.from('x'))).toThrow()
      expect(sharedFileExists(dir, bad)).toBe(false)
      removeSharedFile(dir, bad)
    }
    expect(readdirSync(dir)).toEqual([])
    expect(SHARED_FILE_NAME.test(`${id}.webp`)).toBe(true)
    expect(SHARED_FILE_NAME.test(`../${id}.webp`)).toBe(false)
    expect(SHARED_FILE_NAME.test(`${id}.webp/`)).toBe(false)
  })
})

describe('the shared video files', () => {
  it('names a video after its id, and only an id', () => {
    expect(sharedClipName(id)).toBe(`${id}.mp4`)
    expect(sharedClipName('../x')).toBeNull()
    // What /shared serves is still the pictures only.
    expect(SHARED_FILE_NAME.test(`${id}.mp4`)).toBe(false)
  })

  it('moves a finished MP4 in from a work folder by a rename, and drops it if the video is stored already', async () => {
    const dir = join(await tempDir(), 'shared')
    const folder = makeWorkFolder(dir)
    expect(folder.startsWith(join(dir, '.work'))).toBe(true)
    writeFileSync(join(folder, 'clip.mp4'), 'first')
    moveSharedClip(dir, id, join(folder, 'clip.mp4'))
    expect(readFileSync(join(dir, `${id}.mp4`)).toString()).toBe('first')
    expect(existsSync(join(folder, 'clip.mp4'))).toBe(false)

    writeFileSync(join(folder, 'again.mp4'), 'second')
    moveSharedClip(dir, id, join(folder, 'again.mp4'))
    expect(readFileSync(join(dir, `${id}.mp4`)).toString()).toBe('first')
    expect(existsSync(join(folder, 'again.mp4'))).toBe(false)
    expect(() => moveSharedClip(dir, 'nope', join(folder, 'x'))).toThrow()
  })

  it('has a video only when both its MP4 and its poster are there, and removes both', async () => {
    const dir = await tempDir()
    writeSharedFile(dir, id, Buffer.from('poster'))
    expect(sharedFileExists(dir, id, 'video')).toBe(false)
    expect(sharedFileExists(dir, id, 'animation')).toBe(true)
    writeFileSync(join(dir, `${id}.mp4`), 'clip')
    expect(sharedFileExists(dir, id, 'video')).toBe(true)

    removeSharedFile(dir, id)
    expect(readdirSync(dir)).toEqual([])
  })

  it('empties the work folder, and is no error when there is none', async () => {
    const dir = await tempDir()
    emptyWorkFolder(dir)
    const folder = makeWorkFolder(dir)
    writeFileSync(join(folder, 'upload'), 'x')
    writeSharedFile(dir, id, Buffer.from('picture'))
    mkdirSync(join(dir, '.work', 'other'), { recursive: true })

    emptyWorkFolder(dir)

    expect(readdirSync(dir)).toEqual([`${id}.webp`])
  })
})
