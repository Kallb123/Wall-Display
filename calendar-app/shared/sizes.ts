/**
 * The sizes a part of the wall can be drawn at, smallest to largest: a photo
 * frame's overlay (issue 185), a tile, or one part of a tile's text. `m` is the
 * size it has always had; the others scale it up or down
 * (`OVERLAY_SIZE_SCALES`, in `app/utils/photoOverlay.ts`). In a file of its own
 * because both the layouts and the tiles use it.
 */
export const OVERLAY_SIZES = ['xxs', 'xs', 's', 'm', 'l', 'xl', 'xxl'] as const
export type OverlaySize = (typeof OVERLAY_SIZES)[number]
