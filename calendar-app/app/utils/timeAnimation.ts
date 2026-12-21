import type { TimeAnimation } from '../../shared/layouts'

// How the digits of the photo frame's clock change: the parts of it that are
// not drawing. Pure: no Nuxt or Vue imports.

/** How long each style takes to change a digit, in milliseconds. The keyframes in `AnimatedDigit.vue` are given it, so the two can't disagree. */
export const TIME_ANIMATION_MS: Record<TimeAnimation, number> = {
  none: 0,
  fade: 900,
  slide: 700,
  roll: 1400,
  flip: 700,
}

const isDigit = (character: string): boolean => /^\d$/.test(character)

/**
 * The digits that pass as a wheel rolls from one to the other: a whole turn and
 * then on to the new one, both ends included. A minute is only ever one step on,
 * which without the whole turn would look just like the slide.
 */
export function rollDigits(from: string, to: string): string[] {
  if (!isDigit(from) || !isDigit(to)) return [from, to]
  const start = Number(from)
  const steps = 10 + (Number(to) - start + 10) % 10
  return Array.from({ length: steps + 1 }, (_, step) => String((start + step) % 10))
}

/** Whether a blinking colon is lit at `ms` (since the epoch): on for one second, off for the next. */
export const colonLit = (ms: number): boolean => Math.floor(ms / 1000) % 2 === 0

/** How long from `ms` until the next second begins: from 1 to 1000. */
export const untilNextSecond = (ms: number): number => 1000 - (ms % 1000)
