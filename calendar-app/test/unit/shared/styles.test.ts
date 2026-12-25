import { describe, expect, it } from 'vitest'
import { ALL_SOFT, PANE_STYLES, paneStyle, resolveStyles, STYLE_LABELS, STYLED_COMPONENTS, STYLED_COMPONENT_LABELS, STYLES } from '../../../shared/styles'

describe('resolveStyles', () => {
  it('gives every view the display style', () => {
    expect(resolveStyles('soft')).toEqual({ month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' })
    expect(Object.keys(resolveStyles('classic'))).toEqual([...STYLED_COMPONENTS])
    expect(Object.values(resolveStyles('classic'))).toEqual(STYLED_COMPONENTS.map(() => 'classic'))
  })

  it('lets a view have a style of its own', () => {
    expect(resolveStyles('classic', { week: 'soft' })).toEqual({ month: 'classic', week: 'soft', week_parts: 'classic', agenda: 'classic', days: 'classic', today: 'classic', stars: 'classic' })
    expect(resolveStyles('soft', { month: 'classic' }).month).toBe('classic')
  })

  it('takes no overrides as none', () => {
    expect(resolveStyles('classic', {})).toEqual(resolveStyles('classic'))
  })
})

describe('paneStyle', () => {
  it('follows the wall for display and is fixed otherwise', () => {
    expect(paneStyle('classic', 'display')).toBe('classic')
    expect(paneStyle('soft', 'display')).toBe('soft')
    expect(paneStyle('soft', 'classic')).toBe('classic')
    expect(paneStyle('classic', 'soft')).toBe('soft')
  })
})

describe('ALL_SOFT', () => {
  it('is every view in Soft, and frozen', () => {
    expect(ALL_SOFT).toEqual(resolveStyles('soft'))
    expect(Object.isFrozen(ALL_SOFT)).toBe(true)
  })
})

describe('labels', () => {
  it('cover every style, pane style and styled view', () => {
    expect(Object.keys(STYLE_LABELS)).toEqual([...STYLES])
    expect(PANE_STYLES).toEqual(['display', 'soft', 'classic'])
    expect(Object.keys(STYLED_COMPONENT_LABELS)).toEqual([...STYLED_COMPONENTS])
  })
})
