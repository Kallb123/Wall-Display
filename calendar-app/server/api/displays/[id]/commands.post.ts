import { commandSchema } from '../../../../shared/display'
import type { Command, DisplayState } from '../../../../shared/display'
import { InvalidScheduleUntilError, UnknownCameraError, UnknownLayoutError, UnknownScheduleError, UnknownSharedPhotoError } from '../../../control/service'
import { getMqttBridge } from '../../../mqtt/state'
import { getScene } from '../../../special-days/scenes'
import { getSpecialDay } from '../../../special-days/store'
import { getSocketHub } from '../../../ws/hub'

const notFound = (message: string) => createError({ statusCode: 404, statusMessage: 'Not Found', message })
const conflict = (message: string) => createError({ statusCode: 409, statusMessage: 'Conflict', message })

/** The command in a request's body. Throws with a short reason when it isn't one. */
function parseCommand(body: unknown): Command {
  const parsed = commandSchema.safeParse(body)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]!
  throw new Error(`${issue.path.join('.') || 'command'} ${issue.message}`)
}

/** What `command` names that isn't there, in words, or null. */
function unknownName(command: Command): string | null {
  if (command.type === 'set_schedule') {
    return command.schedule === null || useDisplayControl().hasSchedule(command.schedule) ? null : `Unknown schedule "${command.schedule}"`
  }
  if (command.type !== 'preview_special_day') return null
  if (command.id !== undefined && !getSpecialDay(useDb(), command.id)) return `Unknown special day "${command.id}"`
  if (command.scene !== undefined && !getScene(useDb(), command.scene)) return `Unknown scene "${command.scene}"`
  return null
}

/** What a command can't do without the Pi agent, which is reached over MQTT, or null for one that doesn't need it. */
function needsPi(id: string, command: Command): string | null {
  switch (command.type) {
    case 'set_presence_camera': return 'the camera can\'t be switched'
    case 'set_kiosk': return `the Pi can't be asked for the ${command.mode}`
    // A monitor that is switched through Home Assistant needs no broker.
    case 'show_wall': return useConfig().displays.find(display => display.id === id)?.monitor ? null : 'the monitor can\'t be switched to the wall'
    default: return null
  }
}

/** Throws when `command` names something that isn't there, or when what carries it out can't be reached. Better to say so than to look as if it worked. */
function assertPossible(id: string, command: Command): void {
  const unknown = unknownName(command)
  if (unknown) throw notFound(unknown)
  const withoutPi = needsPi(id, command)
  if (withoutPi && !getMqttBridge()?.isConnected(id)) throw conflict(`MQTT isn't connected, so ${withoutPi}`)
  // The reload goes down the wall's own socket, so with no wall connected nothing would happen.
  if (command.type === 'reload' && getSocketHub().counts(id).display === 0) throw conflict('The wall isn\'t connected, so it can\'t be reloaded')
}

/** The control's refusals of a command that names something that isn't there. */
const UNKNOWN_ERRORS = [UnknownLayoutError, UnknownCameraError, UnknownSharedPhotoError, UnknownScheduleError]

// Applies one command to a display, such as `{ "type": "set_view", "view": "agenda" }`,
// and answers with the new state. A bad command is a 400 with a short reason.
// With `remote.pin` set the request needs it in the `x-wallcal-pin` header (401 without it, 429 after
// too many wrong tries). The PIN middleware checks that before this runs, so an unauthenticated caller can't learn which displays exist.
export default defineEventHandler(async (event): Promise<DisplayState> => {
  const id = getRouterParam(event, 'id') ?? ''
  const control = useDisplayControl()
  if (!control.hasDisplay(id)) throw notFound(`Unknown display "${id}"`)

  const command = await readValidatedBody(event, parseCommand)
  assertPossible(id, command)
  try {
    return control.applyCommand(id, command)
  } catch (error) {
    // The library can change between a check and the command, so the service has the last word.
    if (UNKNOWN_ERRORS.some(type => error instanceof type)) throw notFound((error as Error).message)
    if (error instanceof InvalidScheduleUntilError) throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: error.message })
    throw error
  }
})
