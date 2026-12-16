import type { HomeAssistantConfig } from '../config/schema'
import { fetchHaStateBody } from '../sources/haState'
import type { FetchHaStateOptions } from '../sources/haState'
import { TilesError } from './errors'

// Reads one tile entity's state from Home Assistant's REST API and hands it on
// as it came, for the service to cut down (`readingOf`, shared/tiles.ts): the
// same entity state object the WebSocket sends, so both ways in end up in one
// place. The request is in sources/haState.ts. Error messages never include the
// URL or the token (see TilesError).

export type FetchHaTileStateOptions = FetchHaStateOptions

/** The state object of one entity (`{ entity_id, state, attributes, ... }`), unread. Throws a TilesError if the answer is not JSON or not an object. */
export async function fetchHaTileState(homeassistant: Pick<HomeAssistantConfig, 'url' | 'token'>, entityId: string, options: FetchHaTileStateOptions = {}): Promise<unknown> {
  const body = await fetchHaStateBody(homeassistant, entityId, options, (kind, message) => new TilesError(kind, message), 'tile')
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    throw new TilesError('parse', 'the response is not JSON')
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) throw new TilesError('parse', 'the response is not an entity state')
  return json
}
