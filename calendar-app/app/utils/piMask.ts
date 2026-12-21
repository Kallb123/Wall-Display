import type { PiSettingsState } from '../../shared/piSettings'
import { piCameraInput, piInputPath } from '../../shared/piSettings'

// The camera's motion mask on the Pi section of a display's card (issue 219):
// areas of the picture the motion detector ignores, such as a window with
// trees in it or a television. Each is a polygon of points given as fractions
// of the frame's width and height (0 to 1), drawn over a snapshot from the
// camera. The agent checks the same limits (vision/protocol.py).

/** A point on the frame, as fractions of its width and height. */
export type PiMaskPoint = [number, number]
/** One ignored area. */
export type PiMaskPolygon = PiMaskPoint[]

/** The agent's limits: at most this many areas, each of 3 to `PI_MASK_MAX_POINTS` points. */
export const PI_MASK_MAX_POLYGONS = 16
export const PI_MASK_MIN_POINTS = 3
export const PI_MASK_MAX_POINTS = 64

/** The setting's path for the camera input, or null without one. */
export function piMaskPath(state: PiSettingsState): string | null {
  const camera = piCameraInput(state)
  return camera ? piInputPath(camera.id, 'motion.mask') : null
}

/** A mask value as the agent publishes it, or an empty mask for anything that isn't one. */
export function readPiMask(value: unknown): PiMaskPolygon[] {
  if (!Array.isArray(value)) return []
  const polygons: PiMaskPolygon[] = []
  for (const polygon of value) {
    if (!Array.isArray(polygon)) return []
    const points: PiMaskPoint[] = []
    for (const point of polygon) {
      if (!Array.isArray(point) || point.length !== 2) return []
      const [x, y] = point as unknown[]
      if (typeof x !== 'number' || typeof y !== 'number') return []
      points.push([x, y])
    }
    polygons.push(points)
  }
  return polygons
}

/** The mask the camera input has now. */
export function piMaskOf(state: PiSettingsState): PiMaskPolygon[] {
  const path = piMaskPath(state)
  return path ? readPiMask(state.values[path]) : []
}

/** A fraction kept within the frame and to four places, which is under a tenth of a pixel at 480 wide. */
export function piMaskFraction(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000
}

/** Whether two masks are the same, point for point. */
export function piMaskSame(a: PiMaskPolygon[], b: PiMaskPolygon[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Whether another area may be started. */
export function piMaskCanAdd(mask: PiMaskPolygon[]): boolean {
  return mask.length < PI_MASK_MAX_POLYGONS
}

/** The change for the mask, or an empty object when it is what the agent runs with. */
export function piMaskChanges(state: PiSettingsState, mask: PiMaskPolygon[]): Record<string, unknown> {
  const path = piMaskPath(state)
  if (!path || piMaskSame(mask, piMaskOf(state))) return {}
  return { [path]: mask.map(polygon => polygon.map(([x, y]) => [x, y])) }
}

/** An SVG `points` attribute for a polygon on a picture `width` by `height`. */
export function piMaskSvgPoints(polygon: PiMaskPolygon, width: number, height: number): string {
  return polygon.map(([x, y]) => `${Math.round(x * width * 10) / 10},${Math.round(y * height * 10) / 10}`).join(' ')
}
