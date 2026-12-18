import type { CalendarSettingsStatus, DisplaySetupStatus, PeopleStatus } from '../../shared/settings'
import type { RawConfig } from '../config/stored'
import { calendarSettings } from '../settings/calendars'
import { displaySetupStatus } from '../settings/displays'
import { peopleStatus } from '../settings/people'
import { SettingsRefusedError, UnknownItemError } from '../settings/refusal'
import type { SettingsChange } from '../settings/refusal'
import { saveChange } from '../settings/save'

/** Everyone and every group as saved now, for each route's answer. */
export function readPeopleStatus(): PeopleStatus {
  return peopleStatus(useConfig())
}

/** The calendars as saved now, with no address in them. */
export function readCalendarSettings(): CalendarSettingsStatus {
  return calendarSettings(useConfig(), useConfigStore().raw(), process.env)
}

/** Each display's name, where it starts and its monitor, as saved now. */
export function readDisplaySetupStatus(): DisplaySetupStatus {
  return displaySetupStatus(useConfig())
}

/**
 * Builds a change to the stored config and saves it (see `saveChange`). A
 * refusal, from the body or from the config's own checks, is a 400 with
 * `SettingsRefusal` as `data`, and nothing is saved; an id that is not in the
 * config is a 404.
 */
export function saveSettingsChange(build: (raw: RawConfig) => SettingsChange): void {
  try {
    saveChange(useConfigStore(), build)
  } catch (error) {
    if (error instanceof SettingsRefusedError) {
      throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: error.message, data: error.refusal })
    }
    if (error instanceof UnknownItemError) {
      throw createError({ statusCode: 404, statusMessage: 'Not Found', message: error.message })
    }
    throw error
  }
}
