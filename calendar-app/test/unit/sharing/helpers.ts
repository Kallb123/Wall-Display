import sharp from 'sharp'

// Pictures for the sharing tests, made with sharp so no fixture files are committed.

/** A flat picture of the given format. `exif` adds an orientation, a date taken and a GPS position (JPEG only). */
export async function picture(format: 'jpeg' | 'png' | 'webp' | 'avif' | 'gif' | 'tiff' = 'jpeg', width = 200, height = 100, colour = { r: 200, g: 30, b: 30 }, exif?: { orientation?: number }): Promise<Buffer> {
  const image = sharp({ create: { width, height, channels: 3, background: colour } })
  if (format === 'jpeg' && exif) {
    return image.jpeg().withMetadata({
      orientation: exif.orientation ?? 1,
      exif: {
        IFD0: { Make: 'Acme Camera', Software: 'Secret Editor 9' },
        IFD2: { DateTimeOriginal: '2024:07:14 10:30:00' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '0/1 7/1 0/1' },
      },
    }).toBuffer()
  }
  return image[format]().toBuffer()
}

/** An animated GIF of two frames, the first red and the second blue. */
export async function animatedGif(): Promise<Buffer> {
  const frame = (r: number, b: number) => Buffer.from(Array.from({ length: 20 * 10 }, () => [r, 0, b]).flat())
  return sharp(Buffer.concat([frame(255, 0), frame(0, 255)]), { raw: { width: 20, height: 20, channels: 3, pageHeight: 10 } })
    .gif({ delay: [100, 100], loop: 0 }).toBuffer()
}

/** The start of an ISO base media file with these brands: enough to be told what it is, not to be played. */
export function ftyp(major: string, ...compatible: string[]): Buffer {
  const brands = [major, ...compatible]
  const head = Buffer.alloc(16 + compatible.length * 4)
  head.writeUInt32BE(head.length, 0)
  head.write('ftyp', 4, 'latin1')
  head.write(major, 8, 'latin1')
  compatible.forEach((brand, index) => head.write(brand, 16 + index * 4, 'latin1'))
  return Buffer.concat([head, Buffer.from(brands.join(','))])
}
