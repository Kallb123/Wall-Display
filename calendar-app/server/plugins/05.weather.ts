import { followConfig } from '../config/follow'
import { weatherInputs } from '../config/inputs'
import { createWeatherService } from '../weather/service'
import { getWeather, setWeather } from '../weather/state'
import { fetchHaWeather } from '../weather/fetch'
import { mapWeather } from '../weather/map'
import { getSocketHub } from '../ws/hub'

// Runs after the MQTT plugin (the 05 prefix). With a `weather` block in the
// config it polls that Home Assistant entity in the background, so a slow or
// broken Home Assistant never delays the boot, and sends every change to the
// displays over the WebSocket hub. Without the block it does nothing, and the
// wall shows no weather.
// It follows the config (issue 207): a new Home Assistant address or token, a
// new entity or poll interval, or a new time zone starts the service again, and
// taking the block out stops it and tells the walls there is no weather.
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so stop the old service first.
  getWeather()?.stop()
  setWeather(undefined)

  const bus = useEventBus()
  const follower = followConfig({
    name: 'weather',
    bus,
    config: () => useConfig(),
    inputs: weatherInputs,
    off: 'no weather block in the config',
    start: ({ homeassistant, weather, timezone }) => {
      const service = createWeatherService({
        load: async () => mapWeather(await fetchHaWeather(homeassistant, weather.entity_id), { timeZone: timezone, now: new Date() }),
        intervalMs: weather.poll_seconds * 1000,
        onChange: snapshot => bus.emit('weather.updated', { weather: snapshot }),
      })
      setWeather(service)
      const unsubscribe = bus.on('weather.updated', ({ weather: snapshot }) => {
        getSocketHub().sendToAll({ type: 'weather.updated', weather: snapshot })
      })
      service.start()
      return { service, unsubscribe }
    },
    stop: ({ service, unsubscribe }) => {
      unsubscribe()
      service.stop()
      if (getWeather() === service) setWeather(undefined)
    },
    turnedOff: () => getSocketHub().sendToAll({ type: 'weather.updated', weather: null }),
  })

  nitroApp.hooks.hook('close', () => follower.stop())
})
