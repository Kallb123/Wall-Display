import type { PiSettingsOutcome } from '../mqtt/client'
import type { PiSettingsResult } from '../../shared/piSettings'

/** The agent's answer to a settings request, or the error that says why there is none: 409 when the display's MQTT connection is down, 504 when the agent didn't answer in time. A refused change is still an answer (`ok: false`, with the reasons), so it is a 200. */
export function piSettingsAnswer(outcome: PiSettingsOutcome | undefined): PiSettingsResult {
  if (!outcome || outcome.kind === 'offline') throw createError({ statusCode: 409, statusMessage: 'Conflict', message: 'The Pi isn\'t connected: check that MQTT is set up and the agent is running' })
  if (outcome.kind === 'timeout') throw createError({ statusCode: 504, statusMessage: 'Gateway Timeout', message: 'The Pi agent didn\'t answer: it may be restarting, or running a version without settings from the app' })
  return outcome.result
}
