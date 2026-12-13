import { scheduleInputSchema } from '../../shared/schedules'
import type { ScheduleInput } from '../../shared/schedules'

/**
 * Checks the body of a create or an edit of a schedule. A bad one throws an
 * error whose message names the field first, like `entries.0.from must …`,
 * which `readValidatedBody` answers as a 400.
 */
export function parseScheduleBody(body: unknown): ScheduleInput {
  const parsed = scheduleInputSchema.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    // A key the schema doesn't know has no path of its own, so name it from the issue.
    if (issue.code === 'unrecognized_keys') throw new Error(`${issue.keys[0]} is not a field of a schedule`)
    throw new Error(`${issue.path.join('.') || 'schedule'} ${issue.message}`)
  }
  return parsed.data
}
