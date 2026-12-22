// The fonts the wall can be drawn in. All are bundled, so they work with no
// internet; what each looks like is in `app/assets/number-fonts.css`. A display
// has one for its highlights (`highlight_font`), and a layout can choose its own
// for its clock and its day numbers (`fonts`, shared/layouts.ts). Pure data, so
// the config's schema, the server and the pages share it.

/** The first two are the theme's own: Caprasimo for highlights, and Figtree for the text. */
export const WALL_FONTS = ['caprasimo', 'figtree', 'fredoka', 'righteous', 'bebas-neue', 'dm-serif-display', 'caveat', 'space-mono', 'orbitron', 'vt323'] as const
export type WallFont = (typeof WALL_FONTS)[number]

/** The font of a display's highlights when nothing is chosen, and what the client uses for settings cached before `highlight_font` existed. */
export const DEFAULT_HIGHLIGHT_FONT: WallFont = 'caprasimo'
