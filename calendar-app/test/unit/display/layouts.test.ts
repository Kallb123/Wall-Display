import { describe, expect, it } from 'vitest'
import type { LayoutArrangement } from '../../../shared/layouts'
import { COMPONENT_MINIMUMS, MIN_DAY_TILE, MIN_STAR_TILE, MONTH_MINIMUMS_NO_SIDEBAR, layoutPanes, paneFit, photoPillAtTopRight, tilesAnchor, tilesAtTopRight } from '../../../app/utils/layouts'
import { premadeLayout } from '../../../shared/premade-layouts'

const LANDSCAPE = { width: 2560, height: 1440 }
const PORTRAIT = { width: 1440, height: 2560 }

type Pane = LayoutArrangement['rows'][number]['panes'][number]

const row = (size: number, ...panes: [Pane['component'], number][]) => ({
  size,
  panes: panes.map(([component, paneSize]) => ({ component, size: paneSize })),
})

describe('layoutPanes', () => {
  it('splits a row by the panes\' weights', () => {
    const boxes = layoutPanes({ rows: [row(1, ['photo', 1], ['week', 2], ['agenda', 1])] }, LANDSCAPE)

    expect(boxes.map(({ component, x, width, y, height }) => [component, x, width, y, height])).toEqual([
      ['photo', 0, 640, 0, 1440],
      ['week', 640, 1280, 0, 1440],
      ['agenda', 1920, 640, 0, 1440],
    ])
  })

  it('splits the height by the rows\' weights', () => {
    const boxes = layoutPanes({ rows: [row(2, ['month', 1]), row(1, ['agenda', 1])] }, PORTRAIT)

    expect(boxes.map(({ y, height }) => [y, height])).toEqual([[0, 1707], [1707, 853]])
  })

  it('tiles exactly when the weights do not divide the stage, the last one taking the remainder', () => {
    for (const stage of [LANDSCAPE, PORTRAIT, { width: 1001, height: 777 }]) {
      const boxes = layoutPanes({ rows: [row(1, ['photo', 1], ['week', 1], ['agenda', 1]), row(2, ['month', 3], ['week_parts', 1]), row(1, ['month', 1])] }, stage)
      const area = boxes.reduce((sum, box) => sum + box.width * box.height, 0)

      expect(area).toBe(stage.width * stage.height)
      for (const box of boxes) expect([box.x, box.y, box.width, box.height].every(Number.isInteger)).toBe(true)
      expect(boxes.at(-1)!.x + boxes.at(-1)!.width).toBe(stage.width)
      expect(boxes.at(-1)!.y + boxes.at(-1)!.height).toBe(stage.height)
    }
  })

  it('has a lone pane fill the stage', () => {
    const [only] = layoutPanes({ rows: [row(1, ['month', 1])] }, LANDSCAPE)

    expect(only).toMatchObject({ x: 0, y: 0, ...LANDSCAPE })
  })

  it('rounds a corner unless both its edges are the stage\'s', () => {
    const [left, right] = layoutPanes({ rows: [row(1, ['photo', 1], ['week', 1])] }, LANDSCAPE)

    expect(left!.rounded).toEqual({ topLeft: false, topRight: true, bottomRight: true, bottomLeft: false })
    expect(right!.rounded).toEqual({ topLeft: true, topRight: false, bottomRight: false, bottomLeft: true })
    expect(layoutPanes({ rows: [row(1, ['photo', 1])] }, LANDSCAPE)[0]!.rounded).toEqual({ topLeft: false, topRight: false, bottomRight: false, bottomLeft: false })
  })

  it('reproduces the week and photo view: the photo on top has its lower corners rounded, and on the left its right ones', () => {
    const top = layoutPanes({ rows: [row(1, ['photo', 1]), row(1, ['week', 1])] }, PORTRAIT)[0]!
    const left = layoutPanes({ rows: [row(1, ['photo', 1], ['week', 1])] }, LANDSCAPE)[0]!

    expect(top.rounded).toEqual({ topLeft: false, topRight: false, bottomRight: true, bottomLeft: true })
    expect(left.rounded).toEqual({ topLeft: false, topRight: true, bottomRight: true, bottomLeft: false })
  })

  it('rounds the three inner corners of each pane of a grid', () => {
    const boxes = layoutPanes({ rows: [row(1, ['month', 1], ['week', 1]), row(1, ['agenda', 1], ['week_parts', 1])] }, LANDSCAPE)

    expect(boxes.map(box => Object.values(box.rounded).filter(Boolean).length)).toEqual([3, 3, 3, 3])
  })
})

describe('the panes of the pre-made week and photo layout', () => {
  const sizes = (orientation: 'landscape' | 'portrait') => layoutPanes(premadeLayout('week_photo')[orientation], orientation === 'landscape' ? LANDSCAPE : PORTRAIT)
    .map(({ component, width, height }) => ({ component, width, height }))

  it('puts the photo left of the week on the landscape stage', () => {
    expect(sizes('landscape')).toEqual([{ component: 'photo', width: 1097, height: 1440 }, { component: 'week', width: 1463, height: 1440 }])
  })

  it('puts the photo above the week on the portrait stage', () => {
    expect(sizes('portrait')).toEqual([{ component: 'photo', width: 1440, height: 1024 }, { component: 'week', width: 1440, height: 1536 }])
  })
})

describe('paneFit', () => {
  it('draws a component at its real size when the box is big enough', () => {
    expect(paneFit('month', LANDSCAPE)).toEqual({ stage: { ...LANDSCAPE, orientation: 'landscape' }, scale: 1 })
    expect(paneFit('week_parts', { width: 1700, height: 1000 })).toEqual({ stage: { width: 1700, height: 1000, orientation: 'landscape' }, scale: 1 })
  })

  it('asks for portrait when the box is taller than wide', () => {
    expect(paneFit('agenda', { width: 1200, height: 1600 }).stage.orientation).toBe('portrait')
    expect(paneFit('month', PORTRAIT).stage.orientation).toBe('portrait')
  })

  it('uses the week\'s narrow layout in any box narrower than 1800, as in the week and photo layout', () => {
    const week = layoutPanes(premadeLayout('week_photo').landscape, LANDSCAPE)[1]!

    expect(paneFit('week', { width: 1460, height: 1100 }).stage.orientation).toBe('portrait')
    expect(paneFit('week', week).stage.orientation).toBe('portrait')
    expect(paneFit('week', { width: 1800, height: 1000 }).stage.orientation).toBe('landscape')
    // Only the week: the others go by the box's shape.
    expect(paneFit('week_parts', { width: 1460, height: 1100 }).stage.orientation).toBe('landscape')
  })

  it('scales a small box down uniformly, by the tighter of the two sides', () => {
    const fit = paneFit('month', { width: 1100, height: 800 })

    expect(fit.scale).toBe(0.5)
    expect(fit.stage).toEqual({ width: 2200, height: 1600, orientation: 'landscape' })
  })

  it('keeps the box\'s shape on the virtual stage when only one side is short', () => {
    const fit = paneFit('agenda', { width: 3000, height: 675 })

    expect(fit.scale).toBe(0.5)
    expect(fit.stage).toEqual({ width: 6000, height: 1350, orientation: 'landscape' })
  })

  it('scales a narrow portrait column to fit exactly', () => {
    const fit = paneFit('month', { width: 650, height: 1440 })
    const minimum = COMPONENT_MINIMUMS.month.portrait

    expect(fit.stage.orientation).toBe('portrait')
    expect(fit.scale).toBeCloseTo(Math.min(650 / minimum.width, 1440 / minimum.height))
    expect(fit.stage.width * fit.scale).toBeCloseTo(650, 0)
    expect(fit.stage.height * fit.scale).toBeCloseTo(1440, 0)
  })

  it('never scales up', () => {
    expect(paneFit('week_parts', { width: 5000, height: 5000 }).scale).toBe(1)
  })

  it('draws the photo frame at any size, unscaled', () => {
    expect(paneFit('photo', { width: 300, height: 200 })).toEqual({ stage: { width: 300, height: 200, orientation: 'landscape' }, scale: 1 })
    expect(paneFit('photo', { width: 1100, height: 1440 }).stage.orientation).toBe('portrait')
  })
})

describe('paneFit with a week of fewer days', () => {
  it('needs less width for either layout, and no less than its title', () => {
    const box = { width: 1280, height: 1000 }
    expect(paneFit('week', box, undefined, { day_count: 7 })).toEqual(paneFit('week', box))
    expect(paneFit('week', box, undefined, { day_count: 7 }).stage.orientation).toBe('portrait')
    expect(paneFit('week', { width: 1280, height: 1200 }, undefined, { day_count: 4 })).toEqual({ stage: { width: 1280, height: 1200, orientation: 'landscape' }, scale: 1 })
    expect(paneFit('week', { width: 640, height: 1440 }).scale).toBe(0.64)
    expect(paneFit('week', { width: 640, height: 1440 }, undefined, { day_count: 4 }).scale).toBe(1)
    expect(paneFit('week', { width: 320, height: 1440 }, undefined, { day_count: 1 }).scale).toBe(0.5)
    // Only the week has a number of days.
    expect(paneFit('week_parts', { width: 850, height: 800 }, undefined, { day_count: 1 })).toEqual(paneFit('week_parts', { width: 850, height: 800 }))
  })

  it('draws the Today panel at its own size, or shrinks it, stacked or wide by the pane\'s shape', () => {
    expect(paneFit('today', { width: 853, height: 1440 })).toEqual({ stage: { width: 853, height: 1440, orientation: 'portrait' }, scale: 1 })
    expect(paneFit('today', { width: 370, height: 1440 }).scale).toBe(0.5)
    expect(paneFit('today', { width: 620, height: 400 }).scale).toBe(0.5)
  })
})

describe('paneFit with the month\'s sidebar hidden', () => {
  const hidden = { show_sidebar: false }

  it('draws a month at its real size in the smaller minimum', () => {
    const { landscape, portrait } = MONTH_MINIMUMS_NO_SIDEBAR

    expect(paneFit('month', landscape, undefined, hidden)).toEqual({ stage: { ...landscape, orientation: 'landscape' }, scale: 1 })
    expect(paneFit('month', portrait, undefined, hidden)).toEqual({ stage: { ...portrait, orientation: 'portrait' }, scale: 1 })
    expect(paneFit('month', landscape).scale).toBeLessThan(1)
  })

  it('has minimums smaller than the full month\'s', () => {
    expect(MONTH_MINIMUMS_NO_SIDEBAR.landscape.width).toBeLessThan(COMPONENT_MINIMUMS.month.landscape.width)
    expect(MONTH_MINIMUMS_NO_SIDEBAR.portrait.height).toBeLessThan(COMPONENT_MINIMUMS.month.portrait.height)
  })

  it('changes nothing for a shown sidebar or for any other component', () => {
    const box = { width: 1550, height: 1300 }

    expect(paneFit('month', box, undefined, { show_sidebar: true })).toEqual(paneFit('month', box))
    expect(paneFit('agenda', box, undefined, hidden)).toEqual(paneFit('agenda', box))
  })
})

describe('photoPillAtTopRight', () => {
  const panes = layoutPanes({ rows: [row(1, ['week', 1], ['photo', 1])] }, LANDSCAPE)

  it('is true when the pill is in the corner and a photo pane reaches that corner of the stage', () => {
    expect(photoPillAtTopRight(panes, LANDSCAPE.width, ['top-right'])).toBe(true)
  })

  it('is false for any other corner', () => {
    expect(photoPillAtTopRight(panes, LANDSCAPE.width, ['top-left'])).toBe(false)
    expect(photoPillAtTopRight(panes, LANDSCAPE.width, ['bottom-right'])).toBe(false)
  })

  it('is false when the photo is not at the top right', () => {
    const left = layoutPanes({ rows: [row(1, ['photo', 1], ['week', 1])] }, LANDSCAPE)
    const below = layoutPanes({ rows: [row(1, ['week', 1]), row(1, ['photo', 1])] }, LANDSCAPE)

    expect(photoPillAtTopRight(left, LANDSCAPE.width, ['top-right'])).toBe(false)
    expect(photoPillAtTopRight(below, LANDSCAPE.width, ['top-right'])).toBe(false)
  })
})

describe('the day grid pane', () => {
  const grid = { rows: 2, columns: 4, start: 'today' as const }

  it('layoutPanes carries the grid of a days pane, and only that', () => {
    const arrangement: LayoutArrangement = { rows: [{ size: 1, panes: [{ component: 'days', size: 3, grid }, { component: 'photo', size: 1 }] }] }
    const [days, photo] = layoutPanes(arrangement, { width: 2560, height: 1440 })

    expect(days!.grid).toEqual(grid)
    expect(photo).not.toHaveProperty('grid')
  })

  it('draws a roomy grid at its real size, in the shape of its box', () => {
    const fit = paneFit('days', { width: 2560, height: 1440 }, grid)

    expect(fit).toEqual({ stage: { width: 2560, height: 1440, orientation: 'landscape' }, scale: 1 })
    expect(paneFit('days', { width: 1440, height: 2560 }, { rows: 4, columns: 2, start: 'today' }).stage.orientation).toBe('portrait')
  })

  it('scales down so each tile keeps its minimum, by the tighter side', () => {
    expect(MIN_DAY_TILE).toEqual({ width: 320, height: 264 })
    // 4 columns want 1280 wide and 2 rows want 528 high: the width is short by half.
    const fit = paneFit('days', { width: 640, height: 960 }, grid)

    expect(fit.scale).toBe(0.5)
    expect(fit.stage).toEqual({ width: 1280, height: 1920, orientation: 'portrait' })
    // The height is the tight side here.
    expect(paneFit('days', { width: 2560, height: 264 }, grid).scale).toBe(0.5)
  })

  it('never scales up', () => {
    expect(paneFit('days', { width: 5000, height: 5000 }, { rows: 1, columns: 1, start: 'week' }).scale).toBe(1)
  })
})

describe('the star chart pane', () => {
  const starGrid = { rows: 1, columns: 4 }

  it('layoutPanes carries the star grid of a stars pane, and only that', () => {
    const arrangement: LayoutArrangement = { rows: [{ size: 1, panes: [{ component: 'stars', size: 3, star_grid: starGrid }, { component: 'photo', size: 1 }] }] }
    const [stars, photo] = layoutPanes(arrangement, { width: 2560, height: 1440 })

    expect(stars!.starGrid).toEqual(starGrid)
    expect(stars).not.toHaveProperty('grid')
    expect(photo).not.toHaveProperty('starGrid')
  })

  it('draws a roomy grid at its real size, in the shape of its box', () => {
    expect(paneFit('stars', { width: 2560, height: 600 }, undefined, undefined, starGrid)).toEqual({ stage: { width: 2560, height: 600, orientation: 'landscape' }, scale: 1 })
    expect(paneFit('stars', { width: 1100, height: 2000 }, undefined, undefined, { rows: 3, columns: 1 }).stage.orientation).toBe('portrait')
  })

  it('scales down so each card keeps its minimum, by the tighter side', () => {
    // 4 columns want 4 * MIN_STAR_TILE.width, and the box is half that.
    const wide = paneFit('stars', { width: 2 * MIN_STAR_TILE.width, height: 5000 }, undefined, undefined, starGrid)

    expect(wide.scale).toBe(0.5)
    expect(wide.stage.width).toBe(4 * MIN_STAR_TILE.width)
    // The height is the tight side here: 2 rows want twice the tile height.
    expect(paneFit('stars', { width: 5000, height: MIN_STAR_TILE.height }, undefined, undefined, { rows: 2, columns: 1 }).scale).toBe(0.5)
  })

  it('never scales up', () => {
    expect(paneFit('stars', { width: 5000, height: 5000 }, undefined, undefined, { rows: 1, columns: 1 }).scale).toBe(1)
  })
})

describe('layer tiles (issue 184)', () => {
  const layered: LayoutArrangement = {
    rows: [row(1, ['week', 1])],
    layers: [
      { tiles: [{ component: 'agenda', x: 4, y: 0, width: 2, height: 3 }] },
      { tiles: [{ component: 'photo', x: 1, y: 1, width: 1, height: 1 }] },
    ],
  }

  it('places tiles on the layer\'s cells over the rows, which keep the whole stage', () => {
    const boxes = layoutPanes(layered, LANDSCAPE)

    expect(boxes.map(({ component, x, y, width, height, layer }) => [component, x, y, width, height, layer])).toEqual([
      ['week', 0, 0, 2560, 1440, 0],
      ['agenda', 1707, 0, 853, 720, 1],
      ['photo', 427, 240, 426, 240, 2],
    ])
  })

  it('rounds a tile\'s corners except the stage\'s own', () => {
    const [, agenda, photo] = layoutPanes(layered, LANDSCAPE)
    expect(agenda!.rounded).toEqual({ topLeft: true, topRight: false, bottomRight: true, bottomLeft: true })
    expect(photo!.rounded).toEqual({ topLeft: true, topRight: true, bottomRight: true, bottomLeft: true })
  })

  it('counts a photo tile at the top right for the offline badge', () => {
    const top: LayoutArrangement = { rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'photo', x: 5, y: 0, width: 1, height: 1 }] }] }
    expect(photoPillAtTopRight(layoutPanes(top, LANDSCAPE), LANDSCAPE.width, ['top-right'])).toBe(true)
  })
})

describe('tilesAnchor', () => {
  const tiles = (x: number, y: number, width: number, height: number): LayoutArrangement => ({ rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'tiles', x, y, width, height }] }] })
  const anchorOf = (arrangement: LayoutArrangement, stage = LANDSCAPE) => tilesAnchor(layoutPanes(arrangement, stage).find(pane => pane.component === 'tiles')!, stage)

  it('keeps the cards to the corner or edge of the wall the pane is against', () => {
    expect(anchorOf(tiles(4, 0, 2, 3))).toEqual({ x: 'right', y: 'top' })
    expect(anchorOf(tiles(0, 3, 2, 3), PORTRAIT)).toEqual({ x: 'left', y: 'bottom' })
    expect(anchorOf(tiles(2, 0, 2, 3))).toEqual({ x: 'center', y: 'top' })
    expect(anchorOf({ rows: [row(1, ['month', 2], ['tiles', 1]), row(1, ['agenda', 1])] })).toEqual({ x: 'right', y: 'top' })
  })

  it('centres the cards of a strip, of a pane away from the edges and of the whole wall', () => {
    for (const arrangement of [tiles(0, 4, 6, 2), tiles(4, 0, 2, 6), tiles(1, 1, 2, 2), { rows: [row(1, ['tiles', 1])] }]) {
      expect(anchorOf(arrangement)).toEqual({ x: 'center', y: 'center' })
    }
  })

  it('counts only cards in the top right corner for the offline badge', () => {
    const at = (arrangement: LayoutArrangement) => tilesAtTopRight(layoutPanes(arrangement, LANDSCAPE), LANDSCAPE)
    expect(at(tiles(4, 0, 2, 3))).toBe(true)
    expect(at(tiles(0, 0, 2, 3))).toBe(false)
    expect(at(tiles(0, 0, 6, 1))).toBe(false)
    expect(at({ rows: [row(1, ['week', 1])], layers: [{ tiles: [{ component: 'agenda', x: 4, y: 0, width: 2, height: 3 }] }] })).toBe(false)
  })
})
