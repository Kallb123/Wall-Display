import type { AppConfig } from './schema'

// What each service plugin depends on in the config (issue 207), for
// `followConfig` to compare after a change: the service starts again only when
// its own inputs differ. Each returns null when the config turns the service
// off. They name fields rather than whole sections wherever a section holds
// things the service doesn't read: the `displays` section changes on every
// display preference save (theme and so on), and that must not reconnect
// anything. The HA token is inside `homeassistant`, resolved, so a new token
// alone changes it.

const displayIds = (config: AppConfig): string[] => config.displays.map(display => display.id)

/** The MQTT bridge, and the presence and brightness policies that go with it. The policies' own settings are applied live (`settings.updated`), so they are not inputs. */
export function mqttInputs(config: AppConfig) {
  if (!config.mqtt) return null
  return {
    mqtt: config.mqtt,
    timezone: config.timezone,
    button: config.button,
    displays: config.displays.map(display => ({
      id: display.id,
      name: display.name,
      monitor: display.monitor ? { track_input: display.monitor.track_input, power: display.monitor.power } : undefined,
    })),
  }
}

export function weatherInputs(config: AppConfig) {
  if (!config.weather || !config.homeassistant) return null
  return { homeassistant: config.homeassistant, weather: config.weather, timezone: config.timezone }
}

export function alarmInputs(config: AppConfig) {
  if (!config.alarm || !config.homeassistant) return null
  return { homeassistant: config.homeassistant, alarm: config.alarm }
}

export function triggersInputs(config: AppConfig) {
  if (config.triggers.length === 0 || !config.homeassistant) return null
  return { homeassistant: config.homeassistant, triggers: config.triggers, displays: displayIds(config) }
}

export function timersInputs(config: AppConfig) {
  if (!config.timers || !config.homeassistant) return null
  return { homeassistant: config.homeassistant, timers: config.timers, displays: displayIds(config) }
}

/** The displays with a `monitor` block, with that block. */
export function monitorInputs(config: AppConfig) {
  const monitored = config.displays.flatMap(display => (display.monitor ? [{ id: display.id, ...display.monitor }] : []))
  if (monitored.length === 0 || !config.homeassistant) return null
  return { homeassistant: config.homeassistant, displays: monitored }
}

export function tilesInputs(config: AppConfig) {
  if (!config.homeassistant) return null
  return { homeassistant: config.homeassistant, displays: displayIds(config) }
}

/**
 * The photo service, sharing and the rotation: the `photos` block but its
 * interval (which the rotation applies live, `settings.updated`), and whether
 * sharing is on. Sharing's own limits are read as they are used, so they are
 * not inputs. Off with no block and sharing off.
 */
export function photosInputs(config: AppConfig) {
  if (!config.photos && !config.share.enabled) return null
  if (!config.photos) return { photos: null, share: true }
  const { interval_seconds: _interval, ...photos } = config.photos
  return { photos, share: config.share.enabled }
}
