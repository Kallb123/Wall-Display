import type { ConnectionSettings } from '../../../shared/settings'
import { removeMqtt, MQTT_FIELDS } from '../../settings/connections'

// Turns MQTT off, and forgets its password.
export default defineEventHandler((): ConnectionSettings =>
  saveConnection('mqtt', MQTT_FIELDS, removeMqtt))
