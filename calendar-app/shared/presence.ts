import { z } from 'zod'

// What the Pi agent says about presence, beyond the one ON or OFF of
// `pi/presence` (presence-sensing-plan §6, contracts/mqtt.json): why the answer
// is what it is (`pi/presence/detail`) and whether the camera is allowed to run
// (`pi/camera/state`). The app shows it on the settings page's Displays tab and
// on the remote, read from `GET /api/displays/:id/presence`. Read-only: the
// agent's YAML is where sensors are set up. Shared, so the server and the pages
// agree on the shape.

/** How the agent combines its inputs. One input is always `any`. */
export const PRESENCE_MODES = ['any', 'confirm', 'score'] as const
export type PresenceMode = (typeof PRESENCE_MODES)[number]

/** An input's id, as the agent's `presence.inputs` allows it. */
export const presenceInputIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, 'must be 1 to 32 letters, digits, - and _')

/** One input in `pi/presence/detail`, as the contract has it. */
export const presenceDetailInputSchema = z.strictObject({
  /** Its own confirmed state: null when it has no reading, has failed or is blind. */
  present: z.boolean().nullable(),
  healthy: z.boolean(),
  blind: z.boolean(),
  /** Readings that nothing confirmed. */
  ghosts: z.number().int().min(0),
  /** An LD2420 input: metres to the nearest person, or null. */
  distance_m: z.number().min(0).nullable().optional(),
  /** A camera input with person detection: how many people it counted, or null with no current count. */
  people: z.number().int().min(0).nullable().optional(),
  /** A camera input: the share of the watched area that moved, 0 to 1, or null. */
  motion: z.number().min(0).max(1).nullable().optional(),
  /** A camera input: switched off with `pi/camera/set`, or inside its `off_hours`. */
  off: z.boolean().optional(),
})

/** A `pi/presence/detail` payload, once parsed as JSON. Strict, like the contract: an unknown key is refused. */
export const presenceDetailSchema = z.strictObject({
  state: z.enum(['ON', 'OFF']).nullable(),
  mode: z.enum(PRESENCE_MODES),
  reason: z.string().min(1).max(500),
  /** Every input has failed, so the last state stands. */
  failed: z.boolean(),
  inputs: z.record(presenceInputIdSchema, presenceDetailInputSchema)
    .refine(inputs => Object.keys(inputs).length > 0, 'must have at least one input'),
})

export type PresenceDetail = z.output<typeof presenceDetailSchema>
export type PresenceDetailInput = z.output<typeof presenceDetailInputSchema>

/** One input as the API sends it: the detail's entry with its id, so the list keeps the agent's config order. */
export type PresenceInputStatus = PresenceDetailInput & { id: string }

/** The latest detail as the API sends it. */
export interface PresenceDetailStatus {
  state: 'ON' | 'OFF' | null
  mode: PresenceMode
  reason: string
  failed: boolean
  /** In the agent's config order. */
  inputs: PresenceInputStatus[]
  /** Whole seconds since the app received it. */
  age_seconds: number
}

/** What `GET /api/displays/:id/presence` answers. Everything is null until the Pi has said it, and again once the app restarts. */
export interface PresenceStatus {
  /** What `pi/presence` last said: true for someone there, false for nobody, null when not known (nothing heard yet, or the retained message was cleared). */
  present: boolean | null
  /** The camera switch as `pi/camera/state` last said, or null when no camera has reported (no camera input, or no word from the Pi yet). */
  camera: 'on' | 'off' | null
  /** The latest `pi/presence/detail` since the app connected, or null. */
  detail: PresenceDetailStatus | null
}

/** The agent sends a detail at least every 30 seconds, so one older than this means the agent (or its broker connection) has stopped. */
export const STALE_DETAIL_SECONDS = 90

/** Nothing known: what the route answers when MQTT is off or the Pi has said nothing. */
export const NO_PRESENCE: PresenceStatus = Object.freeze({ present: null, camera: null, detail: null })

/** Whether the Pi has said anything about presence, which is when the pages show it. */
export function presenceKnown(status: PresenceStatus | null | undefined): boolean {
  return status != null && (status.present !== null || status.camera !== null || status.detail !== null)
}

/** A parsed detail as the API sends it, `ageSeconds` after it arrived: the inputs become a list in the order the agent sent them. */
export function presenceDetailStatus(detail: PresenceDetail, ageSeconds: number): PresenceDetailStatus {
  return {
    state: detail.state,
    mode: detail.mode,
    reason: detail.reason,
    failed: detail.failed,
    inputs: Object.entries(detail.inputs).map(([id, input]) => ({ id, ...input })),
    age_seconds: Math.max(0, Math.floor(ageSeconds)),
  }
}
