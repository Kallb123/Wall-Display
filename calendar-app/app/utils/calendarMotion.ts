// The sums behind the calendar's change animations (`useCalendarMotion`): how the
// dates of a view move when it starts from another date. Pure, with no DOM or
// Vue in it, so a test can check it on its own.

/** Where a date is drawn, in px within the element that holds all the dates. */
export interface DateBox {
  /** `YYYY-MM-DD` */
  date: string
  x: number
  y: number
  width: number
  height: number
}

/** How far to cut in from each edge, in px. */
export interface Insets {
  top: number
  right: number
  bottom: number
  left: number
}

export interface DateSlide {
  /** How far everything travels, in px: the old dates leave by this much while the new ones arrive from as far on the other side. */
  x: number
  y: number
  /** What to cut off the old dates while they leave: the ones that are still shown, which the new drawing has. */
  clip: Insets
}

/** Offsets are whole px, so two dates that move together can be a px or two apart. */
const TOLERANCE = 2

const NO_CLIP: Insets = { top: 0, right: 0, bottom: 0, left: 0 }

/** The first of the dates. Not simply the first drawn: a month of six weeks folds its last days into the first row. */
const earliest = (days: readonly DateBox[]): string | undefined => days.map(day => day.date).sort()[0]

/**
 * The slide from one set of dates to another, or null when the view still starts
 * on the same date. Dates that are in both, and all moved the same way along
 * one axis, stay in one piece: the view rolls by just that much, so moving a
 * four week grid on by a week takes the first row out as the new last row comes
 * in. Otherwise the whole box is swapped for the next along `axis`, a `gap` away. Later dates
 * come from the right or from below, earlier ones from the left or from above.
 */
export function dateSlide(before: readonly DateBox[], after: readonly DateBox[], box: { width: number, height: number, gap: number, axis: 'x' | 'y' }): DateSlide | null {
  const from = earliest(before)
  const to = earliest(after)
  if (!from || !to || from === to) return null

  const next = new Map(after.map(day => [day.date, day]))
  const shared = before.filter(day => next.has(day.date))
  const first = shared[0]
  if (first) {
    const x = next.get(first.date)!.x - first.x
    const y = next.get(first.date)!.y - first.y
    const together = shared.every((day) => {
      const moved = next.get(day.date)!
      return Math.abs(moved.x - day.x - x) <= TOLERANCE && Math.abs(moved.y - day.y - y) <= TOLERANCE
    })
    const alongX = Math.abs(x) > TOLERANCE
    const alongY = Math.abs(y) > TOLERANCE
    if (together && alongX !== alongY) {
      if (alongY) {
        return {
          x: 0,
          y,
          clip: y < 0
            ? { ...NO_CLIP, bottom: box.height - Math.min(...shared.map(day => day.y)) }
            : { ...NO_CLIP, top: Math.max(...shared.map(day => day.y + day.height)) },
        }
      }
      return {
        x,
        y: 0,
        clip: x < 0
          ? { ...NO_CLIP, right: box.width - Math.min(...shared.map(day => day.x)) }
          : { ...NO_CLIP, left: Math.max(...shared.map(day => day.x + day.width)) },
      }
    }
  }

  const direction = to > from ? -1 : 1
  return box.axis === 'x'
    ? { x: direction * (box.width + box.gap), y: 0, clip: NO_CLIP }
    : { x: 0, y: direction * (box.height + box.gap), clip: NO_CLIP }
}
