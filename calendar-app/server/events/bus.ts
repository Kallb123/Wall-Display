// A small typed bus for events inside the server. The sync scheduler, the
// display control and the weather service emit on it, and the WebSocket hub
// subscribes to push the change to the displays and remotes (MQTT will
// subscribe too).
// Plain module state, so a unit test can import it; handlers get it through
// `useEventBus()` in server/utils/.

import type { DisplayState, NextAlarm } from '../../shared/display'
import type { ConfigSection } from '../config/stored'
import type { CustomLayout } from '../../shared/layouts'
import type { PhotoPool } from '../../shared/photoPools'
import type { Schedule } from '../../shared/schedules'
import type { StarChart } from '../../shared/stars'
import type { SpecialDaysResolution } from '../../shared/special-days'
import type { SavedTile } from '../../shared/tiles'
import type { WeatherSnapshot } from '../../shared/weather'

/** The events on the bus, by name, with their payloads. */
export interface BusEvents {
  /** Stored events changed (or may have): `calendarIds` are the calendars to reload. */
  'events.updated': { calendarIds: string[] }
  /** A display's state changed. `state` is the whole new state. */
  'state.updated': { displayId: string, state: DisplayState }
  /** Someone asked the display to show the next photo. */
  'photo.next': { displayId: string }
  /** Someone asked the wall to load the page again past its caches (the remote's Hard reload). The WebSocket hub sends it to the display's wall sockets. */
  'display.reload': { displayId: string }
  /** Someone asked for the Pi agent's camera (presence sensing) to be switched on or off: the remote's Camera switch, or a trigger's `set_presence_camera`. The MQTT bridge sends it to the Pi on `pi/camera/set`. */
  'presence_camera.set': { displayId: string, on: boolean }
  /** Someone asked for the Pi's own screen to show a command-line login (`console`) or the kiosk again (`kiosk`): the remote's Console on the Pi and Back to the kiosk, or a trigger's `set_kiosk`. The MQTT bridge sends it to the Pi on `pi/kiosk/set`. */
  'kiosk.set': { displayId: string, mode: 'console' | 'kiosk' }
  /** Someone asked for the monitor to be switched back to the Pi's input: the remote's Show the wall, Home Assistant's button, a trigger's `show_wall`, or a camera going up (so it shows even if the monitor was on one of its own apps). The MQTT bridge sends it to the Pi as `WALL` on `pi/screen/set`, unless the display has a `monitor` block, when the monitor plugin switches it through Home Assistant. */
  'wall.show': { displayId: string }
  /** A calendar synced successfully, whether or not its events changed. */
  'sync.succeeded': { calendarId: string }
  /** The weather changed, or the displays' copy is due a refresh. `weather` is the whole new snapshot. */
  'weather.updated': { weather: WeatherSnapshot }
  /** The special days service re-resolved and the answer changed (an edit, or a new day at midnight). `specialDays` is the whole new resolution. */
  'special_days.updated': { specialDays: SpecialDaysResolution }
  /** The special days or scenes themselves changed (one was added, edited or deleted), whether or not the resolution for today did: a special-day override of a schedule may cover other dates now (PR P.9). */
  'special_days.changed': Record<string, never>
  /** The next alarm changed (or was first read). `alarm` is an ISO 8601 instant, or null for none. */
  'alarm.updated': { alarm: NextAlarm }
  /** The custom layouts changed (PR 5.17). `layouts` is the whole new library, by name. */
  'layouts.updated': { layouts: CustomLayout[] }
  /** The Home Assistant tiles made on the settings page changed (issue 73): one was added, edited, deleted or moved. `tiles` is the whole new list, in order. */
  'tiles.library.updated': { tiles: SavedTile[] }
  /** The schedules changed (docs/schedules-plan.md, PR P.2). `schedules` is the whole new library, by name. */
  'schedules.updated': { schedules: Schedule[] }
  /** The photo pools made on the Photos tab changed: one was added, edited or deleted. `pools` is the whole new list. */
  'photo_pools.updated': { pools: PhotoPool[] }
  /** The star chart changed (PR 5.20): a star was added or taken away, or someone's chart was switched or set up. `stars` is the whole new chart. */
  'stars.updated': { stars: StarChart }
  /**
   * The config kept in the database changed (issue 207): `sections` are its
   * top-level keys whose values changed (or whose secrets did), in config
   * order. Read the new config from `useConfig()`.
   */
  'config.updated': { sections: ConfigSection[] }
  /**
   * Preferences saved on the settings page changed what is in force (PR 5.6).
   * `displayIds` are the displays whose own preferences changed; `shared` is
   * true when the preferences every display shares (the photo interval and the
   * policies) did. Read the new values from `useSettings().config()`.
   */
  'settings.updated': { displayIds: string[], shared: boolean }
  /**
   * People were added, removed or changed on the settings page (issue 207):
   * their name, aliases, colour or initial. `personIds` are the ones that
   * differ. Whatever draws people (events, the star chart, special days) reads
   * them again from `useSettings().config()`. Emitted from one place
   * (`01.settings.ts`), on `config.updated` with `people` in its sections, so a
   * save is announced once. Who an event is for may have changed too: the sync
   * plugin re-resolves the stored events on the same `config.updated`.
   */
  'people.updated': { personIds: string[] }
}

export type BusHandler<Name extends keyof BusEvents> = (payload: BusEvents[Name]) => void

export interface EventBus {
  /** Subscribes `handler`. Returns the function that unsubscribes it. */
  on: <Name extends keyof BusEvents>(name: Name, handler: BusHandler<Name>) => () => void
  /** Calls every handler for `name`, in the order they subscribed. A handler that throws is logged and does not stop the others or reach the caller. */
  emit: <Name extends keyof BusEvents>(name: Name, payload: BusEvents[Name]) => void
}

// What the bus stores: a handler for any event. `on` and `emit` keep the names and payloads matched.
type AnyHandler = (payload: BusEvents[keyof BusEvents]) => void

export function createEventBus(log: Pick<Console, 'error'> = console): EventBus {
  const handlers = new Map<keyof BusEvents, Set<AnyHandler>>()

  return {
    on(name, handler) {
      const stored = handler as AnyHandler
      handlers.set(name, (handlers.get(name) ?? new Set()).add(stored))
      return () => { handlers.get(name)?.delete(stored) }
    },
    emit(name, payload) {
      // Copy, so a handler that unsubscribes (or subscribes) mid-emit doesn't change who is called.
      for (const handler of [...handlers.get(name) ?? []]) {
        try {
          handler(payload)
        } catch (error) {
          log.error(`[events] a handler for ${name} failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    },
  }
}

const shared = createEventBus()

/** The server's one bus. */
export function getEventBus(): EventBus {
  return shared
}
