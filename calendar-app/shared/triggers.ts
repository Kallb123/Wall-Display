import { z } from 'zod'
import { commandSchema } from './display'

// A trigger as config.yaml writes it (issue 207): something in Home Assistant
// that the wall acts on, such as a doorbell ringing. The config's schema reads
// it with these and turns `when` into the shape the triggers service uses; the
// Home Assistant tab's editor and `PUT /api/settings/triggers/:id` check a body with the
// same ones, so the messages are the config's. Shared, so the page's Code view
// can check what is typed before it is sent. Pure: no I/O.

const slug = z.string().regex(
  /^[a-z0-9][a-z0-9-]*$/,
  'must be lowercase letters, digits and hyphens, starting with a letter or digit',
)

// A Home Assistant state as a trigger names it. States are text, so a number is
// taken as its text; true and false are refused, as `on` and `off` are meant.
const haState = z.union([
  z.string().min(1, 'must not be empty'),
  z.number().transform(String),
], { error: 'must be a state such as "on" (quote it)' })

const haStates = z.union([haState.transform(value => [value]), z.array(haState).min(1, 'must list at least one state')], { error: 'must be a state such as "on", or a list of states (quote them)' })

export const triggerEntityIdSchema = z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/, 'must be an entity id like "binary_sensor.front_doorbell"')

/**
 * What a trigger listens for, as written: an entity changing state
 * (`entity_id`, with optional `from` and `to`), or an event on Home
 * Assistant's bus (`event_type`, with optional `event_data` that the event's
 * data must contain). One entity or state may be written alone; it is read as
 * a list of one.
 */
export const triggerWhenSchema = z.strictObject({
  entity_id: z.union([triggerEntityIdSchema.transform(value => [value]), z.array(triggerEntityIdSchema).min(1, 'must list at least one entity id')]).optional(),
  from: haStates.optional(),
  to: haStates.optional(),
  event_type: z.string().regex(/^[A-Za-z0-9_.-]+$/, 'must be an event type like "doorbell_pressed"').optional(),
  event_data: z.record(z.string(), z.unknown()).optional(),
}).superRefine((value, ctx) => {
  const issue = (message: string, path: string[] = []) => ctx.addIssue({ code: 'custom', message, path })
  if ((value.entity_id === undefined) === (value.event_type === undefined)) issue('must set either entity_id (a state change) or event_type (an event), not both')
  if (value.event_type !== undefined) {
    if (value.from !== undefined) issue('is only for a state change (entity_id)', ['from'])
    if (value.to !== undefined) issue('is only for a state change (entity_id)', ['to'])
  }
  if (value.entity_id !== undefined && value.event_data !== undefined) issue('is only for an event (event_type)', ['event_data'])
})

/** `when` as it is read: every list a list, and only the keys that were written. */
export type TriggerWhenInput = z.output<typeof triggerWhenSchema>

const triggerFields = {
  when: triggerWhenSchema,
  /** Left out, every display. */
  displays: z.array(slug).min(1, 'must list at least one display id (or leave displays out for every display)').optional(),
  actions: z.array(commandSchema).min(1, 'must have at least one action'),
}

/** One entry of the config's `triggers`. */
export const triggerSchema = z.strictObject({ id: slug, ...triggerFields })

/** `PUT /api/settings/triggers/:id`: the trigger as written, without its id. */
export const triggerBodySchema = z.strictObject(triggerFields)

/** `POST /api/settings/triggers`: the same with its id. */
export const triggerCreateSchema = triggerSchema

export type TriggerBody = z.input<typeof triggerBodySchema>
export type TriggerSettings = z.output<typeof triggerSchema>
