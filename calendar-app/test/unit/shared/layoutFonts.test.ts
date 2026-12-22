import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { WALL_FONTS } from '../../../shared/fonts'
import { customLayoutInputSchema } from '../../../shared/layouts'
import type { CustomLayoutInput, LayoutComponent, LayoutFonts } from '../../../shared/layouts'
import { fontKeysFor, highlightFontStyle, wallFontFamily, layoutFontStyle, setLayoutFont } from '../../../app/utils/layoutFonts'
import { inputOf } from '../../../app/utils/layoutEditor'

// A layout's own fonts for its clock and day numbers: the schema, the editor's
// setter, and the CSS variables the views read.

const arrangement = (component: LayoutComponent) => ({ rows: [{ size: 1, panes: [{ component, size: 1 }] }] })
const body = (fonts?: LayoutFonts): CustomLayoutInput => ({ name: 'Hall', landscape: arrangement('month'), portrait: arrangement('month'), options: {}, photo_feed: null, ...(fonts && { fonts }) })

const problem = (input: unknown) => {
  const parsed = customLayoutInputSchema.safeParse(input)
  return parsed.success ? null : `${parsed.error.issues[0]!.path.join('.')}: ${parsed.error.issues[0]!.message}`
}

describe('a layout\'s fonts', () => {
  it('can be left out, or set one at a time', () => {
    expect(customLayoutInputSchema.parse(body())).toEqual(body())
    expect(customLayoutInputSchema.parse(body({ clock: 'orbitron' }))).toEqual(body({ clock: 'orbitron' }))
    expect(problem(body({ clock: 'orbitron', day_numbers: 'caveat' }))).toBeNull()
  })

  it('are only the bundled ones', () => {
    expect(problem(body({ clock: 'Comic Sans' as never }))).toMatch(/^fonts\.clock: must be caprasimo, .* or vt323$/)
    expect(problem({ ...body(), fonts: { titles: 'caveat' } })).toMatch(/^fonts: /)
  })

  it('each have a family in the stylesheet', () => {
    const css = readFileSync(new URL('../../../app/assets/number-fonts.css', import.meta.url), 'utf8')
    for (const font of WALL_FONTS) {
      expect(css).toContain(`font-family: ${wallFontFamily(font).split(',')[0]};`)
      expect(css).toContain(`@fontsource/${font}/files/`)
    }
  })

  it('become a CSS variable each, and nothing where the theme\'s is used', () => {
    expect(layoutFontStyle(undefined)).toEqual({})
    expect(layoutFontStyle({ day_numbers: 'fredoka' })).toEqual({ '--font-day-number': '\'Numbers Fredoka\', var(--font-display)' })
    expect(Object.keys(layoutFontStyle({ clock: 'vt323', day_numbers: 'fredoka' }))).toEqual(['--font-clock', '--font-day-number'])
  })

  it('are offered only for what the layout shows', () => {
    expect(fontKeysFor(['week', 'photo'])).toEqual(['clock', 'day_numbers'])
    expect(fontKeysFor(['agenda', 'tiles'])).toEqual(['clock'])
    expect(fontKeysFor(['night'])).toEqual(['clock'])
    expect(fontKeysFor(['days'])).toEqual(['day_numbers'])
    expect(fontKeysFor(['stars', 'tiles'])).toEqual([])
  })
})

describe('a display\'s highlight font', () => {
  it('replaces the display face, without naming the variable in its own value, and is nothing for the usual one', () => {
    expect(highlightFontStyle('orbitron')).toEqual({ '--font-display': '\'Numbers Orbitron\', \'Caprasimo\', \'Georgia\', serif' })
    expect(highlightFontStyle('caprasimo')).toEqual({})
    expect(highlightFontStyle(undefined)).toEqual({})
  })
})

describe('setLayoutFont', () => {
  it('keeps only the fonts that are set, and none at all once both are the theme\'s', () => {
    const one = setLayoutFont(body(), 'clock', 'bebas-neue')
    const two = setLayoutFont(one, 'day_numbers', 'caveat')
    expect(two.fonts).toEqual({ clock: 'bebas-neue', day_numbers: 'caveat' })
    expect(one.fonts).toEqual({ clock: 'bebas-neue' })
    const back = setLayoutFont(setLayoutFont(two, 'clock', null), 'day_numbers', null)
    expect(back).toEqual(body())
    expect(back).not.toHaveProperty('fonts')
    expect(setLayoutFont(back, 'clock', null)).toBe(back)
  })

  it('survives being opened in the editor', () => {
    const saved = { ...body({ clock: 'orbitron' }), photo_feed: null, id: 'hall', created_at: '', updated_at: '' }
    expect(inputOf(saved)).toEqual(body({ clock: 'orbitron' }))
  })
})
