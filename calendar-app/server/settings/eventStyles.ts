import { z } from 'zod'
import type { EventStyle, EventStyleSettings } from '../../shared/settings'
import { eventStyle } from '../config/schema'
import type { AppConfig } from '../config/schema'
import type { RawConfig } from '../config/stored'
import { parseSettingsBody } from './refusal'
import type { SettingsChange } from './refusal'

// The styles for events of every calendar, as the Calendars tab edits them.
// Pure, like behaviour.ts: the routes hand in the stored config as written and
// save what comes back. The list is written whole, as its order matters.

/** `PUT /api/settings/event-styles`. */
export const eventStylesBodySchema = z.strictObject({ styles: z.array(eventStyle) })

export function eventStyleSettings(config: Pick<AppConfig, 'event_styles'>): EventStyleSettings {
  return {
    styles: config.event_styles.map(({ match, match_in, colour, icon, casing }): EventStyle => ({
      match,
      match_in: [...match_in],
      ...(colour !== undefined && { colour }),
      ...(icon !== undefined && { icon }),
      ...(casing !== undefined && { casing }),
    })),
  }
}

/** Replaces every style. The body is checked with the config's own schema, so the config has nothing further to refuse in it. */
export function applyEventStyles(raw: RawConfig, input: unknown): SettingsChange {
  const { styles } = parseSettingsBody(eventStylesBodySchema, input)
  return { raw: { ...raw, event_styles: styles.length > 0 ? styles : undefined }, secrets: {} }
}
