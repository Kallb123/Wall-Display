import type { ConnectionSettings } from '../../../shared/settings'
import { removeHomeAssistant, HOME_ASSISTANT_FIELDS } from '../../settings/connections'

// Turns Home Assistant off, and forgets its token. Refused with a 400 while the
// weather, a calendar, the alarm, timers, triggers or a monitor still read it.
export default defineEventHandler((): ConnectionSettings =>
  saveConnection('homeassistant', HOME_ASSISTANT_FIELDS, removeHomeAssistant))
