import { z } from 'zod'
import { backupManifestSchema } from '../../shared/backup'
import { CONFIG_KIND_INFO, CONFIG_KINDS } from '../../shared/config-kinds'
import type { ConfigKind, ConfigKindEntry } from '../../shared/config-kinds'
import { customLayoutInputSchema } from '../../shared/layouts'
import { photoPoolInputSchema } from '../../shared/photoPools'
import { scheduleInputSchema } from '../../shared/schedules'
import { specialDayInputSchema, specialDaySceneInputSchema } from '../../shared/special-days'
import { tileBodySchema } from '../../shared/tiles'
import { triggerBodySchema } from '../../shared/triggers'
import { calendarBodySchema } from '../settings/calendars'
import { displayBodySchema } from '../settings/displays'
import { cameraBodySchema } from '../settings/features'
import { groupBodySchema, personUpdateSchema } from '../settings/people'
import { displayPreferencesSchema, sharedPreferencesSchema } from '../settings/preferences'

// The JSON Schema of each thing the settings page can edit as code (issue
// 202), made from the zod schema the server checks its body with, so an agent
// that writes one to the schema writes what the route accepts. Read only: no
// secret is in a schema.

const SCHEMAS: Record<ConfigKind, z.ZodType> = {
  layout: customLayoutInputSchema,
  tile: tileBodySchema,
  schedule: scheduleInputSchema,
  special_day: specialDayInputSchema,
  special_day_scene: specialDaySceneInputSchema,
  photo_pool: photoPoolInputSchema,
  display_preferences: displayPreferencesSchema,
  shared_preferences: sharedPreferencesSchema,
  person: personUpdateSchema,
  group: groupBodySchema,
  calendar: calendarBodySchema,
  display: displayBodySchema,
  camera: cameraBodySchema,
  trigger: triggerBodySchema,
  backup: backupManifestSchema,
}

/** Where a kind's JSON Schema is served. */
export const schemaPath = (kind: ConfigKind): string => `/api/schemas/${kind}`

/** Every kind, with what it is and where it is read, written and described. */
export function configKinds(): ConfigKindEntry[] {
  return CONFIG_KINDS.map(kind => ({ kind, ...CONFIG_KIND_INFO[kind], schema: schemaPath(kind) }))
}

const cache = new Map<ConfigKind, Record<string, unknown>>()

/**
 * The JSON Schema of the body a kind's routes take, as it is written (the
 * input, so a field with a default may be left out). Checks only code can make
 * (two panes in one place, a greeting's placeholders) are not in it: the route
 * still says what is wrong with a body.
 */
export function configSchema(kind: ConfigKind): Record<string, unknown> {
  let schema = cache.get(kind)
  if (!schema) {
    const info = CONFIG_KIND_INFO[kind]
    schema = {
      ...z.toJSONSchema(SCHEMAS[kind], { io: 'input', unrepresentable: 'any' }),
      title: info.title,
      description: info.description,
    }
    cache.set(kind, schema)
  }
  return schema
}
