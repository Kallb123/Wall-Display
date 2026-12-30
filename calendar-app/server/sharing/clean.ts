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
// An animated GIF or WebP (PR W.3) is written out again the same way as an animated
// WebP, so it keeps moving. Videos are not handled here: video.ts takes those.

const MESSAGES = {
  heic: "This HEIC photo can't be read here. Share it as a JPEG instead (Google Photos and Immich both offer that)",
  svg: "SVG pictures can't be shared",
  video: "That's a video, not a picture",
  other: "That file isn't a picture",
  big: 'That picture is too large to be shared',
} as const

/** The longest side an animation has, in pixels: it is decoded and shown frame by frame, so it is smaller than a still. */
const ANIMATION_MAX_SIDE = 1920

/** The formats that are kept, by the name sharp gives them. A `heif` is AVIF, or HEIC on a build that can decode it (this one may not: then reading it fails). */
const ACCEPTED = new Set(['jpeg', 'png', 'webp', 'gif', 'tiff', 'heif'])

/** The brands of an ISO base media file (`ftyp`) that mean a still HEIC or HEIF picture, and AVIF. */
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'])
const AVIF_BRANDS = new Set(['avif', 'avis'])

/** What the other kinds of video start with, a character a byte: Matroska and WebM, MPEG programme streams and video, Ogg, FLV. */
const VIDEO_STARTS = ['\x1A\x45\xDF\xA3', '\x00\x00\x01\xBA', '\x00\x00\x01\xB3', 'OggS', 'FLV']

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

/** The most frames of an animation that are kept moving. A longer one is shown as its first frame. */
export const MAX_ANIMATION_FRAMES = 1800

/** Whether the bytes from `at` on are `text`, a character a byte. False for a file too short to hold it. */
const holds = (bytes: Buffer, text: string, at = 0): boolean => bytes.toString('latin1', at, at + text.length) === text

/** What the first bytes say a file is, when it is one of the things that are told apart before the image library is asked. */
export function sniff(bytes: Buffer): 'svg' | 'video' | 'heic' | null {
  const brands = ftypBrands(bytes)
  if (brands) {
    if (brands.some(brand => AVIF_BRANDS.has(brand))) return null
    return brands.some(brand => HEIC_BRANDS.has(brand)) ? 'heic' : 'video'
  }
  if (VIDEO_STARTS.some(start => holds(bytes, start))) return 'video'
  if (holds(bytes, 'RIFF') && holds(bytes, 'AVI ', 8)) return 'video'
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
  /** A still picture, or an animated WebP made from an animated GIF or WebP. */
  kind: 'photo' | 'animation'
}

/** The id of stored bytes: their lowercase hex SHA-256. */
const idOf = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

/**
 * Re-encodes an animated GIF or WebP as an animated WebP no larger than `ANIMATION_MAX_SIDE`
 * on its long side, with every frame and its delay kept and no metadata. Null when it can't be done,
 * and the caller then keeps the first frame. `rotate()` is not used: sharp doesn't allow it on a
 * picture of several pages, and a GIF or WebP has no EXIF orientation to apply.
 */
async function cleanAnimation(sharp: Awaited<ReturnType<typeof loadSharp>>, bytes: Buffer): Promise<CleanedPhoto | null> {
  try {
    const { data } = await sharp(bytes, { animated: true })
      .resize({ width: ANIMATION_MAX_SIDE, height: ANIMATION_MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer({ resolveWithObject: true })
    // The size of one frame: the output's height is every frame stacked, so it is `pageHeight` that is asked.
    const out = await sharp(data, { animated: true }).metadata()
    const width = out.width
    const height = out.pageHeight ?? out.height
    if (!width || !height || (out.pages ?? 1) < 2) return null
    return { data, id: idOf(data), width, height, orientation: height > width ? 'portrait' : 'landscape', takenAt: null, kind: 'animation' }
  } catch {
    return null
  }
}

/** Re-encodes a picture as a still WebP no longer than `SHARE_MAX_SIDE` on its long side, upright and with no metadata. */
async function cleanStill(sharp: Awaited<ReturnType<typeof loadSharp>>, bytes: Buffer, takenAt: Date | null): Promise<CleanedPhoto> {
  // No `keepMetadata`: nothing is carried over. `rotate()` applies the EXIF orientation, so the pixels are upright.
  const { data, info: { width, height } } = await sharp(bytes)
    .rotate()
    .resize({ width: SHARE_MAX_SIDE, height: SHARE_MAX_SIDE, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 90 })
    .toBuffer({ resolveWithObject: true })
  return { data, id: idOf(data), width, height, orientation: height > width ? 'portrait' : 'landscape', takenAt, kind: 'photo' }
}

/** What a file that couldn't be cleaned is refused with. */
function refusalFor(error: unknown, kind: ReturnType<typeof sniff>): ShareError {
  if (error instanceof ShareError) return error
  // A HEIC photo this build can't decode fails to be read, as do files that are not pictures at all.
  if (kind === 'heic') return new ShareError(415, MESSAGES.heic)
  if (error instanceof Error && /pixel limit/i.test(error.message)) return new ShareError(413, MESSAGES.big)
  return new ShareError(415, MESSAGES.other)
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
    if (!ACCEPTED.has(metadata.format ?? '')) throw new ShareError(415, MESSAGES.other)

    const frames = metadata.pages ?? 1
    if ((metadata.format === 'gif' || metadata.format === 'webp') && frames > 1 && frames <= MAX_ANIMATION_FRAMES) {
      const animation = await cleanAnimation(sharp, bytes)
      if (animation) return animation
    }

    return await cleanStill(sharp, bytes, exifTakenAt(metadata.exif))
  } catch (error) {
    throw refusalFor(error, kind)
  }
}
