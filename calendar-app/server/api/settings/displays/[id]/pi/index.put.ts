import { piSettingsChangeSchema } from '../../../../../../shared/piSettings'
import type { PiSettingsResult } from '../../../../../../shared/piSettings'
import { getMqttBridge } from '../../../../../mqtt/state'

// Asks the display's Pi agent to change some of its settings (issue 219), as
// `{ base_revision, changes, reset }`, and returns its answer. The agent checks
// every path and value itself; when it takes them it saves them and restarts to
// use them (`applied: 'reloading'`), and publishes its new settings once it is
// back. Behind the remote PIN, like every write.
export default defineEventHandler(async (event): Promise<PiSettingsResult> => {
  const id = getRouterParam(event, 'id') ?? ''
  if (!useDisplayControl().hasDisplay(id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown display "${id}"` })
  const parsed = piSettingsChangeSchema.safeParse(await readBody<unknown>(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: parsed.error.issues[0]?.message ?? 'Not a settings change' })

  return piSettingsAnswer(await getMqttBridge()?.changePiSettings(id, parsed.data))
})
