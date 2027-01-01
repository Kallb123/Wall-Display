import { z } from 'zod'
import type { BinSettings } from '../../shared/settings'
import { binRemindFrom, binType } from '../config/schema'
import type { AppConfig } from '../config/schema'
import type { RawConfig } from '../config/stored'
import { parseSettingsBody } from './refusal'
import type { SettingsChange } from './refusal'

// The bin days, as the Calendars tab edits them. Pure, like eventStyles.ts:
// the routes hand in the stored config as written and save what comes back.

/** `PUT /api/settings/bins`. */
export const binsBodySchema = z.strictObject({ remind_from: binRemindFrom, types: z.array(binType) })

export function binSettings(config: Pick<AppConfig, 'bins'>): BinSettings {
  return {
    remind_from: config.bins.remind_from,
    types: config.bins.types.map(({ name, match, match_in, colour, initial }) => ({ name, match, match_in: [...match_in], colour, ...(initial !== undefined && { initial }) })),
  }
}

/** Replaces the whole section. The body is checked with the config's own schemas, so the config has nothing further to refuse in it. */
export function applyBins(raw: RawConfig, input: unknown): SettingsChange {
  return { raw: { ...raw, bins: parseSettingsBody(binsBodySchema, input) }, secrets: {} }
}
