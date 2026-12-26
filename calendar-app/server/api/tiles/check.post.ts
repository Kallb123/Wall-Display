import { countdownAttribute, readingOf, tileCheckSchema } from '../../../shared/tiles'
import type { ReadingValue, TileCheck } from '../../../shared/tiles'
import { safeErrorMessage } from '../../sources/errors'
import { parseWith } from '../../tiles/body'
import { fetchHaTileState } from '../../tiles/fetch'

const parseCheck = parseWith(tileCheckSchema, 'a check')

/** Attributes that are not offered in the editor's list: a picture's address carries a token. */
const HIDDEN_ATTRIBUTES = new Set(['entity_picture', 'access_token'])

const plain = (value: unknown): value is ReadingValue =>
  value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))

// Reads one entity from Home Assistant now, for the tile editor's preview: its
// state, unit and friendly name, the attribute the tile shows (if any), and the
// names of its other attributes to choose from, never their values. It is a
// POST so the remote PIN guards it, as it reads whatever Home Assistant has.
// 409 when Home Assistant is not set up; 502, with a message that holds no
// address or token, when it can't be read, such as an entity it doesn't have.
export default defineEventHandler(async (event): Promise<TileCheck> => {
  const { entity_id: entityId, attribute } = await readValidatedBody(event, parseCheck)
  const { homeassistant } = useConfig()
  if (!homeassistant) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: 'Home Assistant is not set up: add a homeassistant block to the config' })
  if (attribute !== undefined && HIDDEN_ATTRIBUTES.has(attribute)) {
    throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: `attribute "${attribute}" can't be shown on a tile` })
  }

  let raw: unknown
  try {
    raw = await fetchHaTileState(homeassistant, entityId)
  } catch (error) {
    throw createError({ statusCode: 502, statusMessage: 'Bad Gateway', message: safeErrorMessage(error) })
  }
  // With no attribute, the one a countdown would go by comes too (a timer's end), so the preview can count.
  const read = countdownAttribute({ entity_id: entityId, attribute })
  const reading = readingOf(raw, new Set(read === undefined ? [] : [read]))
  if (!reading) throw createError({ statusCode: 502, statusMessage: 'Bad Gateway', message: 'Home Assistant did not answer with an entity state' })

  const all = (raw as { attributes?: unknown }).attributes
  const source = typeof all === 'object' && all !== null ? all as Record<string, unknown> : {}
  const name = source.friendly_name
  return {
    entity_id: entityId,
    name: typeof name === 'string' && name !== '' ? name : null,
    reading,
    attributes: Object.keys(source).filter(key => !HIDDEN_ATTRIBUTES.has(key) && key !== 'friendly_name' && key !== 'unit_of_measurement' && plain(source[key])).sort(),
  }
})
