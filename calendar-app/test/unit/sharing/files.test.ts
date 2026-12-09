import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SHARED_FILE_NAME, removeSharedFile, sharedFileExists, sharedFileName, writeSharedFile } from '../../../server/sharing/files'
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
