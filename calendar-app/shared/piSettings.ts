import { z } from 'zod'

// The Pi agent's settings that the app can change (issue 219), as the agent
// publishes them on `pi/settings/state` and answers on `pi/settings/result`.
// contracts/mqtt.json has the schemas; these follow them. A setting is named by
// its path in the agent's config, with a presence input named by its id:
// `presence.inputs.camera.light` is the `light` of the input whose id is
// `camera`. The agent checks every value itself, so the app only shapes the
// request and shows the answer.

const PATH = /^[\w.-]{1,128}$/
const pathSchema = z.string().regex(PATH)

export const PI_INPUT_TYPES = ['gpio', 'ld2410_uart', 'ld2420_uart', 'mqtt', 'camera'] as const
export type PiInputType = typeof PI_INPUT_TYPES[number]

/** Where a setting's value comes from: the agent's default, its config file, or a change made from the app. */
export type PiSettingSource = 'default' | 'file' | 'remote'

export const piSettingsStateSchema = z.strictObject({
  schema: z.literal(1),
  revision: z.number().int().min(0),
  agent_version: z.string().min(1),
  editable: z.boolean(),
  available: z.strictObject({
    sensors: z.strictObject({ button: z.boolean(), presence: z.boolean(), light: z.boolean() }),
    inputs: z.array(z.strictObject({ id: z.string().regex(/^[\w-]{1,32}$/), type: z.enum(PI_INPUT_TYPES) })),
  }),
  values: z.record(pathSchema, z.unknown()),
  source: z.record(pathSchema, z.enum(['default', 'file', 'remote'])),
})
export type PiSettingsState = z.infer<typeof piSettingsStateSchema>

export const piSettingsResultSchema = z.strictObject({
  request_id: z.string().min(1).max(64).nullable(),
  ok: z.boolean(),
  revision: z.number().int().min(0),
  applied: z.enum(['reloading', 'unchanged']).nullable(),
  errors: z.array(z.strictObject({ path: pathSchema.nullable(), message: z.string().min(1).max(300) })),
})
export type PiSettingsResult = z.infer<typeof piSettingsResultSchema>

/** A change asked for from the settings page: the revision it was made against, new values by path, and paths to put back to the file's value. */
export const piSettingsChangeSchema = z.strictObject({
  base_revision: z.number().int().min(0).nullable(),
  changes: z.record(pathSchema, z.unknown()).default({}),
  reset: z.array(pathSchema).max(100).default([]),
}).refine(change => Object.keys(change.changes).length + change.reset.length > 0, { message: 'Nothing to change' })
  .refine(change => Object.keys(change.changes).length + change.reset.length <= 100, { message: 'At most 100 settings at once' })
export type PiSettingsChange = z.infer<typeof piSettingsChangeSchema>

/** What the settings page is told about a display's Pi agent: whether the display's MQTT connection is up, and the agent's settings as it last published them (null until it has, or when the retained message was cleared). */
export interface PiSettingsStatus {
  connected: boolean
  state: PiSettingsState | null
}

export const NO_PI_SETTINGS: PiSettingsStatus = { connected: false, state: null }

function parseJson<T>(payload: string, schema: z.ZodType<T>): T | null {
  let json: unknown
  try {
    json = JSON.parse(payload)
  } catch {
    return null
  }
  const parsed = schema.safeParse(json)
  return parsed.success ? parsed.data : null
}

/** A `pi/settings/state` payload, or null when it isn't one (an agent from a newer schema included). */
export function parsePiSettingsState(payload: string): PiSettingsState | null {
  return parseJson(payload, piSettingsStateSchema)
}

/** A `pi/settings/result` payload, or null when it isn't one. */
export function parsePiSettingsResult(payload: string): PiSettingsResult | null {
  return parseJson(payload, piSettingsResultSchema)
}

/** The Pi agent's answer on `pi/camera/snapshot`: one small picture from the camera (base64 JPEG, at most 480 pixels wide) to draw the motion mask on, or why there is none. Never stored. */
export const piSnapshotSchema = z.union([
  z.strictObject({
    request_id: z.string().regex(/^[\w-]{1,64}$/),
    input: z.string().min(1).max(64).nullable(),
    ok: z.literal(true),
    jpeg: z.string().min(1).regex(/^[A-Za-z0-9+/=]+$/),
    width: z.number().int().min(1).max(4096),
    height: z.number().int().min(1).max(4096),
  }),
  z.strictObject({
    request_id: z.string().regex(/^[\w-]{1,64}$/),
    input: z.string().min(1).max(64).nullable(),
    ok: z.literal(false),
    error: z.string().min(1).max(300),
  }),
])
export type PiSnapshot = z.infer<typeof piSnapshotSchema>

/** The snapshot as the settings page gets it from `POST /api/settings/displays/:id/pi/snapshot`: the picture, or why there is none. */
export type PiSnapshotAnswer =
  | { ok: true, jpeg: string, width: number, height: number }
  | { ok: false, error: string }

/** Reads a `pi/camera/snapshot` answer, or null when it is not one. */
export function parsePiSnapshot(payload: string): PiSnapshot | null {
  return parseJson(payload, piSnapshotSchema)
}

/** The path of a setting of a presence input, by its id. */
export function piInputPath(inputId: string, key: string): string {
  return `presence.inputs.${inputId}.${key}`
}

/** The agent's camera input, if it has one (it allows one at most). */
export function piCameraInput(state: PiSettingsState): { id: string } | null {
  return state.available.inputs.find(input => input.type === 'camera') ?? null
}

/** A camera's `light` setting: off, on with the defaults, or on with a scale (lux per unit of luma / (exposure × gain)) and the camera's raw gain at 1×. */
export type PiCameraLight =
  | { on: false }
  | { on: true, scale: number | null, gain_unity: number | null }

/** Reads a camera's `light` value as the agent publishes it: `false`, `true` or `{ scale?, gain_unity? }`. Anything else reads as off. */
export function readPiCameraLight(value: unknown): PiCameraLight {
  if (value === true) return { on: true, scale: null, gain_unity: null }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    const number = (key: string) => typeof record[key] === 'number' ? record[key] : null
    return { on: true, scale: number('scale'), gain_unity: number('gain_unity') }
  }
  return { on: false }
}

/** The `light` value to send for a camera: `false`, `true`, or an object with only the parts that were given. */
export function writePiCameraLight(light: PiCameraLight): boolean | { scale?: number, gain_unity?: number } {
  if (!light.on) return false
  if (light.scale === null && light.gain_unity === null) return true
  return {
    ...(light.scale !== null ? { scale: light.scale } : {}),
    ...(light.gain_unity !== null ? { gain_unity: light.gain_unity } : {}),
  }
}
