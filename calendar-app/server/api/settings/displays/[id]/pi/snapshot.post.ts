import { piCameraInput } from '../../../../../../shared/piSettings'
import type { PiSnapshotAnswer } from '../../../../../../shared/piSettings'
import type { PiSnapshotOutcome } from '../../../../../mqtt/client'
import { getMqttBridge } from '../../../../../mqtt/state'

// Asks the display's Pi agent for one small picture from its camera, to draw
// the motion mask on (issue 219). A POST, so the remote PIN guards it like a
// write: it is a picture of the room. The picture is passed straight through
// and never stored or logged, and the response says not to cache it. A refusal
// (the camera is switched off or in its off hours) is still an answer, so a 200.
export default defineEventHandler(async (event): Promise<PiSnapshotAnswer> => {
  const id = getRouterParam(event, 'id') ?? ''
  if (!useDisplayControl().hasDisplay(id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown display "${id}"` })
  const bridge = getMqttBridge()
  const state = bridge?.piSettings(id).state
  const camera = state ? piCameraInput(state) : null
  if (!camera) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: 'This Pi has no camera input' })

  setHeader(event, 'Cache-Control', 'no-store')
  return snapshotAnswer(await bridge?.piSnapshot(id, camera.id))
})

function snapshotAnswer(outcome: PiSnapshotOutcome | undefined): PiSnapshotAnswer {
  if (!outcome || outcome.kind === 'offline') throw createError({ statusCode: 409, statusMessage: 'Conflict', message: 'The Pi isn\'t connected: check that MQTT is set up and the agent is running' })
  if (outcome.kind === 'timeout') throw createError({ statusCode: 504, statusMessage: 'Gateway Timeout', message: 'The Pi agent didn\'t send a picture: it may be restarting, or running a version without snapshots' })
  const { snapshot } = outcome
  return snapshot.ok ? { ok: true, jpeg: snapshot.jpeg, width: snapshot.width, height: snapshot.height } : { ok: false, error: snapshot.error }
}
