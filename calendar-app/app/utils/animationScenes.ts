import { FULL_SCREEN_ANIMATIONS } from '../../shared/animations'
import type { FullScreenAnimation, WeatherAnimations } from '../../shared/animations'
import type { Takeover } from '../../shared/special-days'
import type { WeatherCondition } from '../../shared/weather'

// The full-screen animations of shared/animations.ts: which one the wall plays,
// and how each is drawn. A scene is a fixed cast of particles, and where each
// one is depends only on the time, so nothing is carried from frame to frame: a
// frame that is dropped or late jumps to the right place. They are drawn on a
// light, dark or photo background alike, so each particle has a tone that shows
// on both (snow has a blue shade round it, rain a white glint). Pure: no Nuxt or
// Vue imports, and sizes are in stage pixels.

/** Which animation the wall plays: the takeover's, or else the weather's, or null for none. */
export function animationFor({ takeover, condition, weatherAnimations }: {
  takeover: Pick<Takeover, 'animation'> | null
  /** The weather now, or null when it is not known. */
  condition: WeatherCondition | null
  /** The display's `weather_animations`. Undefined for settings cached before it existed. */
  weatherAnimations: WeatherAnimations | undefined
}): FullScreenAnimation | null {
  const chosen = takeover?.animation ?? (condition === null ? null : weatherAnimations?.[condition]) ?? null
  // The cache is not checked, so one this version doesn't have plays nothing.
  return chosen !== null && FULL_SCREEN_ANIMATIONS.includes(chosen) ? chosen : null
}

/** The part of a canvas's context the scenes draw with. */
export type AnimationContext = Pick<CanvasRenderingContext2D, 'beginPath' | 'moveTo' | 'lineTo' | 'arc' | 'ellipse' | 'quadraticCurveTo' | 'rect' | 'fill' | 'stroke' | 'save' | 'restore' | 'translate' | 'rotate' | 'scale' | 'globalAlpha' | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap'>

/** Draws the whole scene as it is `seconds` in, on a clear canvas in stage pixels. */
export type AnimationScene = (context: AnimationContext, seconds: number) => void

/** A repeatable stream of numbers from 0 up to 1 (mulberry32), so a scene looks the same each time it is made. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

const TAU = Math.PI * 2

/** How many times a particle has gone round by `seconds`, and how far (0 to 1) it is through this one. */
function lap(seconds: number, period: number, offset: number): { count: number, progress: number } {
  const laps = seconds / period + offset
  const count = Math.floor(laps)
  return { count, progress: laps - count }
}

/** Moves a particle sideways each time round, so it doesn't fall down the same line for ever. The golden ratio spreads the places evenly. */
const across = (start: number, count: number): number => (start + count * 0.61803398875) % 1

const RAINDROPS = 150
const SPLASH_SECONDS = 0.45

/** Drops fall at a slight slant and each ends in a ring near the foot of the wall. */
function raindrops(width: number, height: number, random: () => number): AnimationScene {
  const drops = Array.from({ length: RAINDROPS }, () => {
    // Near drops (1) are longer, faster and stronger than far ones (0).
    const near = random()
    const fall = height / (1100 + near * 900)
    return { x: random(), near, fall, period: fall + SPLASH_SECONDS, offset: random(), ground: height * (0.9 + near * 0.09), length: 34 + near * 50 }
  })
  const slant = 0.09
  return (context, seconds) => {
    context.lineCap = 'round'
    for (const drop of drops) {
      const { count, progress } = lap(seconds, drop.period, drop.offset)
      const x = across(drop.x, count) * width * 1.1
      const age = progress * drop.period
      const strength = 0.3 + drop.near * 0.4
      if (age < drop.fall) {
        const y = (age / drop.fall) * (drop.ground + drop.length) - drop.length
        const left = x - (y + drop.length) * slant
        const bulb = 2.5 + drop.near * 3
        // A teardrop: a point at the top, swelling to a round foot.
        context.globalAlpha = strength
        context.fillStyle = '#5a8fc8'
        context.beginPath()
        context.moveTo(left + drop.length * slant, y)
        context.lineTo(left + bulb, y + drop.length)
        context.arc(left, y + drop.length, bulb, 0, Math.PI)
        context.fill()
        context.fillStyle = '#ffffff'
        context.beginPath()
        context.arc(left - bulb * 0.25, y + drop.length, bulb * 0.4, 0, TAU)
        context.fill()
        continue
      }
      const spread = (age - drop.fall) / SPLASH_SECONDS
      const radius = 6 + spread * (18 + drop.near * 26)
      context.globalAlpha = strength * (1 - spread)
      context.strokeStyle = '#5a8fc8'
      context.lineWidth = 3
      context.beginPath()
      context.ellipse(x - (drop.ground + drop.length) * slant, drop.ground, radius, radius * 0.3, 0, 0, TAU)
      context.stroke()
    }
  }
}

const SNOWFLAKES = 170

/** Soft flakes drift down, the nearest of them six-armed and slowly turning. */
function snowfall(width: number, height: number, random: () => number): AnimationScene {
  const flakes = Array.from({ length: SNOWFLAKES }, (_, index) => {
    const near = random() ** 1.6
    const size = 4 + near * 11
    return {
      x: random(), size, crystal: index % 7 === 0, period: height / (55 + near * 95), offset: random(),
      sway: 20 + random() * 60, swayRate: 0.25 + random() * 0.45, phase: random() * TAU, turn: (random() - 0.5) * 0.7, strength: 0.6 + near * 0.35,
    }
  })
  return (context, seconds) => {
    context.lineCap = 'round'
    for (const flake of flakes) {
      const { count, progress } = lap(seconds, flake.period, flake.offset)
      const size = flake.crystal ? flake.size + 12 : flake.size
      const x = across(flake.x, count) * width + Math.sin(seconds * flake.swayRate + flake.phase) * flake.sway
      const y = progress * (height + size * 4) - size * 2
      if (flake.crystal) {
        context.save()
        context.translate(x, y)
        context.rotate(flake.phase + seconds * flake.turn)
        context.beginPath()
        for (let arm = 0; arm < 6; arm++) {
          const cos = Math.cos(arm * TAU / 6)
          const sin = Math.sin(arm * TAU / 6)
          const point = (along: number, aside: number): [number, number] => [(cos * along - sin * aside) * size, (sin * along + cos * aside) * size]
          context.moveTo(0, 0)
          context.lineTo(...point(1, 0))
          context.moveTo(...point(0.85, 0.28))
          context.lineTo(...point(0.55, 0))
          context.lineTo(...point(0.85, -0.28))
        }
        context.globalAlpha = 0.35
        context.strokeStyle = '#5f83ad'
        context.lineWidth = 7
        context.stroke()
        context.globalAlpha = 0.95
        context.strokeStyle = '#ffffff'
        context.lineWidth = 3.5
        context.stroke()
        context.restore()
        continue
      }
      context.globalAlpha = flake.strength * 0.3
      context.fillStyle = '#5f83ad'
      context.beginPath()
      context.arc(x, y, size + 2.5, 0, TAU)
      context.fill()
      context.globalAlpha = flake.strength
      context.fillStyle = '#ffffff'
      context.beginPath()
      context.arc(x, y, size, 0, TAU)
      context.fill()
    }
  }
}

const CONFETTI = 130
const CONFETTI_COLOURS = ['#e4572e', '#f2b134', '#3fa796', '#4d7ee0', '#d65db1', '#8f6bd8']

/** Paper pieces flutter down: squares, discs and curled ribbons, tipping over as they fall. */
function confetti(width: number, height: number, random: () => number): AnimationScene {
  const pieces = Array.from({ length: CONFETTI }, (_, index) => ({
    x: random(), size: 12 + random() * 12, shape: index % 5 === 0 ? 'ribbon' : index % 3 === 0 ? 'disc' : 'paper',
    colour: CONFETTI_COLOURS[index % CONFETTI_COLOURS.length]!, period: height / (120 + random() * 150), offset: random(),
    sway: 25 + random() * 55, swayRate: 0.6 + random() * 0.9, phase: random() * TAU, turn: (random() - 0.5) * 2.4, tip: 1.8 + random() * 3,
  }))
  return (context, seconds) => {
    context.lineCap = 'round'
    context.globalAlpha = 0.9
    for (const piece of pieces) {
      const { count, progress } = lap(seconds, piece.period, piece.offset)
      context.save()
      context.translate(
        across(piece.x, count) * width + Math.sin(seconds * piece.swayRate + piece.phase) * piece.sway,
        progress * (height + piece.size * 6) - piece.size * 3,
      )
      context.rotate(piece.phase + seconds * piece.turn)
      // Tipping over: seen edge on it is a sliver, never quite nothing.
      const tip = Math.cos(seconds * piece.tip + piece.phase)
      context.scale(1, Math.abs(tip) < 0.12 ? 0.12 : tip)
      context.beginPath()
      if (piece.shape === 'ribbon') {
        context.strokeStyle = piece.colour
        context.lineWidth = 6
        context.moveTo(-piece.size * 1.5, 0)
        context.quadraticCurveTo(-piece.size * 0.75, -piece.size, 0, 0)
        context.quadraticCurveTo(piece.size * 0.75, piece.size, piece.size * 1.5, 0)
        context.stroke()
      } else {
        context.fillStyle = piece.colour
        if (piece.shape === 'disc') context.arc(0, 0, piece.size * 0.55, 0, TAU)
        else context.rect(-piece.size / 2, -piece.size * 0.8, piece.size, piece.size * 1.6)
        context.fill()
      }
      context.restore()
    }
  }
}

const SCENES: Record<FullScreenAnimation, (width: number, height: number, random: () => number) => AnimationScene> = { raindrops, snowfall, confetti }

/** The animation's scene for a stage of this size. The same `seed` gives the same scene. */
export function animationScene(animation: FullScreenAnimation, width: number, height: number, seed = 1): AnimationScene {
  return SCENES[animation](width, height, seededRandom(seed))
}
