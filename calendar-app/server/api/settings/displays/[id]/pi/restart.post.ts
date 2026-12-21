import type { PiSettingsResult } from '../../../../../../shared/piSettings'
import { getMqttBridge } from '../../../../../mqtt/state'

// Asks the display's Pi agent to restart itself (issue 219), and returns its
// answer. Docker or systemd starts it again within a few seconds.
export default defineEventHandler(async (event): Promise<PiSettingsResult> => {
  const id = getRouterParam(event, 'id') ?? ''
  if (!useDisplayControl().hasDisplay(id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown display "${id}"` })

  return piSettingsAnswer(await getMqttBridge()?.restartPiAgent(id))
})
