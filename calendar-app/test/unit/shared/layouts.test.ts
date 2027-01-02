import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DAY_GRID, DEFAULT_PANE_OPTIONS, DEFAULT_STAR_GRID, layoutShowsStars, LAYOUT_COMPONENTS, OVERLAY_SIZES, PANE_CORNERS, PANE_OPTIONS, PANE_OPTION_KEYS, PANE_SIZES, PANE_SIZE_KEYS, PHOTO_FRAME_OPTIONS, TIME_ANIMATIONS, customLayoutInputSchema, customLayoutSchema, layoutComponents, layoutHas, layoutIdSchema, layoutShowsCalendar,
  layoutDayGrids, layoutPhotoFeed, layoutShowsMonth, layoutShowsPhotos, layoutShowsWeek, layoutSummary, paneOptions, transposeArrangement, viewShowsMonth, viewShowsPhotos, viewShowsWeek,
} from '../../../shared/layouts'
import { isStyledComponent } from '../../../shared/styles'
import type { CustomLayout, CustomLayoutInput, LayoutArrangement, LayoutComponent, LayoutRow } from '../../../shared/layouts'

const row = (size: number, ...panes: [LayoutComponent, number][]): LayoutRow => ({ size, panes: panes.map(([component, paneSize]) => ({ component, size: paneSize })) })

const photoWeek: CustomLayoutInput = {
  name: 'Photo and week',
  landscape: { rows: [row(1, ['photo', 2], ['week', 3])] },
  portrait: { rows: [row(1, ['photo', 1]), row(2, ['week', 1])] },
  options: {},
}

function stored(input: CustomLayoutInput = photoWeek): CustomLayout {
  return { id: 'photo-and-week', ...input, photo_feed: null, created_at: '2026-10-28T12:00:00.000Z', updated_at: '2026-10-28T12:00:00.000Z' }
}

/** The first problem the schema finds, as `path: message`. */
function problem(value: unknown): string | undefined {
  const result = customLayoutInputSchema.safeParse(value)
  if (result.success) return undefined
  const issue = result.error.issues[0]!
  return `${issue.path.join('.')}: ${issue.message}`
}

describe('layoutIdSchema', () => {
  it('takes slugs and nothing else', () => {
    expect(layoutIdSchema.safeParse('kitchen-2').success).toBe(true)
    for (const bad of ['', 'Kitchen', '-kitchen', 'kitchen wall', 'a'.repeat(65)]) expect(layoutIdSchema.safeParse(bad).success, bad).toBe(false)
  })
})

describe('customLayoutInputSchema', () => {
  it('accepts a layout and trims its name', () => {
    const parsed = customLayoutInputSchema.parse({ ...photoWeek, name: '  Kitchen  ' })
    expect(parsed.name).toBe('Kitchen')
    expect(parsed.landscape).toEqual(photoWeek.landscape)
  })

  it('refuses an empty or too long name', () => {
    expect(problem({ ...photoWeek, name: '   ' })).toBe('name: must not be empty')
    expect(problem({ ...photoWeek, name: 'x'.repeat(61) })).toBe('name: must be at most 60 characters')
    expect(customLayoutInputSchema.safeParse({ ...photoWeek, name: 'x'.repeat(60) }).success).toBe(true)
  })

  it('refuses an unknown field, at any level', () => {
    expect(customLayoutInputSchema.safeParse({ ...photoWeek, id: 'x' }).success).toBe(false)
    const withExtra = structuredClone(photoWeek) as unknown as { landscape: { rows: { colour?: string }[] } }
    withExtra.landscape.rows[0]!.colour = 'red'
    expect(customLayoutInputSchema.safeParse(withExtra).success).toBe(false)
  })

  it('needs between one and four rows', () => {
    expect(problem({ ...photoWeek, landscape: { rows: [] } })).toBe('landscape.rows: must have at least one row')
    const five = { rows: [row(1, ['month', 1]), row(1, ['week', 1]), row(1, ['agenda', 1]), row(1, ['photo', 1]), row(1, ['week_parts', 1])] }
    expect(problem({ ...photoWeek, landscape: five })).toBe('landscape.rows: must have at most 4 rows')
  })

  it('needs between one and four panes in a row', () => {
    expect(problem({ ...photoWeek, landscape: { rows: [{ size: 1, panes: [] }] } })).toBe('landscape.rows.0.panes: must have at least one pane')
    const five = { rows: [row(1, ['month', 1], ['week', 1], ['agenda', 1], ['photo', 1], ['week_parts', 1])] }
    expect(problem({ ...photoWeek, landscape: five })).toBe('landscape.rows.0.panes: must have at most 4 panes')
  })

  it('takes whole sizes from 1 to 4', () => {
    for (const bad of [0, 5, 1.5, -1]) {
      expect(problem({ ...photoWeek, landscape: { rows: [row(bad, ['photo', 2], ['week', 3])] } }), String(bad)).toMatch(/^landscape\.rows\.0\.size: /)
      expect(problem({ ...photoWeek, landscape: { rows: [row(1, ['photo', bad], ['week', 3])] } }), String(bad)).toMatch(/^landscape\.rows\.0\.panes\.0\.size: /)
    }
    expect(problem({ ...photoWeek, landscape: { rows: [row(4, ['photo', 4], ['week', 1])] } })).toBeUndefined()
  })

  it('refuses a component that is not one a layout can place', () => {
    expect(problem({ ...photoWeek, landscape: { rows: [row(1, ['clock' as LayoutComponent, 1], ['week', 1])] } })).toMatch(/^landscape\.rows\.0\.panes\.0\.component: must be month, week/)
  })

  it('refuses a component twice in one arrangement, naming the second', () => {
    const twice = { rows: [row(1, ['week', 1], ['week', 1], ['photo', 1])] }
    expect(problem({ ...photoWeek, landscape: twice })).toBe('landscape.rows.0.panes.1.component: must not be used twice (week is already in the landscape arrangement)')
    const across = { rows: [row(1, ['photo', 1]), row(1, ['photo', 1]), row(1, ['week', 1])] }
    expect(problem({ ...photoWeek, portrait: across })).toMatch(/^portrait\.rows\.1\.panes\.0\.component: must not be used twice/)
  })

  it('needs both arrangements to hold the same components', () => {
    const lacking = { ...photoWeek, portrait: { rows: [row(1, ['photo', 1])] } }
    expect(problem(lacking)).toBe('portrait: must show the same components as landscape (they differ on week)')
    const other = { ...photoWeek, portrait: { rows: [row(1, ['photo', 1]), row(1, ['agenda', 1]), row(1, ['week', 1])] } }
    expect(problem(other)).toBe('portrait: must show the same components as landscape (they differ on agenda)')
  })

  it('accepts the same components in a different order and shape', () => {
    const grid: CustomLayoutInput = {
      name: 'Grid',
      landscape: { rows: [row(1, ['month', 1], ['week', 1]), row(1, ['agenda', 1], ['photo', 1])] },
      portrait: { rows: [row(1, ['photo', 2]), row(2, ['agenda', 1], ['week', 1]), row(1, ['month', 1])] },
    }
    expect(customLayoutInputSchema.safeParse(grid).success).toBe(true)
  })
})

describe('customLayoutSchema', () => {
  it('accepts a stored layout', () => {
    expect(customLayoutSchema.parse(stored())).toEqual(stored())
  })

  it('needs a good id and real timestamps', () => {
    expect(customLayoutSchema.safeParse({ ...stored(), id: 'Not An Id' }).success).toBe(false)
    expect(customLayoutSchema.safeParse({ ...stored(), created_at: 'yesterday' }).success).toBe(false)
    expect(customLayoutSchema.safeParse({ ...stored(), updated_at: undefined }).success).toBe(false)
  })

  it('applies the same rules as the input', () => {
    expect(customLayoutSchema.safeParse({ ...stored(), portrait: { rows: [row(1, ['photo', 1])] } }).success).toBe(false)
  })
})

describe('layoutComponents', () => {
  it('lists an arrangement\'s components in the canonical order', () => {
    const arrangement: LayoutArrangement = { rows: [row(1, ['photo', 1], ['agenda', 1]), row(1, ['month', 1])] }
    expect(layoutComponents(arrangement)).toEqual(['month', 'agenda', 'photo'])
  })

  it('lists a layout\'s, without repeats', () => {
    expect(layoutComponents(photoWeek)).toEqual(['week', 'photo'])
    expect(layoutComponents(photoWeek)).toEqual(LAYOUT_COMPONENTS.filter(c => c === 'week' || c === 'photo'))
  })
})

describe('layout questions', () => {
  const summary = (...components: LayoutComponent[]) => ({ id: 'x', name: 'X', components })

  it('answers what a layout shows', () => {
    expect(layoutHas(summary('week'), 'week')).toBe(true)
    expect(layoutHas(summary('week'), 'month')).toBe(false)
    expect(layoutShowsWeek(summary('week'))).toBe(true)
    expect(layoutShowsWeek(summary('week_parts'))).toBe(true)
    expect(layoutShowsWeek(summary('month', 'agenda', 'photo'))).toBe(false)
    expect(layoutShowsMonth(summary('month'))).toBe(true)
    expect(layoutShowsMonth(summary('week'))).toBe(false)
    expect(layoutShowsPhotos(summary('photo'))).toBe(true)
    expect(layoutShowsPhotos(summary('month'))).toBe(false)
  })

  it('counts every component but the photo as calendar', () => {
    for (const component of ['month', 'week', 'week_parts', 'agenda'] as const) expect(layoutShowsCalendar(summary(component)), component).toBe(true)
    expect(layoutShowsCalendar(summary('photo'))).toBe(false)
  })
})

describe('a layout\'s photo feed', () => {
  it('is optional in what is sent and null once parsed', () => {
    expect(customLayoutInputSchema.parse(photoWeek).photo_feed).toBeNull()
    expect(customLayoutInputSchema.parse({ ...photoWeek, photo_feed: null }).photo_feed).toBeNull()
    expect(customLayoutInputSchema.parse({ ...photoWeek, photo_feed: 'mountains' }).photo_feed).toBe('mountains')
  })

  it('must look like a feed id', () => {
    expect(problem({ ...photoWeek, photo_feed: 'Not A Feed' })).toMatch(/^photo_feed: /)
    expect(problem({ ...photoWeek, photo_feed: '' })).toMatch(/^photo_feed: /)
  })

  it('is read from a stored layout, and a stored layout without one has none', () => {
    expect(customLayoutSchema.parse({ ...stored(), photo_feed: 'unsplash' }).photo_feed).toBe('unsplash')
    const { photo_feed: _none, ...older } = stored()
    expect(customLayoutSchema.parse(older).photo_feed).toBeNull()
  })

  it('is on the summary', () => {
    expect(layoutSummary({ ...stored(), photo_feed: 'unsplash' }).photo_feed).toBe('unsplash')
  })

  it('is kept only by a layout with a photo pane', () => {
    expect(layoutPhotoFeed({ ...photoWeek, photo_feed: 'unsplash' })).toBe('unsplash')
    expect(layoutPhotoFeed(photoWeek)).toBeNull()
    const noPhoto = { ...photoWeek, landscape: { rows: [row(1, ['week', 1])] }, portrait: { rows: [row(1, ['week', 1])] }, photo_feed: 'unsplash' }
    expect(layoutPhotoFeed(noPhoto)).toBeNull()
  })
})

describe('layoutSummary', () => {
  it('keeps the id and name and the components of both arrangements', () => {
    expect(layoutSummary(stored())).toEqual({ id: 'photo-and-week', name: 'Photo and week', components: ['week', 'photo'], photo_feed: null })
  })
})

describe('the view helpers', () => {
  const withPhoto = layoutSummary(stored())
  const calendarOnly = { id: 'cal', name: 'Cal', components: ['month', 'agenda'] as LayoutComponent[] }

  it('follows the built-in views without a layout', () => {
    expect(viewShowsPhotos('photo', null)).toBe(true)
    expect(viewShowsPhotos('week_photo', undefined)).toBe(true)
    expect(viewShowsPhotos('month', withPhoto)).toBe(false)
    expect(viewShowsWeek('week_parts', null)).toBe(true)
    expect(viewShowsWeek('month', withPhoto)).toBe(false)
    expect(viewShowsMonth('month', null)).toBe(true)
    expect(viewShowsMonth('week', null)).toBe(false)
  })

  it('looks into the layout for the custom view', () => {
    expect(viewShowsPhotos('custom', withPhoto)).toBe(true)
    expect(viewShowsPhotos('custom', calendarOnly)).toBe(false)
    expect(viewShowsWeek('custom', withPhoto)).toBe(true)
    expect(viewShowsWeek('custom', calendarOnly)).toBe(false)
    expect(viewShowsMonth('custom', calendarOnly)).toBe(true)
    expect(viewShowsMonth('custom', withPhoto)).toBe(false)
  })

  it('shows nothing for custom with no layout', () => {
    expect(viewShowsPhotos('custom', null)).toBe(false)
    expect(viewShowsWeek('custom', undefined)).toBe(false)
    expect(viewShowsMonth('custom', null)).toBe(false)
  })
})

describe('transposeArrangement', () => {
  /** Whatever the shape, the result must be a valid layout with the same components. */
  function expectValid(landscape: LayoutArrangement, portrait: LayoutArrangement) {
    const result = customLayoutInputSchema.safeParse({ name: 'T', landscape, portrait })
    expect(result.error?.issues).toBeUndefined()
    expect(layoutComponents(portrait)).toEqual(layoutComponents(landscape))
  }

  it('turns a row of panes into a column of rows: photo beside week becomes photo above week', () => {
    const landscape: LayoutArrangement = { rows: [row(1, ['photo', 2], ['week', 3])] }
    const portrait = transposeArrangement(landscape)
    expect(portrait).toEqual({ rows: [row(2, ['photo', 1]), row(3, ['week', 1])] })
    expectValid(landscape, portrait)
  })

  it('turns a column of rows into one row of panes', () => {
    const landscape: LayoutArrangement = { rows: [row(1, ['month', 1]), row(3, ['agenda', 1]), row(2, ['photo', 1])] }
    const portrait = transposeArrangement(landscape)
    expect(portrait).toEqual({ rows: [row(1, ['month', 1], ['agenda', 3], ['photo', 2])] })
    expectValid(landscape, portrait)
  })

  it('turns a grid by pane index', () => {
    const landscape: LayoutArrangement = { rows: [row(2, ['month', 3], ['week', 1]), row(1, ['agenda', 2], ['photo', 4])] }
    const portrait = transposeArrangement(landscape)
    expect(portrait).toEqual({ rows: [row(3, ['month', 2], ['agenda', 1]), row(4, ['week', 2], ['photo', 1])] })
    expectValid(landscape, portrait)
  })

  it('copes with a ragged grid, where some rows are shorter', () => {
    const landscape: LayoutArrangement = { rows: [row(1, ['month', 1], ['week', 2], ['agenda', 1]), row(2, ['photo', 1])] }
    const portrait = transposeArrangement(landscape)
    expect(portrait).toEqual({ rows: [row(1, ['month', 1], ['photo', 2]), row(2, ['week', 1]), row(1, ['agenda', 1])] })
    expectValid(landscape, portrait)
  })

  it('keeps a single pane as it is', () => {
    const landscape: LayoutArrangement = { rows: [row(3, ['week', 3])] }
    expect(transposeArrangement(landscape)).toEqual({ rows: [row(3, ['week', 1])] })
  })

  it('stays valid for the biggest shapes', () => {
    const four: LayoutArrangement = { rows: [row(1, ['month', 1], ['week', 1], ['agenda', 1], ['photo', 1])] }
    expectValid(four, transposeArrangement(four))
    const column: LayoutArrangement = { rows: [row(1, ['month', 1]), row(1, ['week', 1]), row(1, ['agenda', 1]), row(1, ['photo', 1])] }
    expectValid(column, transposeArrangement(column))
    const full: LayoutArrangement = { rows: [row(4, ['month', 4], ['week', 4], ['agenda', 4], ['photo', 4]), row(4, ['week_parts', 4])] }
    expectValid(full, transposeArrangement(full))
  })

  it('does not change what it is given', () => {
    const landscape: LayoutArrangement = { rows: [row(1, ['photo', 2], ['week', 3])] }
    const before = structuredClone(landscape)
    transposeArrangement(landscape)
    expect(landscape).toEqual(before)
  })
})

describe('the day grid pane', () => {
  const daysPane = (grid?: unknown, size = 1) => ({ component: 'days', size, ...(grid === undefined ? {} : { grid }) })
  const withDays = (landscapeGrid?: unknown, portraitGrid?: unknown) => ({
    name: 'Days',
    landscape: { rows: [{ size: 1, panes: [daysPane(landscapeGrid)] }] },
    portrait: { rows: [{ size: 1, panes: [daysPane(portraitGrid)] }] },
  })
  const grid = { rows: 2, columns: 4, start: 'today' }

  it('comes between the agenda and the photo, and is not a view', () => {
    expect(LAYOUT_COMPONENTS).toEqual(['month', 'week', 'week_parts', 'agenda', 'days', 'today', 'stars', 'tiles', 'tiles_2', 'tiles_3', 'tiles_4', 'photo', 'night'])
    expect(layoutShowsCalendar({ components: ['days'] })).toBe(true)
  })

  it('accepts a days pane with a grid, and keeps the grid', () => {
    const parsed = customLayoutInputSchema.parse(withDays(grid, { rows: 4, columns: 2, start: 'week' }))
    expect(parsed.landscape.rows[0]!.panes[0]!.grid).toEqual(grid)
    expect(parsed.portrait.rows[0]!.panes[0]!.grid).toEqual({ rows: 4, columns: 2, start: 'week' })
    expect(DEFAULT_DAY_GRID).toEqual({ rows: 2, columns: 4, start: 'today' })
  })

  it('needs the grid on a days pane', () => {
    expect(problem(withDays(undefined, grid))).toBe('landscape.rows.0.panes.0.grid: must have a grid (rows, columns and start) on a days pane')
    expect(problem(withDays(grid, undefined))).toBe('portrait.rows.0.panes.0.grid: must have a grid (rows, columns and start) on a days pane')
  })

  it('rejects a grid on any other pane', () => {
    const value = { ...photoWeek, landscape: { rows: [row(1, ['photo', 2])] }, portrait: { rows: [row(1, ['photo', 2])] } }
    ;(value.landscape.rows[0]!.panes[0] as { grid?: unknown }).grid = grid
    expect(problem(value)).toBe('landscape.rows.0.panes.0.grid: must not be set on a photo pane, only on a days pane')
  })

  it('holds the grid to its bounds, whole numbers and known starts', () => {
    expect(problem(withDays({ ...grid, rows: 0 }, grid))).toBe('landscape.rows.0.panes.0.grid.rows: must be from 1 to 6')
    expect(problem(withDays({ ...grid, rows: 7 }, grid))).toBe('landscape.rows.0.panes.0.grid.rows: must be from 1 to 6')
    expect(problem(withDays({ ...grid, columns: 8 }, grid))).toBe('landscape.rows.0.panes.0.grid.columns: must be from 1 to 7')
    expect(problem(withDays({ ...grid, columns: 0 }, grid))).toBe('landscape.rows.0.panes.0.grid.columns: must be from 1 to 7')
    expect(problem(withDays({ ...grid, columns: 2.5 }, grid))).toBe('landscape.rows.0.panes.0.grid.columns: must be a whole number')
    expect(problem(withDays({ ...grid, start: 'tomorrow' }, grid))).toBe('landscape.rows.0.panes.0.grid.start: must be today, week or month')
    expect(customLayoutInputSchema.safeParse(withDays({ rows: 6, columns: 7, start: 'week' }, { rows: 1, columns: 1, start: 'today' })).success).toBe(true)
  })

  it('rejects a field it does not know in the grid', () => {
    expect(customLayoutInputSchema.safeParse(withDays({ ...grid, gap: 4 }, grid)).success).toBe(false)
  })

  it('still accepts layouts stored before the day grid existed', () => {
    expect(customLayoutInputSchema.safeParse(photoWeek).success).toBe(true)
    expect(customLayoutSchema.safeParse(stored()).success).toBe(true)
  })

  it('swaps rows and columns when an arrangement is turned, in all three shapes, and keeps the start', () => {
    const days = (rows: number, columns: number, size = 1) => ({ component: 'days' as const, size, grid: { rows, columns, start: 'week' as const } })
    const turned = (input: LayoutArrangement) => transposeArrangement(input).rows.flatMap(r => r.panes).find(p => p.component === 'days')!.grid

    // One row of panes becomes a column of rows.
    expect(turned({ rows: [{ size: 1, panes: [days(2, 4), { component: 'photo', size: 1 }] }] })).toEqual({ rows: 4, columns: 2, start: 'week' })
    // A column of rows becomes one row.
    expect(turned({ rows: [{ size: 1, panes: [days(2, 4)] }, { size: 1, panes: [{ component: 'photo', size: 1 }] }] })).toEqual({ rows: 4, columns: 2, start: 'week' })
    // A true grid.
    expect(turned({ rows: [{ size: 1, panes: [days(3, 5), { component: 'photo', size: 1 }] }, { size: 1, panes: [{ component: 'agenda', size: 1 }, { component: 'week', size: 1 }] }] })).toEqual({ rows: 5, columns: 3, start: 'week' })
    // Other panes gain no grid.
    expect(transposeArrangement({ rows: [{ size: 1, panes: [days(2, 4), { component: 'photo', size: 1 }] }] }).rows[1]!.panes[0]).toEqual({ component: 'photo', size: 1 })
  })

  it('lists the grids of an arrangement or a whole layout', () => {
    const input = customLayoutInputSchema.parse(withDays(grid, { rows: 4, columns: 2, start: 'week' }))
    expect(layoutDayGrids(input.landscape)).toEqual([grid])
    expect(layoutDayGrids(input)).toEqual([grid, { rows: 4, columns: 2, start: 'week' }])
    expect(layoutDayGrids(photoWeek)).toEqual([])
  })
})

describe('the star chart pane', () => {
  const starsPane = (starGrid?: unknown, size = 1) => ({ component: 'stars', size, ...(starGrid === undefined ? {} : { star_grid: starGrid }) })
  const withStars = (landscapeGrid?: unknown, portraitGrid?: unknown) => ({
    name: 'Stars',
    landscape: { rows: [{ size: 1, panes: [starsPane(landscapeGrid)] }] },
    portrait: { rows: [{ size: 1, panes: [starsPane(portraitGrid)] }] },
  })
  const starGrid = { rows: 1, columns: 4 }

  it('comes between the day grid and the photo, and is not a calendar', () => {
    expect(LAYOUT_COMPONENTS.indexOf('stars')).toBe(LAYOUT_COMPONENTS.indexOf('today') + 1)
    expect(layoutShowsCalendar({ components: ['stars'] })).toBe(false)
    expect(layoutShowsCalendar({ components: ['stars', 'photo'] })).toBe(false)
    expect(layoutShowsCalendar({ components: ['stars', 'agenda'] })).toBe(true)
    expect(layoutShowsStars({ components: ['stars'] })).toBe(true)
    expect(layoutShowsStars({ components: ['days'] })).toBe(false)
  })

  it('accepts a stars pane with a star grid, and keeps it', () => {
    const parsed = customLayoutInputSchema.parse(withStars(starGrid, { rows: 4, columns: 1 }))
    expect(parsed.landscape.rows[0]!.panes[0]!.star_grid).toEqual(starGrid)
    expect(parsed.portrait.rows[0]!.panes[0]!.star_grid).toEqual({ rows: 4, columns: 1 })
    expect(DEFAULT_STAR_GRID).toEqual({ rows: 1, columns: 4 })
  })

  it('needs the star grid on a stars pane', () => {
    expect(problem(withStars(undefined, starGrid))).toBe('landscape.rows.0.panes.0.star_grid: must have a star grid (rows and columns) on a stars pane')
    expect(problem(withStars(starGrid, undefined))).toBe('portrait.rows.0.panes.0.star_grid: must have a star grid (rows and columns) on a stars pane')
  })

  it('rejects a star grid on any other pane, and a day grid on a stars pane', () => {
    const value = { ...photoWeek, landscape: { rows: [row(1, ['photo', 2])] }, portrait: { rows: [row(1, ['photo', 2])] } }
    ;(value.landscape.rows[0]!.panes[0] as { star_grid?: unknown }).star_grid = starGrid
    expect(problem(value)).toBe('landscape.rows.0.panes.0.star_grid: must not be set on a photo pane, only on a stars pane')
    const both = withStars(starGrid, starGrid)
    ;(both.landscape.rows[0]!.panes[0] as { grid?: unknown }).grid = { rows: 1, columns: 1, start: 'today' }
    expect(problem(both)).toBe('landscape.rows.0.panes.0.grid: must not be set on a stars pane, only on a days pane')
  })

  it('holds the star grid to its bounds and whole numbers, and refuses unknown fields', () => {
    expect(problem(withStars({ ...starGrid, rows: 0 }, starGrid))).toBe('landscape.rows.0.panes.0.star_grid.rows: must be from 1 to 6')
    expect(problem(withStars({ ...starGrid, rows: 7 }, starGrid))).toBe('landscape.rows.0.panes.0.star_grid.rows: must be from 1 to 6')
    expect(problem(withStars({ ...starGrid, columns: 7 }, starGrid))).toBe('landscape.rows.0.panes.0.star_grid.columns: must be from 1 to 6')
    expect(problem(withStars({ ...starGrid, columns: 1.5 }, starGrid))).toBe('landscape.rows.0.panes.0.star_grid.columns: must be a whole number')
    expect(customLayoutInputSchema.safeParse(withStars({ ...starGrid, start: 'today' }, starGrid)).success).toBe(false)
    expect(customLayoutInputSchema.safeParse(withStars({ rows: 6, columns: 6 }, { rows: 1, columns: 1 })).success).toBe(true)
  })

  it('takes only the title option', () => {
    expect(PANE_OPTIONS.stars).toEqual(['show_title'])
    expect(customLayoutInputSchema.safeParse({ ...withStars(starGrid, starGrid), options: { stars: { show_title: false } } }).success).toBe(true)
    expect(problem({ ...withStars(starGrid, starGrid), options: { stars: { fill_events: true } } })).toBe('options.stars.fill_events: must not be set on a stars pane')
  })

  it('swaps rows and columns when an arrangement is turned', () => {
    const stars = (rows: number, columns: number) => ({ component: 'stars' as const, size: 1, star_grid: { rows, columns } })
    const turned = (input: LayoutArrangement) => transposeArrangement(input).rows.flatMap(r => r.panes).find(p => p.component === 'stars')!
    expect(turned({ rows: [{ size: 1, panes: [stars(1, 4), { component: 'photo', size: 1 }] }] }).star_grid).toEqual({ rows: 4, columns: 1 })
    expect(turned({ rows: [{ size: 1, panes: [stars(2, 3)] }, { size: 1, panes: [{ component: 'photo', size: 1 }] }] }).star_grid).toEqual({ rows: 3, columns: 2 })
    expect(turned({ rows: [{ size: 1, panes: [stars(1, 4)] }] }).grid).toBeUndefined()
  })
})

describe('pane options', () => {
  const withOptions = (options: unknown) => ({ ...photoWeek, options })

  it('defaults to none when a body sends no options, so clients from before still work', () => {
    const { options: _none, ...older } = photoWeek
    expect(customLayoutInputSchema.parse(older).options).toEqual({})
    const { options: _stored, ...olderStored } = stored()
    expect(customLayoutSchema.parse(olderStored).options).toEqual({})
  })

  it('keeps the options that are set', () => {
    const options = { week: { show_hours: false, show_title: false } }
    expect(customLayoutInputSchema.parse(withOptions(options)).options).toEqual(options)
    expect(customLayoutSchema.parse({ ...stored(), options }).options).toEqual(options)
  })

  it('knows which options each component has', () => {
    expect(PANE_OPTION_KEYS).toEqual(['show_title', 'show_sidebar', 'show_hours', 'fill_events', 'show_initials', 'wrap_titles', 'show_time', 'show_date', 'show_weather', 'show_forecast', 'show_photo_date', 'show_next_event', 'show_next_location', 'blink_colon', 'rounded_corners', 'weather_on_dates', 'show_locations', 'start_today', 'show_dates_title', 'weekdays_on_top'])
    expect(PANE_OPTIONS.month).toEqual(['show_title', 'show_sidebar', 'fill_events', 'show_initials', 'wrap_titles', 'weather_on_dates', 'show_locations'])
    for (const component of ['week_parts', 'agenda', 'days'] as const) expect(PANE_OPTIONS[component]).toContain('show_initials')
    expect(PANE_OPTIONS.week).not.toContain('show_initials')
    expect(DEFAULT_PANE_OPTIONS.show_initials).toBe(true)
    expect(PANE_OPTIONS.week).toEqual(['show_title', 'start_today', 'show_hours', 'weather_on_dates', 'show_locations'])
    expect(PANE_OPTIONS.photo).toEqual(['show_time', 'show_date', 'show_weather', 'show_forecast', 'show_photo_date', 'show_next_event', 'show_next_location', 'blink_colon', 'rounded_corners'])
    expect(Object.keys(PANE_OPTIONS)).toEqual([...LAYOUT_COMPONENTS])
    expect(PANE_CORNERS.photo).toEqual(['time_corner', 'date_corner', 'forecast_corner', 'photo_date_corner', 'next_event_corner'])
    for (const component of LAYOUT_COMPONENTS.filter(component => component !== 'photo')) expect(PANE_CORNERS[component]).toEqual([])
    expect(Object.keys(PANE_CORNERS)).toEqual([...LAYOUT_COMPONENTS])
  })

  it('starts the week, by the hour or by part of day, from today only when asked, and has that on no other component', () => {
    const parts = (options: Record<string, unknown>) => {
      const arrangement = { rows: [{ size: 1, panes: [{ component: 'week_parts', size: 1 }] }] }
      return { name: 'Parts', landscape: arrangement, portrait: arrangement, options }
    }
    expect(paneOptions(null, 'week_parts').start_today).toBe(false)
    const options = { week_parts: { start_today: true } }
    expect(customLayoutInputSchema.parse(parts(options)).options).toEqual(options)
    expect(LAYOUT_COMPONENTS.filter(component => PANE_OPTIONS[component].includes('start_today'))).toEqual(['week', 'week_parts'])
    expect(paneOptions(null, 'week').start_today).toBe(false)
    expect(customLayoutInputSchema.parse(withOptions({ week: { start_today: true } })).options).toEqual({ week: { start_today: true } })
    expect(customLayoutInputSchema.safeParse(withOptions({ month: { start_today: true } })).success).toBe(false)
  })

  it('takes how many days a week pane shows, seven unless told otherwise, on that component alone', () => {
    const week = (day_count: unknown) => customLayoutInputSchema.safeParse(withOptions({ week: { day_count } })).success
    expect(paneOptions(null, 'week').day_count).toBe(7)
    expect([1, 4, 7].map(week)).toEqual([true, true, true])
    expect([0, 8, 2.5, '4'].map(week)).toEqual([false, false, false, false])
    expect(customLayoutInputSchema.safeParse(withOptions({ month: { day_count: 4 } })).success).toBe(false)
    expect(paneOptions(null, 'today').panel_days).toBe(4)
    expect(customLayoutInputSchema.safeParse(withOptions({ week: { panel_days: 4 } })).success).toBe(false)
  })

  it('shows the photo frame\'s time and weather in the walking corner and no date, unless the layout says otherwise', () => {
    expect(paneOptions(null, 'photo')).toMatchObject({ show_time: true, show_date: false, show_weather: true, time_corner: 'auto', date_corner: 'auto' })
    const options = { photo: { show_date: true, show_weather: false, time_corner: 'bottom-left', date_corner: 'bottom-left' } }
    expect(customLayoutInputSchema.parse(withOptions(options)).options).toEqual(options)
    expect(paneOptions(customLayoutInputSchema.parse(withOptions(options)), 'photo')).toMatchObject({ show_time: true, show_date: true, show_weather: false, time_corner: 'bottom-left', date_corner: 'bottom-left' })
  })

  it('leaves the photo frame\'s forecast off, in the walking corner, unless the layout says otherwise, and takes it on a photo pane only', () => {
    expect(DEFAULT_PANE_OPTIONS).toMatchObject({ show_forecast: false, forecast_corner: 'auto' })
    expect(paneOptions(null, 'photo')).toMatchObject({ show_forecast: false, forecast_corner: 'auto' })
    const options = { photo: { show_forecast: true, forecast_corner: 'bottom-right' } }
    expect(problem(withOptions(options))).toBeUndefined()
    expect(paneOptions(customLayoutInputSchema.parse(withOptions(options)), 'photo')).toMatchObject({ show_forecast: true, forecast_corner: 'bottom-right' })
    expect(problem(withOptions({ photo: { show_forecast: 'yes' } }))).toBe('options.photo.show_forecast: must be true or false')
    expect(problem(withOptions({ photo: { forecast_corner: 'middle' } }))).toBe('options.photo.forecast_corner: must be auto, top-left, top-right, bottom-left or bottom-right')
    expect(problem(withOptions({ week: { show_forecast: true } }))).toBe('options.week.show_forecast: must not be set on a week pane')
    expect(problem(withOptions({ week: { forecast_corner: 'top-left' } }))).toBe('options.week.forecast_corner: must not be set on a week pane')
  })

  it('leaves the photo\'s date off, in the walking corner, unless the layout says otherwise, and takes it on a photo pane only', () => {
    expect(DEFAULT_PANE_OPTIONS).toMatchObject({ show_photo_date: false, photo_date_corner: 'auto' })
    const options = { photo: { show_photo_date: true, photo_date_corner: 'bottom-right' } }
    expect(problem(withOptions(options))).toBeUndefined()
    expect(paneOptions(customLayoutInputSchema.parse(withOptions(options)), 'photo')).toMatchObject({ show_photo_date: true, photo_date_corner: 'bottom-right' })
    expect(problem(withOptions({ photo: { show_photo_date: 'yes' } }))).toBe('options.photo.show_photo_date: must be true or false')
    expect(problem(withOptions({ photo: { photo_date_corner: 'middle' } }))).toBe('options.photo.photo_date_corner: must be auto, top-left, top-right, bottom-left or bottom-right')
    expect(problem(withOptions({ week: { show_photo_date: true } }))).toBe('options.week.show_photo_date: must not be set on a week pane')
    expect(problem(withOptions({ week: { photo_date_corner: 'top-left' } }))).toBe('options.week.photo_date_corner: must not be set on a week pane')
  })

  it('leaves the next event and its location off unless the layout says otherwise, and takes them on a photo pane only', () => {
    expect(DEFAULT_PANE_OPTIONS).toMatchObject({ show_next_event: false, show_next_location: false, next_event_corner: 'auto', next_event_size: 'm' })
    // The photo frame view is not a layout, and shows the next event as it always has.
    expect(PHOTO_FRAME_OPTIONS).toEqual({ ...DEFAULT_PANE_OPTIONS, show_next_event: true })
    const options = { photo: { show_next_event: true, show_next_location: true, next_event_corner: 'bottom-left', next_event_size: 'l' } }
    expect(customLayoutInputSchema.parse(withOptions(options)).options).toEqual(options)
    expect(paneOptions(customLayoutInputSchema.parse(withOptions(options)), 'photo')).toMatchObject(options.photo)
    expect(problem(withOptions({ photo: { show_next_event: 'yes' } }))).toBe('options.photo.show_next_event: must be true or false')
    expect(problem(withOptions({ week: { show_next_event: true } }))).toBe('options.week.show_next_event: must not be set on a week pane')
    expect(problem(withOptions({ week: { show_next_location: true } }))).toBe('options.week.show_next_location: must not be set on a week pane')
    expect(problem(withOptions({ week: { next_event_corner: 'top-left' } }))).toBe('options.week.next_event_corner: must not be set on a week pane')
  })

  it('draws the photo frame\'s overlays at the standard size unless the layout says otherwise, and takes a size on a photo pane only', () => {
    expect(OVERLAY_SIZES).toEqual(['xxs', 'xs', 's', 'm', 'l', 'xl', 'xxl'])
    expect(PANE_SIZE_KEYS).toEqual(['time_size', 'weather_size', 'date_size', 'forecast_size', 'photo_date_size', 'next_event_size'])
    expect(PANE_SIZES.photo).toEqual([...PANE_SIZE_KEYS])
    for (const component of LAYOUT_COMPONENTS.filter(component => component !== 'photo')) expect(PANE_SIZES[component]).toEqual([])
    expect(Object.keys(PANE_SIZES)).toEqual([...LAYOUT_COMPONENTS])
    expect(paneOptions(null, 'photo')).toMatchObject({ time_size: 'm', weather_size: 'm', date_size: 'm', forecast_size: 'm', photo_date_size: 'm' })
    const options = { photo: { show_date: true, time_size: 'xxl', weather_size: 'xs', date_size: 'xxs', forecast_size: 'l', photo_date_size: 's' } }
    expect(problem(withOptions(options))).toBeUndefined()
    expect(customLayoutInputSchema.parse(withOptions(options)).options).toEqual(options)
    expect(paneOptions(customLayoutInputSchema.parse(withOptions(options)), 'photo')).toMatchObject({ time_size: 'xxl', weather_size: 'xs', date_size: 'xxs' })
    expect(problem(withOptions({ photo: { time_size: 'huge' } }))).toBe('options.photo.time_size: must be xxs, xs, s, m, l, xl or xxl')
    expect(problem(withOptions({ week: { date_size: 'l' } }))).toBe('options.week.date_size: must not be set on a week pane')
  })

  it('leaves the photo frame\'s time still unless the layout says otherwise, and takes an animation and a blinking colon on a photo pane only', () => {
    expect(TIME_ANIMATIONS).toEqual(['none', 'fade', 'slide', 'roll', 'flip'])
    expect(paneOptions(null, 'photo')).toMatchObject({ time_animation: 'none', blink_colon: false })
    for (const time_animation of TIME_ANIMATIONS) expect(problem(withOptions({ photo: { time_animation } }))).toBeUndefined()
    const options = { photo: { time_animation: 'flip', blink_colon: true } }
    expect(customLayoutInputSchema.parse(withOptions(options)).options).toEqual(options)
    expect(paneOptions(customLayoutInputSchema.parse(withOptions(options)), 'photo')).toMatchObject({ time_animation: 'flip', blink_colon: true })
    expect(problem(withOptions({ photo: { time_animation: 'spin' } }))).toBe('options.photo.time_animation: must be none, fade, slide, roll or flip')
    expect(problem(withOptions({ photo: { blink_colon: 'yes' } }))).toBe('options.photo.blink_colon: must be true or false')
    expect(problem(withOptions({ week: { time_animation: 'fade' } }))).toBe('options.week.time_animation: must not be set on a week pane')
    expect(problem(withOptions({ week: { blink_colon: true } }))).toBe('options.week.blink_colon: must not be set on a week pane')
  })

  it('rounds the photo pane\'s corners unless the layout says otherwise, and takes the option on a photo pane only', () => {
    expect(DEFAULT_PANE_OPTIONS.rounded_corners).toBe(true)
    expect(paneOptions(null, 'photo').rounded_corners).toBe(true)
    const options = { photo: { rounded_corners: false } }
    expect(customLayoutInputSchema.parse(withOptions(options)).options).toEqual(options)
    expect(paneOptions(customLayoutInputSchema.parse(withOptions(options)), 'photo').rounded_corners).toBe(false)
    expect(problem(withOptions({ photo: { rounded_corners: 'no' } }))).toBe('options.photo.rounded_corners: must be true or false')
    expect(problem(withOptions({ week: { rounded_corners: false } }))).toBe('options.week.rounded_corners: must not be set on a week pane')
  })

  it('takes a corner for the photo frame\'s overlays, and only there', () => {
    expect(problem(withOptions({ photo: { time_corner: 'middle' } }))).toBe('options.photo.time_corner: must be auto, top-left, top-right, bottom-left or bottom-right')
    expect(problem(withOptions({ photo: { date_corner: true } }))).toBe('options.photo.date_corner: must be auto, top-left, top-right, bottom-left or bottom-right')
    expect(problem(withOptions({ week: { time_corner: 'top-left' } }))).toBe('options.week.time_corner: must not be set on a week pane')
    expect(problem(withOptions({ week: { show_date: true } }))).toBe('options.week.show_date: must not be set on a week pane')
  })

  it('takes show_initials as a boolean on the components that colour events, and nowhere else', () => {
    const agendaAndWeek = { ...photoWeek, landscape: { rows: [{ size: 1, panes: [{ component: 'agenda', size: 1 }, { component: 'week', size: 1 }] }] }, portrait: { rows: [{ size: 1, panes: [{ component: 'agenda', size: 1 }, { component: 'week', size: 1 }] }] } }
    const options = { agenda: { fill_events: true, show_initials: false } }
    expect(customLayoutInputSchema.parse({ ...agendaAndWeek, options }).options).toEqual(options)
    expect(problem({ ...agendaAndWeek, options: { agenda: { show_initials: 'no' } } })).toBe('options.agenda.show_initials: must be true or false')
    expect(problem(withOptions({ week: { show_initials: false } }))).toBe('options.week.show_initials: must not be set on a week pane')
  })

  it('takes weather_on_dates on the calendar components and the day grid, on by default, and not on the photo frame or the stars', () => {
    expect(DEFAULT_PANE_OPTIONS.weather_on_dates).toBe(true)
    for (const component of ['month', 'week', 'week_parts', 'agenda', 'days'] as const) expect(PANE_OPTIONS[component]).toContain('weather_on_dates')
    for (const component of ['photo', 'stars'] as const) expect(PANE_OPTIONS[component]).not.toContain('weather_on_dates')
    expect(customLayoutInputSchema.parse(withOptions({ week: { weather_on_dates: false } })).options).toEqual({ week: { weather_on_dates: false } })
    expect(problem(withOptions({ week: { weather_on_dates: 'no' } }))).toBe('options.week.weather_on_dates: must be true or false')
    expect(problem(withOptions({ photo: { weather_on_dates: false } }))).toBe('options.photo.weather_on_dates: must not be set on a photo pane')
    expect(paneOptions({ options: { week: { weather_on_dates: false } } }, 'week').weather_on_dates).toBe(false)
  })

  it('takes show_locations on the calendar components and the day grid, on by default, and not on the photo frame or the stars', () => {
    expect(DEFAULT_PANE_OPTIONS.show_locations).toBe(true)
    for (const component of ['month', 'week', 'week_parts', 'agenda', 'days'] as const) expect(PANE_OPTIONS[component]).toContain('show_locations')
    for (const component of ['photo', 'stars'] as const) expect(PANE_OPTIONS[component]).not.toContain('show_locations')
    expect(customLayoutInputSchema.parse(withOptions({ week: { show_locations: false } })).options).toEqual({ week: { show_locations: false } })
    expect(problem(withOptions({ week: { show_locations: 'no' } }))).toBe('options.week.show_locations: must be true or false')
    expect(problem(withOptions({ photo: { show_locations: false } }))).toBe('options.photo.show_locations: must not be set on a photo pane')
    expect(paneOptions({ options: { agenda: { show_locations: false } } }, 'agenda').show_locations).toBe(false)
    expect(paneOptions({ options: {} }, 'agenda').show_locations).toBe(true)
  })

  it('refuses an option that does not apply to the component', () => {
    expect(problem(withOptions({ week: { fill_events: true } }))).toBe('options.week.fill_events: must not be set on a week pane')
    expect(problem(withOptions({ photo: { show_title: true } }))).toBe('options.photo.show_title: must not be set on a photo pane')
  })

  it('refuses options for a component the layout does not show', () => {
    expect(problem(withOptions({ month: { show_title: false } }))).toBe('options.month: must not be set when the layout does not show a month pane')
  })

  it('refuses unknown keys, unknown components and values that are not booleans', () => {
    expect(customLayoutInputSchema.safeParse(withOptions({ week: { show_title: false, glow: true } })).success).toBe(false)
    expect(customLayoutInputSchema.safeParse(withOptions({ sofa: {} })).success).toBe(false)
    expect(problem(withOptions({ week: { show_title: 'no' } }))).toBe('options.week.show_title: must be true or false')
    expect(customLayoutInputSchema.safeParse(withOptions({ week: { show_title: 0 } })).success).toBe(false)
    expect(customLayoutInputSchema.safeParse(withOptions([])).success).toBe(false)
  })

  it('resolves the options of a pane over the defaults', () => {
    const layout = { options: { week: { show_hours: false }, agenda: { wrap_titles: true } } }
    expect(paneOptions(layout, 'week')).toEqual({ ...DEFAULT_PANE_OPTIONS, show_hours: false })
    expect(paneOptions(layout, 'agenda')).toEqual({ ...DEFAULT_PANE_OPTIONS, wrap_titles: true })
    expect(paneOptions(layout, 'month')).toEqual(DEFAULT_PANE_OPTIONS)
    expect(paneOptions(null, 'month')).toEqual(DEFAULT_PANE_OPTIONS)
    expect(paneOptions(undefined, 'week')).toEqual(DEFAULT_PANE_OPTIONS)
  })
})

describe('the style pane option', () => {
  const everything = (options: unknown) => ({
    name: 'All',
    landscape: { rows: [{ size: 1, panes: [{ component: 'month', size: 1 }, { component: 'week', size: 1 }] }, { size: 1, panes: [{ component: 'photo', size: 1 }] }] },
    portrait: { rows: [{ size: 1, panes: [{ component: 'month', size: 1 }] }, { size: 1, panes: [{ component: 'week', size: 1 }] }, { size: 1, panes: [{ component: 'photo', size: 1 }] }] },
    options,
  })
  const refusal = (body: unknown) => {
    const result = customLayoutInputSchema.safeParse(body)
    if (result.success) return null
    const issue = result.error.issues[0]!
    return `${issue.path.join('.')}: ${issue.message}`
  }

  it('is display by default, which follows the wall', () => {
    expect(DEFAULT_PANE_OPTIONS.style).toBe('display')
    expect(paneOptions(null, 'month').style).toBe('display')
    expect(paneOptions({ options: { week: { style: 'classic' } } }, 'week').style).toBe('classic')
  })

  it('is kept on the styled components, in the layout\'s options', () => {
    const options = { month: { style: 'classic' }, week: { style: 'soft', show_hours: false } }
    expect(customLayoutInputSchema.parse(everything(options)).options).toEqual(options)
    expect(customLayoutInputSchema.parse(everything({ week: { style: 'display' } })).options).toEqual({ week: { style: 'display' } })
  })

  it('is refused on the photo, and for a value that is not a pane style', () => {
    expect(refusal(everything({ photo: { style: 'classic' } }))).toBe('options.photo.style: must not be set on a photo pane')
    expect(refusal(everything({ week: { style: 'chunky' } }))).toBe('options.week.style: must be display, soft or classic')
  })

  it('is allowed on all the styled components', () => {
    for (const component of ['month', 'week', 'week_parts', 'agenda', 'days', 'stars'] as const) {
      expect(isStyledComponent(component)).toBe(true)
    }
    expect(isStyledComponent('photo')).toBe(false)
  })
})

describe('layers (issue 184)', () => {
  /** A week in the rows, with the agenda floating on a layer at the top right. */
  const layered = (tile: Record<string, unknown> = {}): CustomLayoutInput => ({
    name: 'Layered',
    landscape: { rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'agenda', x: 4, y: 0, width: 2, height: 2, ...tile } as never] }] },
    portrait: { rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'agenda', x: 0, y: 4, width: 2, height: 2 }] }] },
    options: {},
  })

  it('accepts tiles on layers, and a layout without layers as before', () => {
    expect(problem(layered())).toBeUndefined()
    expect(problem(photoWeek)).toBeUndefined()
  })

  it('counts a tile\'s component as shown, in the summary and the questions', () => {
    expect(layoutComponents(layered())).toEqual(['week', 'agenda'])
    expect(layoutSummary({ id: 'x', ...layered(), photo_feed: null }).components).toEqual(['week', 'agenda'])
  })

  it('keeps a tile inside the layer\'s cells', () => {
    expect(problem(layered({ x: 5 }))).toBe('landscape.layers.0.tiles.0.width: must keep the tile inside the 6 columns')
    expect(problem(layered({ y: 5 }))).toBe('landscape.layers.0.tiles.0.height: must keep the tile inside the 6 rows')
    expect(problem(layered({ x: 6 }))).toMatch(/^landscape\.layers\.0\.tiles\.0\.x: must be from 0 to 5/)
    expect(problem(layered({ width: 0 }))).toMatch(/^landscape\.layers\.0\.tiles\.0\.width: must be from 1 to 6/)
  })

  it('refuses tiles that overlap in one layer, and allows them on different layers', () => {
    const input = layered()
    input.landscape.layers![0]!.tiles.push({ component: 'photo', x: 5, y: 1, width: 1, height: 1 })
    input.portrait.layers![0]!.tiles.push({ component: 'photo', x: 0, y: 0, width: 1, height: 1 })
    expect(problem(input)).toBe('landscape.layers.0.tiles.1: must not overlap agenda in the same layer')

    input.landscape.layers = [input.landscape.layers![0]!, { tiles: [input.landscape.layers![0]!.tiles.pop()!] }]
    expect(problem(input)).toBeUndefined()
  })

  it('refuses a component in the rows and on a layer, an empty layer, and too many layers', () => {
    const twice = layered()
    twice.landscape.layers![0]!.tiles[0]!.component = 'week'
    expect(problem(twice)).toBe('landscape.layers.0.tiles.0.component: must not be used twice (week is already in the landscape arrangement)')

    const empty = layered()
    empty.landscape.layers!.push({ tiles: [] })
    expect(problem(empty)).toBe('landscape.layers.1.tiles: must have at least one tile')

    const many = layered()
    many.landscape.layers = [0, 1, 2, 3].map(y => ({ tiles: [{ component: 'agenda' as const, x: 0, y, width: 1, height: 1 }] }))
    expect(problem(many)).toBe('landscape.layers: must have at most 3 layers')
  })

  it('wants the same components in both arrangements, counting the layers', () => {
    const input = layered()
    input.portrait = { rows: [row(1, ['week', 1])] }
    expect(problem(input)).toBe('portrait: must show the same components as landscape (they differ on agenda)')
  })

  it('needs a grid on a days tile, as on a days pane', () => {
    const input = layered({ component: 'days' })
    input.portrait.layers![0]!.tiles[0]!.component = 'days'
    expect(problem(input)).toBe('landscape.layers.0.tiles.0.grid: must have a grid (rows, columns and start) on a days pane')
    expect(layoutDayGrids({ rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'days', x: 0, y: 0, width: 1, height: 1, grid: DEFAULT_DAY_GRID }] }] })).toEqual([DEFAULT_DAY_GRID])
  })

  it('turns the layers on their side with the rows', () => {
    const turned = transposeArrangement(layered().landscape)
    expect(turned.layers).toEqual([{ tiles: [{ component: 'agenda', x: 0, y: 4, width: 2, height: 2 }] }])
    expect(transposeArrangement({ rows: [row(1, ['week', 1])] })).not.toHaveProperty('layers')
  })
})

describe('the tiles pane (issue 73)', () => {
  const withTiles = (): CustomLayoutInput => ({
    name: 'Tiles',
    landscape: { rows: [row(3, ['week', 1]), row(1, ['tiles', 1])] },
    portrait: { rows: [row(3, ['week', 1]), row(1, ['tiles', 1])] },
    options: {},
  })

  it('comes between the star chart and the photo, and is not a calendar', () => {
    expect(LAYOUT_COMPONENTS.indexOf('tiles')).toBe(LAYOUT_COMPONENTS.indexOf('stars') + 1)
    expect(layoutShowsCalendar({ components: ['tiles'] })).toBe(false)
    expect(layoutShowsCalendar({ components: ['tiles', 'photo', 'stars'] })).toBe(false)
    expect(layoutShowsCalendar({ components: ['tiles', 'week'] })).toBe(true)
    expect(isStyledComponent('tiles')).toBe(false)
  })

  it('is accepted as a pane, with no grid of its own', () => {
    const parsed = customLayoutInputSchema.parse(withTiles())
    expect(layoutComponents(parsed)).toEqual(['week', 'tiles'])
    expect(layoutHas(layoutSummary({ ...parsed, id: 'tiles' }), 'tiles')).toBe(true)
    const gridded = withTiles()
    ;(gridded.landscape.rows[1]!.panes[0] as { grid?: unknown }).grid = DEFAULT_DAY_GRID
    expect(problem(gridded)).toBe('landscape.rows.1.panes.0.grid: must not be set on a tiles pane, only on a days pane')
  })

  it('has no options, corners, sizes or style to set', () => {
    expect(PANE_OPTIONS.tiles).toEqual([])
    expect(PANE_CORNERS.tiles).toEqual([])
    expect(PANE_SIZES.tiles).toEqual([])
    expect(problem({ ...withTiles(), options: { tiles: { show_title: false } } })).toBe('options.tiles.show_title: must not be set on a tiles pane')
    expect(problem({ ...withTiles(), options: { tiles: { style: 'classic' } } })).toBe('options.tiles.style: must not be set on a tiles pane')
  })
})
