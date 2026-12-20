import { layoutPhotoFeed } from '../../shared/layouts'
import type { BehaviourSettings, CalendarSettingsStatus, DisplaySetupStatus, HomeAssistantFeatureSettings, PeopleStatus, PhotoSourceSettings } from '../../shared/settings'
import type { RawConfig } from '../config/stored'
import { behaviourSettings } from '../settings/behaviour'
import { calendarSettings } from '../settings/calendars'
import { displaySetupStatus } from '../settings/displays'
import { homeAssistantFeatureSettings } from '../settings/features'
import { peopleStatus } from '../settings/people'
import { photoSourceSettings } from '../settings/photos'
import type { PhotoUses } from '../settings/photos'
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

/** The weather, the next alarm, timers, cameras and triggers as saved now, with no camera address in them. */
export function readHomeAssistantFeatureSettings(): HomeAssistantFeatureSettings {
  return homeAssistantFeatureSettings(useConfig(), useConfigStore().raw())
}

/** The time zone, the events kept, the button and the brightness curve as saved now. */
export function readBehaviourSettings(): BehaviourSettings {
  return behaviourSettings(useConfig(), useConfigStore().raw(), process.env)
}

/** The photo sources and sharing as saved now, with no Immich address or key in them. */
export function readPhotoSourceSettings(): PhotoSourceSettings {
  return photoSourceSettings(useConfig(), useConfigStore().raw(), process.env)
}

/** What the layouts, schedules and pools in the database show from the photo feeds and sources, for the checks before one is taken away. */
export function readPhotoUses(): PhotoUses {
  const steps = (actions: readonly { action: { type: string, steps?: readonly { photo_feed?: string | undefined }[] } }[]) =>
    actions.flatMap(({ action }) => action.type === 'playlist' ? (action.steps ?? []).map(step => step.photo_feed).filter((feed): feed is string => feed !== undefined) : [])
  return {
    layouts: useLayouts().get().map(layout => ({ name: layout.name, feed: layoutPhotoFeed(layout) })),
    schedules: useSchedules().get().map(schedule => ({
      name: schedule.name,
      feeds: [...steps(schedule.entries), ...schedule.overrides.flatMap(override => steps(override.entries))],
    })),
    pools: usePhotoPools().get().map(pool => ({
      name: pool.name,
      feeds: pool.sources.flatMap(source => source.kind === 'feed' ? [source.feed] : []),
      sources: pool.sources.flatMap(source => source.kind === 'feed' ? [] : [source.kind === 'immich_album' ? 'immich' as const : 'unsplash' as const]),
    })),
  }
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
