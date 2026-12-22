import { describe, expect, it } from 'vitest'
import { ANIMATION_LABELS, FULL_SCREEN_ANIMATIONS, weatherAnimationsSchema } from '../../../shared/animations'
import { WEATHER_CONDITIONS } from '../../../shared/weather'
import { animationFor, animationScene, seededRandom } from '../../../app/utils/animationScenes'
import type { AnimationContext } from '../../../app/utils/animationScenes'
import { WEATHER_ANIMATION_CONDITIONS } from '../../../app/utils/preferences'

const WIDTH = 2560
const HEIGHT = 1440

/** A context that keeps where each shape was put: its arc, ellipse or first point, or the translate before it. */
function recorder() {
  const places: [number, number][] = []
  let saves = 0
  const place = (x: number, y: number) => {
    // Inside a save the shape is drawn about the place it was moved to, which is what counts.
    if (saves === 0) places.push([x, y])
  }
  const nothing = () => {}
  const context: AnimationContext = {
    beginPath: nothing, lineTo: nothing, quadraticCurveTo: nothing, rect: nothing, fill: nothing, stroke: nothing, rotate: nothing, scale: nothing, moveTo: nothing,
    arc: place,
    ellipse: place,
    translate: (x, y) => places.push([x, y]),
    save: () => saves++,
    restore: () => saves--,
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt',
  }
  return { context, places, saves: () => saves }
}

const placesAt = (animation: (typeof FULL_SCREEN_ANIMATIONS)[number], seconds: number, seed?: number) => {
  const { context, places, saves } = recorder()
  animationScene(animation, WIDTH, HEIGHT, seed)(context, seconds)
  expect(saves()).toBe(0)
  return places
}

describe('the library', () => {
  it('has the three animations, each with a name', () => {
    expect(FULL_SCREEN_ANIMATIONS).toEqual(['raindrops', 'snowfall', 'confetti'])
    expect(Object.keys(ANIMATION_LABELS)).toEqual([...FULL_SCREEN_ANIMATIONS])
  })
})

describe('weatherAnimationsSchema', () => {
  it('takes any of the conditions, and none', () => {
    expect(weatherAnimationsSchema.parse({})).toEqual({})
    for (const condition of WEATHER_CONDITIONS) expect(weatherAnimationsSchema.parse({ [condition]: 'snowfall' })).toEqual({ [condition]: 'snowfall' })
  })

  it('refuses a condition or an animation there isn\'t', () => {
    expect(weatherAnimationsSchema.safeParse({ drizzle: 'raindrops' }).success).toBe(false)
    expect(weatherAnimationsSchema.safeParse({ rainy: 'frogs' }).success).toBe(false)
  })

  it('has every condition in the form\'s list, once', () => {
    expect([...WEATHER_ANIMATION_CONDITIONS].sort()).toEqual([...WEATHER_CONDITIONS].sort())
  })
})

describe('animationFor', () => {
  const weatherAnimations = { rainy: 'raindrops', snowy: 'snowfall' } as const

  it('plays the weather\'s when nothing takes over, or the takeover has none', () => {
    expect(animationFor({ takeover: null, condition: 'rainy', weatherAnimations })).toBe('raindrops')
    expect(animationFor({ takeover: { animation: null }, condition: 'snowy', weatherAnimations })).toBe('snowfall')
  })

  it('plays the takeover\'s before the weather\'s', () => {
    expect(animationFor({ takeover: { animation: 'confetti' }, condition: 'rainy', weatherAnimations })).toBe('confetti')
  })

  it('plays none for weather with none chosen, weather that is not known, or settings from before there were any', () => {
    expect(animationFor({ takeover: null, condition: 'sunny', weatherAnimations })).toBeNull()
    expect(animationFor({ takeover: null, condition: null, weatherAnimations })).toBeNull()
    expect(animationFor({ takeover: null, condition: 'rainy', weatherAnimations: undefined })).toBeNull()
  })

  it('plays none for one this version does not have', () => {
    expect(animationFor({ takeover: null, condition: 'rainy', weatherAnimations: { rainy: 'frogs' as never } })).toBeNull()
  })
})

describe('animationScene', () => {
  it.each(FULL_SCREEN_ANIMATIONS)('fills the stage with %s from the first frame, and still after a day', (animation) => {
    for (const seconds of [0, 86_400]) {
      const places = placesAt(animation, seconds)
      expect(places.length).toBeGreaterThan(80)
      for (const [from, to] of [[0, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 1]] as const) {
        expect(places.filter(([x]) => x >= from * WIDTH && x < to * WIDTH).length, `columns from ${from}`).toBeGreaterThan(15)
        expect(places.filter(([, y]) => y >= from * HEIGHT && y < to * HEIGHT).length, `rows from ${from}`).toBeGreaterThan(15)
      }
      expect(places.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(true)
    }
  })

  it.each(FULL_SCREEN_ANIMATIONS)('draws %s by the time alone, and moves it', (animation) => {
    expect(placesAt(animation, 12.5)).toEqual(placesAt(animation, 12.5))
    expect(placesAt(animation, 12.6)).not.toEqual(placesAt(animation, 12.5))
    expect(placesAt(animation, 12.5, 2)).not.toEqual(placesAt(animation, 12.5, 1))
  })
})

describe('seededRandom', () => {
  it('gives the same numbers for a seed, all from 0 up to 1', () => {
    const [a, b] = [seededRandom(7), seededRandom(7)]
    const numbers = Array.from({ length: 500 }, () => a())
    expect(Array.from({ length: 500 }, () => b())).toEqual(numbers)
    expect(numbers.every(value => value >= 0 && value < 1)).toBe(true)
  })
})
