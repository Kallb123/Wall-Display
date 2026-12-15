import { commandSchema } from '../../../../shared/display'
import type { DisplayState } from '../../../../shared/display'
import { InvalidScheduleUntilError, UnknownCameraError, UnknownLayoutError, UnknownScheduleError, UnknownSharedPhotoError } from '../../../control/service'
import { getMqttBridge } from '../../../mqtt/state'
import { getScene } from '../../../special-days/scenes'
import { getSpecialDay } from '../../../special-days/store'
import { getSocketHub } from '../../../ws/hub'

// Applies one command to a display, such as `{ "type": "set_view", "view": "agenda" }`,
// and answers with the new state. A bad command is a 400 with a short reason.
// With `remote.pin` set the request needs it in the `x-wallcal-pin` header (401 without it, 429 after
// too many wrong tries). The PIN middleware checks that before this runs, so an unauthenticated caller can't learn which displays exist.
export default defineEventHandler(async (event): Promise<DisplayState> => {
  const id = getRouterParam(event, 'id') ?? ''
  const control = useDisplayControl()
  if (!control.hasDisplay(id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown display "${id}"` })

  const command = await readValidatedBody(event, (body) => {
    const parsed = commandSchema.safeParse(body)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!
      throw new Error(`${issue.path.join('.') || 'command'} ${issue.message}`)
    }
    return parsed.data
  })

  if (command.type === 'preview_special_day') {
    if (command.id !== undefined && !getSpecialDay(useDb(), command.id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown special day "${command.id}"` })
    if (command.scene !== undefined && !getScene(useDb(), command.scene)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown scene "${command.scene}"` })
  }

  if (command.type === 'set_schedule' && command.schedule !== null && !control.hasSchedule(command.schedule)) {
    throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown schedule "${command.schedule}"` })
  }

  // The switch is the Pi agent's, reached over MQTT, so with no broker it can't be sent. Better to say so than to look as if it worked.
  if (command.type === 'set_presence_camera' && !getMqttBridge()?.isConnected(id)) {
    throw createError({ statusCode: 409, statusMessage: 'Conflict', message: 'MQTT isn\'t connected, so the camera can\'t be switched' })
  }

  // The Pi's screen is the Pi agent's too.
  if (command.type === 'set_kiosk' && !getMqttBridge()?.isConnected(id)) {
    throw createError({ statusCode: 409, statusMessage: 'Conflict', message: `MQTT isn't connected, so the Pi can't be asked for the ${command.mode}` })
  }

  // Switching the monitor to the wall is the Pi agent's too, unless the display's monitor is switched through Home Assistant, which needs no broker.
  if (command.type === 'show_wall' && !useConfig().displays.find(display => display.id === id)?.monitor && !getMqttBridge()?.isConnected(id)) {
    throw createError({ statusCode: 409, statusMessage: 'Conflict', message: 'MQTT isn\'t connected, so the monitor can\'t be switched to the wall' })
  }

  // The reload goes down the wall's own socket, so with no wall connected nothing would happen. Better to say so than to look as if it worked.
  if (command.type === 'reload' && getSocketHub().counts(id).display === 0) {
    throw createError({ statusCode: 409, statusMessage: 'Conflict', message: 'The wall isn\'t connected, so it can\'t be reloaded' })
  }

  try {
    return control.applyCommand(id, command)
  } catch (error) {
    // The library can change between a check and the command, so the service has the last word.
    if (error instanceof UnknownLayoutError || error instanceof UnknownCameraError || error instanceof UnknownSharedPhotoError || error instanceof UnknownScheduleError) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: error.message })
    if (error instanceof InvalidScheduleUntilError) throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: error.message })
    throw error
  }
})
