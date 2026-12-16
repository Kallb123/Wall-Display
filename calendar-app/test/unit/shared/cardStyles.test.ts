import { describe, expect, it } from 'vitest'
import { customLayoutInputSchema, DEFAULT_PANE_OPTIONS, paneOptions } from '../../../shared/layouts'
import type { CustomLayoutInput, LayoutComponent, LayoutOptions } from '../../../shared/layouts'
import { setPaneCardStyle } from '../../../app/utils/layoutEditor'

// What a layout draws its cards on: the Tiles pane's `card_style` and the photo
// pane's `overlay_style`, each the theme's tile colour or glass, in the schema
// and the editor's setter.

const arrangement = (...components: LayoutComponent[]) => ({ rows: [{ size: 1, panes: components.map(component => ({ component, size: 1 })) }] })
const body = (options: LayoutOptions = {}, ...components: LayoutComponent[]): CustomLayoutInput => {
  const shown = components.length > 0 ? components : ['photo', 'tiles'] as LayoutComponent[]
  return { name: 'Hall', landscape: arrangement(...shown), portrait: arrangement(...shown), options, photo_feed: null }
}

const problem = (input: unknown) => {
  const parsed = customLayoutInputSchema.safeParse(input)
  return parsed.success ? null : `${parsed.error.issues[0]!.path.join('.')}: ${parsed.error.issues[0]!.message}`
}

describe('the card style options', () => {
  it('start as they always were: tiles on the theme, the photo\'s overlays on glass', () => {
    expect(DEFAULT_PANE_OPTIONS.card_style).toBe('theme')
    expect(DEFAULT_PANE_OPTIONS.overlay_style).toBe('glass')
    expect(paneOptions(body({ tiles: { card_style: 'glass' }, photo: { overlay_style: 'theme' } }), 'tiles').card_style).toBe('glass')
  })

  it('take theme or glass', () => {
    expect(problem(body({ tiles: { card_style: 'glass' }, photo: { overlay_style: 'theme' } }))).toBeNull()
    expect(problem(body({ tiles: { card_style: 'frosted' as never } }))).toBe('options.tiles.card_style: must be theme or glass')
    expect(problem(body({ photo: { overlay_style: 'clear' as never } }))).toBe('options.photo.overlay_style: must be theme or glass')
  })

  it('are each set on their own pane only', () => {
    expect(problem(body({ photo: { card_style: 'glass' } }))).toBe('options.photo.card_style: must not be set on a photo pane')
    expect(problem(body({ tiles: { overlay_style: 'theme' } }))).toBe('options.tiles.overlay_style: must not be set on a tiles pane')
    expect(problem(body({ week: { card_style: 'glass' } }, 'week'))).toBe('options.week.card_style: must not be set on a week pane')
  })
})

describe('setPaneCardStyle', () => {
  it('keeps only a style that differs from the pane\'s default', () => {
    let input = setPaneCardStyle(body(), 'card_style', 'glass')
    input = setPaneCardStyle(input, 'overlay_style', 'theme')
    expect(input.options).toEqual({ tiles: { card_style: 'glass' }, photo: { overlay_style: 'theme' } })
    expect(problem(input)).toBeNull()

    input = setPaneCardStyle(input, 'card_style', 'theme')
    input = setPaneCardStyle(input, 'overlay_style', 'glass')
    expect(input.options).toEqual({})
    expect(setPaneCardStyle(input, 'overlay_style', 'glass')).toBe(input)
  })

  it('changes nothing on a layout without the pane', () => {
    const week = body({}, 'week')
    expect(setPaneCardStyle(week, 'card_style', 'glass')).toBe(week)
    expect(setPaneCardStyle(week, 'overlay_style', 'theme')).toBe(week)
  })
})
