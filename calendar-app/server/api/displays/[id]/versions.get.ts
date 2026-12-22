import { APP_VERSION } from '../../../../shared/version'
import type { DisplayVersions } from '../../../../shared/version'
import { getMqttBridge } from '../../../mqtt/state'
import { getSocketHub } from '../../../ws/hub'

// Which version each part of a display is running: this server, the wall's page
// (it says so when it opens its socket) and the Pi agent (it says so in its
// retained `pi/settings/state`, so this is the last it said, even if the Pi is
// off now). The remote shows them. Open to read, like the display's state.
export default defineEventHandler((event): DisplayVersions => {
  const id = getRouterParam(event, 'id') ?? ''
  if (!useDisplayControl().hasDisplay(id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown display "${id}"` })

  return {
    server: APP_VERSION,
    wall: getSocketHub().wallVersions(id),
    agent: getMqttBridge()?.piSettings(id).state?.agent_version ?? null,
  }
})
