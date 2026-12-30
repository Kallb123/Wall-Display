import { followConfig } from '../config/follow'
import { mqttInputs } from '../config/inputs'
import { createBrightnessPolicy } from '../control/brightness'
import { createPresencePolicy, presenceIgnoredUntil } from '../control/presence'
import { createMqttBridge } from '../mqtt/client'
import { getBrightnessPolicy, getMqttBridge, getPresencePolicy, setBrightnessPolicy, setMqttBridge, setPresencePolicy } from '../mqtt/state'
import { listScenes } from '../special-days/scenes'
import { lastSyncAt } from '../sources/store'

// Runs after the control plugin (the 04 prefix). With an `mqtt` block in the
// config it connects each display to the broker: state out, commands, the Pi
// agent's button presses, its presence sensor and its light sensor in, and
// Home Assistant's discovery configs. The presence and brightness policies
// live here because the sensors' readings arrive over MQTT, and without the
// block they have nothing to act on. They are made from the effective config
// (the YAML with the settings page's preferences on top), and take up a saved
// change to the shared preferences at once.
// It never waits for the broker, so a broker that is down doesn't delay the boot,
// and without the block it does nothing.
// It follows the config (issue 207): when the System tab changes the broker, the
// time zone, the button, or the displays' ids, names or monitor, the
// bridge and the policies are made again, and the new bridge republishes the
// discovery configs when it connects. A display's theme or any other
// preference does not reconnect it. Taking the block out disconnects.
export default defineNitroPlugin(async (nitroApp) => {
  // A hot reload runs this again in the same process, so close the old connections first.
  getPresencePolicy()?.stop()
  setPresencePolicy(undefined)
  getBrightnessPolicy()?.stop()
  setBrightnessPolicy(undefined)
  await getMqttBridge()?.stop()
  setMqttBridge(undefined)

  const settings = useSettings()
  const follower = followConfig({
    name: 'mqtt',
    bus: useEventBus(),
    config: () => useConfig(),
    inputs: mqttInputs,
    off: 'no mqtt block in the config',
    restarting: 'reconnecting',
    start: (input, config) => {
      const presence = createPresencePolicy({
        config: config.policies.auto_presence,
        displays: input.displays.map(display => display.id),
        timeZone: input.timezone,
        control: useDisplayControl(),
        bus: useEventBus(),
      })
      setPresencePolicy(presence)
      const brightness = createBrightnessPolicy({
        config: config.policies.auto_brightness,
        displays: input.displays.map(display => display.id),
        control: useDisplayControl(),
        bus: useEventBus(),
        hasLayout: id => useLayouts().summaries().some(layout => layout.id === id),
      })
      setBrightnessPolicy(brightness)
      const applyPolicies = () => {
        const { policies } = settings.config()
        presence.setConfig(policies.auto_presence)
        brightness.setConfig(policies.auto_brightness)
      }
      const offShared = useEventBus().on('settings.updated', ({ shared }) => {
        if (shared) applyPolicies()
      })
      // The brightness curve saved on the Displays tab applies from the next reading, with no reconnect.
      const offPolicies = useEventBus().on('config.updated', ({ sections }) => {
        if (sections.includes('policies')) applyPolicies()
      })
      const unsubscribe = () => {
        offShared()
        offPolicies()
      }
      const bridge = createMqttBridge({
        config: input.mqtt,
        displays: input.displays,
        timeZone: input.timezone,
        button: input.button,
        presence,
        brightness,
        // Quiet hours are a shared preference, so they are read from the config each time.
        presenceIgnored: (state, now) => presenceIgnoredUntil(now, input.timezone, settings.config().policies.auto_presence.quiet_hours, state),
        control: useDisplayControl(),
        bus: useEventBus(),
        lastSync: () => lastSyncAt(useDb()),
        layouts: () => useLayouts().summaries(),
        scenes: () => listScenes(useDb()).map(({ id, name }) => ({ id, name })),
        // The library, and the one the display runs (an effective preference, so read from the config each time).
        schedules: () => useSchedules().get(),
        // The dates a special-day override covers, for the screen timetable.
        overrideDays: schedule => useOverrideDays(schedule),
        schedule: displayId => settings.config().displays.find(display => display.id === displayId)?.schedule ?? null,
        // Looked up each time: the special days plugin starts after this one.
        specialDay: () => {
          const resolution = useSpecialDays()?.get()
          if (resolution === null || resolution === undefined) return undefined
          return { name: resolution.current?.name ?? null, person: resolution.current?.person?.name ?? null }
        },
      })
      setMqttBridge(bridge)
      return { presence, brightness, bridge, unsubscribe }
    },
    // Publishes `offline` first, so Home Assistant sees the display go rather than wait for a timeout.
    stop: async ({ presence, brightness, bridge, unsubscribe }) => {
      unsubscribe()
      presence.stop()
      if (getPresencePolicy() === presence) setPresencePolicy(undefined)
      brightness.stop()
      if (getBrightnessPolicy() === brightness) setBrightnessPolicy(undefined)
      await bridge.stop()
      if (getMqttBridge() === bridge) setMqttBridge(undefined)
    },
  })

  nitroApp.hooks.hook('close', () => follower.stop())
})
