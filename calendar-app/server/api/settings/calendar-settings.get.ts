import type { CalendarSettingsStatus } from '../../../shared/settings'

// The calendars as the config has them, for the editor on the Calendars tab. An
// ICS address is a secret: only whether one is saved, and its host, come back.
// (`GET /api/settings/calendars` is each calendar's sync status.)
export default defineEventHandler((): CalendarSettingsStatus => readCalendarSettings())
