import type { ConnectionSettings } from '../../../shared/settings'
import { applyMqtt, MQTT_FIELDS } from '../../settings/connections'

// Turns MQTT on, or changes it (`MqttUpdate`). The bridge reconnects as soon as
// the config is saved.
export default defineEventHandler(async (event): Promise<ConnectionSettings> => {
  const body = await readBody<unknown>(event)
  return saveConnection('mqtt', MQTT_FIELDS, raw => applyMqtt(raw, body))
})
