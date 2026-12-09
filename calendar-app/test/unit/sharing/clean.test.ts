import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { cleanSharedPhoto } from '../../../server/sharing/clean'
import { ShareError } from '../../../server/sharing/errors'
import { animatedGif, ftyp, picture } from './helpers'

const refusal = async (bytes: Buffer): Promise<ShareError> => {
  const error = await cleanSharedPhoto(bytes).then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(ShareError)
  return error as ShareError
}

describe('cleanSharedPhoto', () => {
  it('turns a phone photo upright, keeps its date and drops every other bit of metadata, the location above all', async () => {
    // Stored sideways (200 wide, 100 high) with the orientation that says to turn it a quarter.
    const original = await picture('jpeg', 200, 100, undefined, { orientation: 6 })
    const before = await sharp(original).metadata()
    expect(before.exif?.toString('latin1')).toContain('Acme Camera')

    const cleaned = await cleanSharedPhoto(original)

    expect(cleaned).toMatchObject({ width: 100, height: 200, orientation: 'portrait', takenAt: new Date('2024-07-14T10:30:00Z') })
    const after = await sharp(cleaned.data).metadata()
    expect(after.format).toBe('webp')
    expect([after.width, after.height]).toEqual([100, 200])
    expect(after.exif).toBeUndefined()
    expect(after.xmp).toBeUndefined()
    expect(after.iptc).toBeUndefined()
    expect(after.tifftagPhotoshop).toBeUndefined()
    // Nothing of what the file said about itself is in the bytes, wherever it was kept.
    const text = cleaned.data.toString('latin1')
    for (const secret of ['Acme Camera', 'Secret Editor', 'GPS', '2024:07:14', 'Exif']) expect(text).not.toContain(secret)
  })

  it('names the photo by the hash of the bytes it stores, so the same picture is the same id', async () => {
    const original = await picture('png', 64, 48)
    const first = await cleanSharedPhoto(original)
    const again = await cleanSharedPhoto(original)

    expect(first.id).toMatch(/^[0-9a-f]{64}$/)
    expect(first.id).toBe(createHash('sha256').update(first.data).digest('hex'))
    expect(again.id).toBe(first.id)
    expect((await cleanSharedPhoto(await picture('png', 64, 48, { r: 0, g: 200, b: 0 }))).id).not.toBe(first.id)
    expect(first.takenAt).toBeNull()
    expect(first.orientation).toBe('landscape')
  })

  it.each(['jpeg', 'png', 'webp', 'avif', 'gif', 'tiff'] as const)('accepts a %s', async (format) => {
    const cleaned = await cleanSharedPhoto(await picture(format, 120, 80))
    expect(cleaned).toMatchObject({ width: 120, height: 80 })
    expect((await sharp(cleaned.data).metadata()).format).toBe('webp')
  })

  it('keeps only the first frame of an animation', async () => {
    const gif = await animatedGif()
    expect((await sharp(gif, { animated: true }).metadata()).pages).toBe(2)

    const cleaned = await cleanSharedPhoto(gif)

    const metadata = await sharp(cleaned.data, { animated: true }).metadata()
    expect(metadata.pages ?? 1).toBe(1)
    const { data } = await sharp(cleaned.data).raw().toBuffer({ resolveWithObject: true })
    // Red, not blue.
    expect(data[0]).toBeGreaterThan(200)
    expect(data[2]).toBeLessThan(60)
  })

  it('scales a large picture down so its long side is 4096 pixels, and never enlarges a small one', async () => {
    const wide = await cleanSharedPhoto(await picture('png', 5000, 200))
    expect([wide.width, wide.height]).toEqual([4096, 164])
    const tall = await cleanSharedPhoto(await picture('png', 100, 4500))
    expect([tall.width, tall.height]).toEqual([91, 4096])
    expect((await cleanSharedPhoto(await picture('png', 30, 20))).width).toBe(30)
  })

  it('refuses an SVG, which can hold a script', async () => {
    const svg = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="9" height="9"/></svg>')
    const error = await refusal(svg)
    expect(error).toMatchObject({ statusCode: 415, message: "SVG pictures can't be shared" })
    expect((await refusal(Buffer.from('<svg width="4" height="4"/>'))).message).toBe("SVG pictures can't be shared")
  })

  it('refuses a video, whatever its container', async () => {
    const message = "That's a video. Videos can't be shared yet"
    expect(await refusal(ftyp('isom', 'iso2', 'mp41'))).toMatchObject({ statusCode: 415, message })
    expect(await refusal(ftyp('qt  '))).toMatchObject({ statusCode: 415, message })
    expect(await refusal(Buffer.from([0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01]))).toMatchObject({ statusCode: 415, message })
    expect(await refusal(Buffer.concat([Buffer.from('RIFF\0\0\0\0AVI LIST'), Buffer.alloc(32)]))).toMatchObject({ statusCode: 415, message })
  })

  it('refuses text, a damaged picture and an empty file as not a picture', async () => {
    const message = "That file isn't a picture"
    expect(await refusal(Buffer.from('Dear Grandma, here is the photo you asked for.'))).toMatchObject({ statusCode: 415, message })
    expect(await refusal(Buffer.alloc(0))).toMatchObject({ statusCode: 415, message })
    const jpeg = await picture('jpeg')
    expect(await refusal(Buffer.concat([jpeg.subarray(0, 4), Buffer.alloc(40, 7)]))).toMatchObject({ statusCode: 415, message })
  })

  // The prebuilt sharp reads AVIF only; a build that can read HEIC would take it, which is as it should be.
  it.skipIf(sharp.format.heif.input.fileSuffix?.includes('.heic'))('refuses a HEIC photo this build cannot read, with a message that says what to do', async () => {
    const message = "This HEIC photo can't be read here. Share it as a JPEG instead (Google Photos and Immich both offer that)"
    expect(await refusal(Buffer.concat([ftyp('heic', 'mif1', 'heic'), Buffer.alloc(64)]))).toMatchObject({ statusCode: 415, message })
    expect(await refusal(Buffer.concat([ftyp('mif1', 'heic'), Buffer.alloc(64)]))).toMatchObject({ statusCode: 415, message })
  })

  it('does not trust a name or a type, only the bytes: a PNG is a PNG whatever it is called', async () => {
    expect((await cleanSharedPhoto(await picture('png'))).width).toBe(200)
  })
})
