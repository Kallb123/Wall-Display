import { PERSON_PREFERENCE_KEYS } from '../../shared/settings'
import type { PersonPreferences, PersonPreferencesEntry, PreferencesUpdate } from '../../shared/settings'
import { LARGE_TEXT_CONTRAST, contrastRatio } from './contrast'
import type { Rgb } from './contrast'

// Picking a person's colour on the People tab: the palette to choose from, and
// the checks the editor shows beside it (is the letter in their circle still
// readable, and is the colour too close to someone else's). Pure: no Nuxt or
// Vue imports.

/**
 * Colours that sit well on the wall: mid tones, so the dark letter in a
 * person's circle reads on every one, and the bar mixed from it into the page
 * keeps its text readable in both themes. The first six are the dev config's.
 */
export const PERSON_PALETTE: readonly { colour: string, label: string }[] = [
  { colour: '#C67139', label: 'Terracotta' },
  { colour: '#7A8A5E', label: 'Olive' },
  { colour: '#D27FA0', label: 'Rose' },
  { colour: '#5F94C4', label: 'Sky' },
  { colour: '#9A7BC4', label: 'Lavender' },
  { colour: '#D9A93F', label: 'Mustard' },
  { colour: '#E07A6A', label: 'Coral' },
  { colour: '#C9607E', label: 'Berry' },
  { colour: '#C9A97A', label: 'Sand' },
  { colour: '#8FAE7E', label: 'Sage' },
  { colour: '#6BA368', label: 'Leaf' },
  { colour: '#4F9D96', label: 'Teal' },
  { colour: '#62AFC9', label: 'Lagoon' },
  { colour: '#D98FD0', label: 'Orchid' },
  { colour: '#B0709F', label: 'Plum' },
  { colour: '#8E95A3', label: 'Slate' },
]

/** The letter in a person's circle, on any colour: `--color-neutral-900` in tokens.css. */
const BADGE_TEXT: Rgb = [0x2E, 0x2B, 0x25]

/**
 * A colour as typed, as `#RRGGBB` in capitals, or null when it isn't one.
 * Takes it with or without the `#`, and the three-digit short form.
 */
export function normaliseHex(text: string): string | null {
  const bare = text.trim().replace(/^#/, '')
  if (/^[0-9a-f]{6}$/i.test(bare)) return `#${bare.toUpperCase()}`
  if (/^[0-9a-f]{3}$/i.test(bare)) return `#${[...bare].map(digit => digit + digit).join('').toUpperCase()}`
  return null
}

/** `#RRGGBB` as its three channels. */
export function hexToRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1, 7), 16)
  return [(value >> 16) & 0xFF, (value >> 8) & 0xFF, value & 0xFF]
}

/** The contrast of the letter in a person's circle on `colour`. */
export function badgeContrast(colour: string): number {
  return contrastRatio(hexToRgb(colour), BADGE_TEXT)
}

/** Whether the letter in a person's circle reads on `colour` (WCAG's large text: the letter is bold and at least 20 px on the wall). */
export function badgeReadable(colour: string): boolean {
  return badgeContrast(colour) >= LARGE_TEXT_CONTRAST
}

/** An sRGB colour in OKLab, where distance is roughly how different two colours look. */
function oklab([red, green, blue]: Rgb): [number, number, number] {
  const linear = (channel: number) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  const [r, g, b] = [linear(red), linear(green), linear(blue)]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ]
}

/** How different two `#RRGGBB` colours look: 0 for the same, about 0.4 for black and white. */
export function colourDistance(a: string, b: string): number {
  const [la, aa, ba] = oklab(hexToRgb(a))
  const [lb, ab, bb] = oklab(hexToRgb(b))
  return Math.hypot(la - lb, aa - ab, ba - bb)
}

/** Closer than this, two people's bars are hard to tell apart on the wall. */
export const TOO_CLOSE = 0.06

/** The other person whose colour looks most like `colour`, if any is closer than `TOO_CLOSE`. */
export function lookalikeOf<P extends { colour: string }>(colour: string, others: readonly P[]): P | null {
  let best: { person: P, distance: number } | null = null
  for (const person of others) {
    const distance = colourDistance(colour, person.colour)
    if (distance < TOO_CLOSE && (!best || distance < best.distance)) best = { person, distance }
  }
  return best?.person ?? null
}

/** Whether `text` is one character, as the config takes an initial (an emoji counts as one). */
export function isOneCharacter(text: string): boolean {
  return [...text].length === 1 && text.trim() !== ''
}

/** The first palette colour nobody in `people` has, or the first one when all are taken. */
export function firstFreeColour(people: readonly { colour: string }[]): string {
  const taken = new Set(people.map(person => person.colour.toUpperCase()))
  return (PERSON_PALETTE.find(swatch => !taken.has(swatch.colour)) ?? PERSON_PALETTE[0]!).colour
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, index) => item === b[index])

/**
 * The body that saves `draft` for a person: the keys that differ from what is
 * in force (a name with spaces round it is the name without them), or null
 * when it changes nothing.
 */
export function personUpdate(entry: Pick<PersonPreferencesEntry, 'values'>, draft: PersonPreferences): PreferencesUpdate<PersonPreferences> | null {
  const set: Partial<PersonPreferences> = {}
  for (const key of PERSON_PREFERENCE_KEYS) {
    if (key === 'aliases') {
      if (!sameList(draft.aliases, entry.values.aliases)) set.aliases = [...draft.aliases]
    } else if (key === 'name') {
      if (draft.name.trim() !== entry.values.name) set.name = draft.name.trim()
    } else if (draft[key] !== entry.values[key]) {
      set[key] = draft[key]
    }
  }
  return Object.keys(set).length > 0 ? { set } : null
}
