import { NO_PI_SETTINGS } from '../../../../../../shared/piSettings'
import type { PiSettingsStatus } from '../../../../../../shared/piSettings'
import { getMqttBridge } from '../../../../../mqtt/state'

// The Pi agent's settings that the settings page can change (issue 219), as the
// agent last published them on `pi/settings/state`, and whether the display's
// MQTT connection is up. Only what the Pi published, kept in memory by the MQTT
// bridge: the agent's allowlist leaves out its devices, pins, MQTT login and
// model paths, so nothing here is secret. `state` is null until the agent has
// spoken (and when MQTT is off).
export default defineEventHandler((event): PiSettingsStatus => {
  const id = getRouterParam(event, 'id') ?? ''
  if (!useDisplayControl().hasDisplay(id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown display "${id}"` })

  return getMqttBridge()?.piSettings(id) ?? NO_PI_SETTINGS
})
