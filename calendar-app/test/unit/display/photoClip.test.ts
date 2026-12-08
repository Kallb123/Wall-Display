import { describe, expect, it } from 'vitest'
import { clipRect } from '../../../app/utils/photoClip'

const FRAME = { width: 2560, height: 1440 }

describe('clipRect', () => {
  it('is the whole layer for a clip of the box\'s own shape', () => {
    expect(clipRect({ width: 1920, height: 1080 }, FRAME, 'landscape', FRAME)).toEqual({ left: 0, top: 0, width: 100, height: 100 })
  })

  it('is larger than the layer, centred, for a clip close to the box\'s shape but not the same (the plain poster is cropped by cover)', () => {
    // 4:3 in 16:9: scaled to the width, 4/3 over 16/9 = 1.333 times as tall as the layer.
    const rect = clipRect({ width: 1600, height: 1200 }, FRAME, 'landscape', FRAME)
    expect(rect.width).toBeCloseTo(100)
    expect(rect.height).toBeCloseTo(133.333, 2)
    expect(rect.left).toBeCloseTo(0)
    expect(rect.top).toBeCloseTo(-16.667, 2)
  })

  it('fits a portrait clip whole and centred in the landscape frame', () => {
    // 720x1280 fits inside 2560x1440 at 1440 high: 810 wide, which is 31.640625% of 2560.
    const rect = clipRect({ width: 720, height: 1280 }, FRAME, 'landscape', FRAME)
    expect(rect).toEqual({ left: 34.1796875, top: 0, width: 31.640625, height: 100 })
  })

  it('fits a landscape clip whole in the portrait frame', () => {
    const frame = { width: 1440, height: 2560 }
    const rect = clipRect({ width: 1280, height: 720 }, frame, 'portrait', frame)
    expect(rect.width).toBe(100)
    expect(rect.height).toBeCloseTo(31.640625, 5)
    expect(rect.top).toBeCloseTo(34.1796875, 5)
    expect(rect.left).toBe(0)
  })

  it('crops a clip that fills the composite but is not the box\'s shape in a pane', () => {
    // 16:9 in a 1000x1440 pane: not close to the pane (1.78 / 0.69), so the poster is the composite, 16:9 and
    // covered over the pane: 2560x1440 scaled to 1440 high = 2560 wide, 256% of 1000 px... the clip fills it.
    const pane = { width: 1000, height: 1440 }
    const rect = clipRect({ width: 1920, height: 1080 }, pane, 'landscape', pane)
    expect(rect.height).toBeCloseTo(100)
    expect(rect.width).toBeCloseTo(256)
    expect(rect.left).toBeCloseTo(-78)
  })

  it('fits a clip that does not fill the composite within the composite as drawn in a pane', () => {
    // 9:16 clip in a 1000x1440 portrait-ish pane (stage landscape): the pane is 0.694, the clip 0.5625, close
    // enough to cover (1.23), so it is the plain poster. Take a clip too narrow instead: 1:2.
    const pane = { width: 1000, height: 1440 }
    const rect = clipRect({ width: 500, height: 1000 }, pane, 'landscape', pane)
    // Composite covers the pane: 2560x1440. The clip is fitted in it: 720x1440, 28.125% of 2560 wide.
    expect(rect.width).toBeCloseTo(72, 5)
    expect(rect.height).toBeCloseTo(100, 5)
    expect(rect.left).toBeCloseTo(14, 5)
  })

  it('works against the layer, which is the box and its bleed', () => {
    // A pane bleeding 100px on its left: the layer is 100px wider, so a clip that filled the box fills that.
    const box = { width: 1000, height: 1000 }
    const layer = { width: 1100, height: 1000 }
    const rect = clipRect({ width: 1000, height: 1000 }, box, 'landscape', layer)
    expect(rect.height).toBeCloseTo(110, 5)
    expect(rect.width).toBeCloseTo(100, 5)
    expect(rect.top).toBeCloseTo(-5, 5)
  })

  it('is the whole layer when a size is not known', () => {
    const whole = { left: 0, top: 0, width: 100, height: 100 }
    expect(clipRect({ width: 0, height: 0 }, FRAME, 'landscape', FRAME)).toEqual(whole)
    expect(clipRect({ width: 1920, height: 1080 }, FRAME, 'landscape', { width: 0, height: 0 })).toEqual(whole)
    expect(clipRect({ width: Number.NaN, height: 1080 }, FRAME, 'landscape', FRAME)).toEqual(whole)
  })
})
