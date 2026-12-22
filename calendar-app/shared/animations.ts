import { z } from 'zod'
import { WEATHER_CONDITIONS } from './weather'
import type { WeatherCondition } from './weather'

// The library of full-screen animations the wall can play over whatever it
// shows: a special day's takeover picks one (shared/special-days.ts), and a
// display can play one for each kind of weather (`weather_animations`). How each
// is drawn is in app/utils/animationScenes.ts. Pure: no I/O, and no imports
// from server/.

export const FULL_SCREEN_ANIMATIONS = ['raindrops', 'snowfall', 'confetti'] as const
export type FullScreenAnimation = (typeof FULL_SCREEN_ANIMATIONS)[number]

export const ANIMATION_LABELS: Record<FullScreenAnimation, string> = { raindrops: 'Raindrops', snowfall: 'Snowfall', confetti: 'Confetti' }

/** The animation a display plays while the weather is each condition. A condition left out plays none. */
export type WeatherAnimations = Partial<Record<WeatherCondition, FullScreenAnimation>>

/** Every condition may be left out, and anything that is not a condition is refused by name. */
export const weatherAnimationsSchema = z.strictObject(
  Object.fromEntries(WEATHER_CONDITIONS.map(condition => [condition, z.enum(FULL_SCREEN_ANIMATIONS).optional()])) as Record<WeatherCondition, z.ZodOptional<z.ZodEnum<{ [Name in FullScreenAnimation]: Name }>>>,
)
