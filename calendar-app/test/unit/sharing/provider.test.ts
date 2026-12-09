import { rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeSharedFile } from '../../../server/sharing/files'
import { createSharedProvider } from '../../../server/sharing/provider'
import { upsertShared } from '../../../server/sharing/store'
import { PhotoProviderError } from '../../../server/photos/types'
import { migratedMemoryDb } from '../db/helpers'
import { tempDir } from '../photos/helpers'

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)

describe('the shared provider', () => {
  it('is the Shared feed and lists the table, with the caption as the credit', async () => {
    const { db } = migratedMemoryDb()
    const provider = createSharedProvider({ db, dir: await tempDir() })
    upsertShared(db, { id: A, bytes: 10, width: 400, height: 300, orientation: 'landscape', kind: 'photo', durationMs: null, takenAt: new Date('2024-07-14T10:30:00Z'), caption: 'Beach day', displayId: 'hallway', now: new Date('2026-12-09T10:00:00Z') })
    upsertShared(db, { id: B, bytes: 10, width: 300, height: 400, orientation: 'portrait', kind: 'photo', durationMs: null, takenAt: null, caption: null, displayId: 'hallway', now: new Date('2026-12-09T11:00:00Z') })

    expect([provider.id, provider.source, provider.name]).toEqual(['shared', 'shared', 'Shared'])
    const listing = await provider.list()
    expect(listing).toHaveLength(2)
    expect(listing.find(item => item.providerAssetId === A)).toEqual({
      providerAssetId: A, width: 400, height: 300, takenAt: new Date('2024-07-14T10:30:00Z'), credit: 'Beach day', details: { description: 'Beach day' }, kind: 'photo', version: A,
    })
    expect(listing.find(item => item.providerAssetId === B)).toMatchObject({ width: 300, height: 400, takenAt: null, credit: null, details: null })
  })

  it('lists nothing while nothing is shared', async () => {
    const { db } = migratedMemoryDb()
    expect(await createSharedProvider({ db, dir: await tempDir() }).list()).toEqual([])
  })

  it('fetches a stored file, and refuses a missing one and an id that is not a hash', async () => {
    const { db } = migratedMemoryDb()
    const dir = await tempDir()
    const provider = createSharedProvider({ db, dir })
    writeSharedFile(dir, A, Buffer.from('the picture'))

    expect((await provider.fetch(A)).toString()).toBe('the picture')
    await expect(provider.fetch(B)).rejects.toBeInstanceOf(PhotoProviderError)
    await expect(provider.fetch('../../etc/passwd')).rejects.toBeInstanceOf(PhotoProviderError)
    await expect(provider.fetch(`${A}/x`)).rejects.toThrow('Not a shared photo')
  })

  it('lists the kind and length of each item, serves a video\'s poster as its picture, and copies its MP4 with fetchClip', async () => {
    const { db } = migratedMemoryDb()
    const dir = await tempDir()
    const provider = createSharedProvider({ db, dir })
    const now = new Date('2026-12-09T10:00:00Z')
    upsertShared(db, { id: A, bytes: 10, width: 400, height: 300, orientation: 'landscape', kind: 'video', durationMs: 4200, takenAt: null, caption: null, displayId: 'hallway', now })
    upsertShared(db, { id: B, bytes: 10, width: 300, height: 300, orientation: 'landscape', kind: 'animation', durationMs: null, takenAt: null, caption: null, displayId: 'hallway', now })
    writeSharedFile(dir, A, Buffer.from('the poster'))
    await writeFile(join(dir, `${A}.mp4`), 'the clip')

    const listing = await provider.list()
    expect(listing.find(item => item.providerAssetId === A)?.kind).toBe('video')
    expect(listing.find(item => item.providerAssetId === B)?.kind).toBe('animation')
    expect((await provider.fetch(A)).toString()).toBe('the poster')

    const dest = join(await tempDir(), 'copy.mp4')
    await provider.fetchClip!(A, dest)
    expect((await readFile(dest)).toString()).toBe('the clip')
    // Not a video, a video whose file has gone, an unknown id and something that is not an id.
    await expect(provider.fetchClip!(B, dest)).rejects.toBeInstanceOf(PhotoProviderError)
    await expect(provider.fetchClip!('c'.repeat(64), dest)).rejects.toBeInstanceOf(PhotoProviderError)
    await expect(provider.fetchClip!('../x', dest)).rejects.toBeInstanceOf(PhotoProviderError)
    rmSync(join(dir, `${A}.mp4`))
    await expect(provider.fetchClip!(A, dest)).rejects.toThrow('no longer stored')
  })
})
