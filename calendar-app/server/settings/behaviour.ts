import { z } from 'zod'
import type { BehaviourSettings } from '../../shared/settings'
import { brightnessCurveSchema, buttonSchema, syncSchema, timezoneSchema } from '../config/schema'
import type { AppConfig } from '../config/schema'
import type { RawConfig } from '../config/stored'
import type { Environment } from './connections'
import { isRecord, parseSettingsBody, refusalFromProblems } from './refusal'
import type { SettingsChange } from './refusal'

// The time zone, the events kept, the button and the brightness curve, as the
// System, Calendars and Displays tabs edit them (issue 207). Pure, like features.ts: the routes hand in
// the stored config as written and save what comes back.

const DEFAULT_TIMEZONE = 'Europe/London'

// Bodies ----------------------------------------------------------------------

/** `PUT /api/settings/general`: the time zone (System tab), the months kept (Calendars tab), or both. What is left out stays as it is. */
export const generalBodySchema = z.strictObject({
  timezone: timezoneSchema.optional(),
  sync: z.strictObject({
    months_back: syncSchema.shape.months_back.unwrap(),
    months_ahead: syncSchema.shape.months_ahead.unwrap(),
  }).optional(),
})

/** `PUT /api/settings/button`: every gesture. */
export const buttonBodySchema = z.strictObject({
  single: buttonSchema.shape.single.unwrap(),
  double: buttonSchema.shape.double.unwrap(),
  long: buttonSchema.shape.long.unwrap(),
})

/** `PUT /api/settings/brightness-curve`. */
export const brightnessCurveBodySchema = z.strictObject({ curve: brightnessCurveSchema })

// Reading ---------------------------------------------------------------------

/** The behaviour settings as saved. The time zone is the saved one, with `WALLCAL_TIMEZONE` beside it when that overrides it. */
export function behaviourSettings(config: Pick<AppConfig, 'sync' | 'button' | 'policies' | 'mqtt'>, raw: RawConfig, env: Environment): BehaviourSettings {
  const override = env.WALLCAL_TIMEZONE?.trim()
  return {
    timezone: typeof raw.timezone === 'string' ? raw.timezone : DEFAULT_TIMEZONE,
    timezone_override: override ? override : null,
    sync: { months_back: config.sync.months_back, months_ahead: config.sync.months_ahead },
    button: { single: config.button.single, double: config.button.double, long: config.button.long },
    brightness_curve: config.policies.auto_brightness.curve.map(({ lux, brightness }) => ({ lux, brightness })),
    mqtt: config.mqtt !== undefined,
  }
}

// Writing ---------------------------------------------------------------------

const recordOf = (value: unknown): Record<string, unknown> => isRecord(value) ? value : {}

/** Saves the time zone and the months of events kept. */
export function applyGeneral(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(generalBodySchema, input)
  return {
    raw: { ...raw, ...(body.timezone !== undefined && { timezone: body.timezone }), ...(body.sync && { sync: { ...recordOf(raw.sync), ...body.sync } }) },
    secrets: {},
    refusal: (problems) => {
      const { fields, problems: rest } = refusalFromProblems(problems, 'sync', { months_back: 'sync.months_back', months_ahead: 'sync.months_ahead' })
      const timezone = rest.find(problem => problem.startsWith('timezone: '))
      return timezone === undefined ? { fields, problems: rest } : { fields: { ...fields, timezone: timezone.slice('timezone: '.length) }, problems: rest.filter(problem => problem !== timezone) }
    },
  }
}

/** Saves what each press of the button does. */
export function applyButton(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(buttonBodySchema, input)
  return { raw: { ...raw, button: { ...body } }, secrets: {}, refusal: problems => refusalFromProblems(problems, 'button') }
}

/** Saves the brightness curve. The rest of the brightness policy stays as it is. */
export function applyBrightnessCurve(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(brightnessCurveBodySchema, input)
  const policies = recordOf(raw.policies)
  return {
    raw: { ...raw, policies: { ...policies, auto_brightness: { ...recordOf(policies.auto_brightness), curve: body.curve } } },
    secrets: {},
    refusal: problems => refusalFromProblems(problems, 'policies.auto_brightness'),
  }
}
