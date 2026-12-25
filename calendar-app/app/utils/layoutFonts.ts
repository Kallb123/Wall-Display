import { DEFAULT_HIGHLIGHT_FONT } from '../../shared/fonts'
import type { WallFont } from '../../shared/fonts'
import type { CustomLayoutInput, LayoutComponent, LayoutFontKey, LayoutFonts } from '../../shared/layouts'
import { LAYOUT_FONT_KEYS } from '../../shared/layouts'

// How a layout's own fonts reach what it draws. The layout sets a CSS variable
// for each font it chooses, and the views draw their clock and their day numbers
// in it where it is set, and in the theme's font where it is not
// (`var(--font-clock, var(--font-display))`). A display's highlight font replaces
// `--font-display` itself for everything on its wall. The fonts themselves are in
// app/assets/number-fonts.css.

/** Each font's family in `number-fonts.css`, and the word for it. */
const FONTS: Record<WallFont, { family: string, label: string }> = {
  'caprasimo': { family: 'Numbers Caprasimo', label: 'Caprasimo' },
  'figtree': { family: 'Numbers Figtree', label: 'Figtree' },
  'fredoka': { family: 'Numbers Fredoka', label: 'Fredoka' },
  'righteous': { family: 'Numbers Righteous', label: 'Righteous' },
  'bebas-neue': { family: 'Numbers Bebas Neue', label: 'Bebas Neue' },
  'dm-serif-display': { family: 'Numbers DM Serif Display', label: 'DM Serif' },
  'caveat': { family: 'Numbers Caveat', label: 'Caveat' },
  'space-mono': { family: 'Numbers Space Mono', label: 'Space Mono' },
  'orbitron': { family: 'Numbers Orbitron', label: 'Orbitron' },
  'vt323': { family: 'Numbers VT323', label: 'VT323' },
}

/** The CSS variable each of a layout's fonts sets. */
const FONT_VARIABLES: Record<LayoutFontKey, string> = {
  clock: '--font-clock',
  day_numbers: '--font-day-number',
}

export const LAYOUT_FONT_KEY_LABELS: Record<LayoutFontKey, string> = {
  clock: 'Clock',
  day_numbers: 'Day numbers',
}

/** The components that draw a clock, and those that draw day numbers: what each font has any effect on. */
const FONT_COMPONENTS: Record<LayoutFontKey, readonly LayoutComponent[]> = {
  clock: ['photo', 'agenda', 'night'],
  day_numbers: ['month', 'week', 'week_parts', 'days', 'today'],
}

/** The fonts worth choosing for a layout of these components, in order. */
export const fontKeysFor = (components: readonly LayoutComponent[]): LayoutFontKey[] =>
  LAYOUT_FONT_KEYS.filter(key => FONT_COMPONENTS[key].some(component => components.includes(component)))

export const wallFontLabel = (font: WallFont | null): string => font ? FONTS[font].label : 'Theme'

/** A font as a CSS `font-family`, with the theme's display font behind it until it has loaded. */
export const wallFontFamily = (font: WallFont): string => `'${FONTS[font].family}', var(--font-display)`

/**
 * A display's highlight font as an inline CSS variable, for the wall's stage:
 * the `--font-display` that titles, clocks, greetings and the tiles' values are
 * drawn in. The usual one sets nothing. Named with its fallbacks in full, because
 * a variable can't fall back on itself.
 */
export function highlightFontStyle(font: WallFont | undefined): Record<string, string> {
  return font && font !== DEFAULT_HIGHLIGHT_FONT ? { '--font-display': `'${FONTS[font].family}', 'Caprasimo', 'Georgia', serif` } : {}
}

/** A layout's fonts as inline CSS variables, for the element the layout is drawn in. A font that is the theme's sets nothing. */
export function layoutFontStyle(fonts: LayoutFonts | undefined): Record<string, string> {
  return Object.fromEntries(LAYOUT_FONT_KEYS.flatMap((key) => {
    const font = fonts?.[key]
    return font ? [[FONT_VARIABLES[key], wallFontFamily(font)]] : []
  }))
}

/** Sets a layout's font, or gives it back to the theme (null). Only fonts that are set are kept, and a layout with none has no `fonts`. */
export function setLayoutFont(input: CustomLayoutInput, key: LayoutFontKey, font: WallFont | null): CustomLayoutInput {
  if ((input.fonts?.[key] ?? null) === font) return input
  const { fonts: current, ...rest } = input
  const fonts: LayoutFonts = { ...current }
  if (font) fonts[key] = font
  else Reflect.deleteProperty(fonts, key)
  return Object.keys(fonts).length > 0 ? { ...rest, fonts } : rest
}
