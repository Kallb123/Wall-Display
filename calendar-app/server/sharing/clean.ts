import { createHash } from 'node:crypto'
import type { PhotoOrientation } from '../db/schema'
import { exifTakenAt } from '../photos/exif'
import { loadSharp } from '../photos/sharp'
import { SHARE_MAX_SIDE, ShareError } from './errors'

// Turns an uploaded picture into what is stored (PR W.1, docs/share-to-wall-plan.md §5).
// Free of h3, so it can be tested alone. The type comes from the bytes and never
// from the client's MIME type or file name. Everything the file knew about itself
// is dropped: the picture is decoded and written out again as a new WebP with no
// metadata at all, so no GPS position, camera, name or thumbnail survives. The
// only thing kept is the date it was taken, read out first and stored as a column.

const MESSAGES = {
  heic: "This HEIC photo can't be read here. Share it as a JPEG instead (Google Photos and Immich both offer that)",
  svg: "SVG pictures can't be shared",
  video: "That's a video. Videos can't be shared yet",
  other: "That file isn't a picture",
  big: 'That picture is too large to be shared',
} as const

/** The formats that are kept, by the name sharp gives them, besides `heif` (AVIF, and HEIC where it can be read). */
const ACCEPTED = new Set(['jpeg', 'png', 'webp', 'gif', 'tiff'])

/** The brands of an ISO base media file (`ftyp`) that mean a still HEIC or HEIF picture, and AVIF. */
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'])
const AVIF_BRANDS = new Set(['avif', 'avis'])

/** How much of the start of a file is looked at for an SVG's root element. */
const SNIFF_BYTES = 64 * 1024
const SVG_START = /^\s*(?:<\?xml[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^[>]*(?:\[[\s\S]*?\])?\s*>\s*)*<svg[\s/>]/

/** The brands in the `ftyp` box at the start of the file (the major brand, then the compatible ones), or null if it isn't one. */
function ftypBrands(bytes: Buffer): string[] | null {
  if (bytes.length < 12 || bytes.toString('latin1', 4, 8) !== 'ftyp') return null
  const size = Math.min(bytes.readUInt32BE(0), bytes.length, 4096)
  const brands = [bytes.toString('latin1', 8, 12)]
  // Bytes 12 to 15 are the minor version.
  for (let at = 16; at + 4 <= size; at += 4) brands.push(bytes.toString('latin1', at, at + 4))
  return brands.map(brand => brand.toLowerCase())
}

/** What the first bytes say a file is, when it is one of the things that are told apart before the image library is asked. */
function sniff(bytes: Buffer): 'svg' | 'video' | 'heic' | null {
  const brands = ftypBrands(bytes)
  if (brands) {
    if (brands.some(brand => AVIF_BRANDS.has(brand))) return null
    return brands.some(brand => HEIC_BRANDS.has(brand)) ? 'heic' : 'video'
  }
  // Matroska and WebM, AVI, MPEG programme and transport streams, Ogg, FLV.
  if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x1A45DFA3) return 'video'
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'AVI ') return 'video'
  if (bytes.length >= 4 && (bytes.readUInt32BE(0) === 0x000001BA || bytes.readUInt32BE(0) === 0x000001B3)) return 'video'
  if (bytes.length >= 4 && bytes.toString('latin1', 0, 4) === 'OggS') return 'video'
  if (bytes.length >= 3 && bytes.toString('latin1', 0, 3) === 'FLV') return 'video'
  const head = bytes.subarray(0, SNIFF_BYTES).toString('utf8').replace(/^\uFEFF/, '')
  return SVG_START.test(head) ? 'svg' : null
}

/** A photo made safe to store. */
export interface CleanedPhoto {
  /** The WebP bytes to store. */
  data: Buffer
  /** The lowercase hex SHA-256 of `data`: the photo's id. */
  id: string
  /** The size of the stored picture, upright. */
  width: number
  height: number
  orientation: PhotoOrientation
  /** The date it was taken, from the original's EXIF, or null. */
  takenAt: Date | null
}

/**
 * Cleans an uploaded file: refuses what isn't a picture, otherwise returns the
 * picture turned upright, no longer than `SHARE_MAX_SIDE` on its long side, as a
 * WebP with no metadata. Throws a `ShareError` (415 for a kind of file, 413 for a picture too large to decode).
 */
export async function cleanSharedPhoto(bytes: Buffer): Promise<CleanedPhoto> {
  const kind = sniff(bytes)
  if (kind === 'svg') throw new ShareError(415, MESSAGES.svg)
  if (kind === 'video') throw new ShareError(415, MESSAGES.video)

  const sharp = await loadSharp()
  try {
    const metadata = await sharp(bytes).metadata()
    // A `heif` is AVIF, or HEIC on a build that can decode it (this one may not: then reading it failed above).
    if (!ACCEPTED.has(metadata.format ?? '') && metadata.format !== 'heif') throw new ShareError(415, MESSAGES.other)

    const takenAt = exifTakenAt(metadata.exif)
    // No `keepMetadata`: nothing is carried over. `rotate()` applies the EXIF orientation, so the pixels are upright.
    const { data, info } = await sharp(bytes)
      .rotate()
      .resize({ width: SHARE_MAX_SIDE, height: SHARE_MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer({ resolveWithObject: true })
    return {
      data,
      id: createHash('sha256').update(data).digest('hex'),
      width: info.width,
      height: info.height,
      orientation: info.height > info.width ? 'portrait' : 'landscape',
      takenAt,
    }
  } catch (error) {
    if (error instanceof ShareError) throw error
    // A HEIC photo this build can't decode fails here, as do files that are not pictures at all.
    if (kind === 'heic') throw new ShareError(415, MESSAGES.heic)
    if (error instanceof Error && /pixel limit/i.test(error.message)) throw new ShareError(413, MESSAGES.big)
    throw new ShareError(415, MESSAGES.other)
  }
}
