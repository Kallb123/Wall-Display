import { NO_PRESENCE } from '../../../../shared/presence'
import type { PresenceStatus } from '../../../../shared/presence'
import { getMqttBridge } from '../../../mqtt/state'

// What the Pi agent last said about presence on a display: whether someone is
// there (`pi/presence`), whether its camera may run (`pi/camera/state`), and
// why it answers as it does (`pi/presence/detail`). The remote and the settings
// page's Displays tab show it. It is only what the Pi published, kept in memory
// by the MQTT bridge, so it holds nothing secret, and every field is null until
// the Pi has said it (and when MQTT is off). Open to read, like the display's
// state.
export default defineEventHandler((event): PresenceStatus => {
  const id = getRouterParam(event, 'id') ?? ''
  if (!useDisplayControl().hasDisplay(id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown display "${id}"` })

  return getMqttBridge()?.presence(id) ?? NO_PRESENCE
})
