import { coversBox, fillsComposite, photoRenditionSize } from '../../shared/photos'
import type { PhotoBox, StageRendition } from '../../shared/photos'

// Where a video or an animation lies over its poster on the photo frame (PR 4.7,
// docs/photo-video-plan.md §4). The poster is an <img> drawn with
// `object-fit: cover` in the layer, and the clip is a <video> over it that must
// show the same picture in the same place, so the cut from poster to first frame
// and back is not seen. The <video> is therefore sized to the rectangle where the
// poster shows the picture, with `object-fit: fill`. Pure: no Vue, no DOM.

/** A rectangle in percent of the layer (0 to 100 for the whole of it), centred in it. */
export interface ClipRect {
  left: number
  top: number
  width: number
  height: number
}

/** The whole layer. */
const WHOLE: ClipRect = { left: 0, top: 0, width: 100, height: 100 }

/** A size is usable when both sides are positive numbers. */
function known(size: PhotoBox): boolean {
  return size.width > 0 && size.height > 0 && Number.isFinite(size.width) && Number.isFinite(size.height)
}

/** The size of `inner` scaled to just cover (`cover`) or just fit inside (`!cover`) `outer`, in the same unit as `outer`. */
function scaled(inner: PhotoBox, outer: PhotoBox, cover: boolean): PhotoBox {
  const scale = cover
    ? Math.max(outer.width / inner.width, outer.height / inner.height)
    : Math.min(outer.width / inner.width, outer.height / inner.height)
  return { width: inner.width * scale, height: inner.height * scale }
}

/**
 * The rectangle, in percent of the layer, where the poster of a clip shows its
 * picture. `media` is the size of the original, `box` the box the view fills
 * (what the server was asked for, which decides the file the poster is),
 * `rendition` the stage's orientation, and `layer` the size of the layer the
 * poster is drawn in: the box and any bleed around it.
 *
 * - An item close to the box's shape (`coversBox`) has the plain upright picture
 *   as its poster, which `cover` draws scaled to cover the layer, so the picture
 *   fills the layer, cropped at two edges.
 * - Any other has a composite the shape of the stage (`photoRenditionSize`),
 *   which `cover` scales to cover the layer (the layer need not be the stage's
 *   shape: a pane is not). Within it the server either cropped the picture to
 *   fill the composite or fitted it whole and centred over a backdrop
 *   (`fillsComposite`), so the picture is that much of the composite, centred.
 *
 * A size that is not known gives the whole layer.
 */
export function clipRect(media: PhotoBox, box: PhotoBox, rendition: StageRendition, layer: PhotoBox): ClipRect {
  if (!known(media) || !known(layer)) return { ...WHOLE }
  let size: PhotoBox
  if (coversBox(media, box)) {
    size = scaled(media, layer, true)
  } else {
    const composite = scaled(photoRenditionSize(rendition), layer, true)
    size = scaled(media, composite, fillsComposite(media.width, media.height, rendition))
  }
  const width = size.width / layer.width * 100
  const height = size.height / layer.height * 100
  return { left: (100 - width) / 2, top: (100 - height) / 2, width, height }
}
