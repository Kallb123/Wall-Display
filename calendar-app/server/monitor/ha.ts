import type { HomeAssistantConfig } from '../config/schema'
import { discard, networkErrorMessage } from '../sources/http'
import { endpoint, fetchHaStateBody } from '../sources/haState'
import type { FetchHaStateOptions } from '../sources/haState'
import { MonitorError } from './errors'

// The two requests the monitor makes to Home Assistant's REST API: reading the
// media player's state, and calling one of its services. The state is handed on
// as it came, for parse.ts to make sense of: the same entity state object the
// WebSocket sends. Error messages never include the URL or the token (see
// MonitorError).

export type FetchMonitorOptions = FetchHaStateOptions

/** The media player services the app calls. */
export type MediaPlayerService = 'select_source' | 'turn_on' | 'turn_off'

const fail = (kind: 'fetch' | 'parse', message: string) => new MonitorError(kind, message)

/** The state object of the monitor's entity (`{ entity_id, state, attributes, ... }`), unread. Throws a MonitorError if the answer is not JSON or not an object. */
export async function fetchMonitorState(homeassistant: Pick<HomeAssistantConfig, 'url' | 'token'>, entityId: string, options: FetchMonitorOptions = {}): Promise<unknown> {
  const body = await fetchHaStateBody(homeassistant, entityId, options, fail, 'monitor')
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    throw new MonitorError('parse', 'the response is not JSON')
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) throw new MonitorError('parse', 'the response is not an entity state')
  return json
}

/** `POST /api/services/media_player/<service>` for the entity, with `data` (such as `{ source }`) beside its id. Resolves when Home Assistant accepted the call, which is not when the monitor has done it. Throws a MonitorError. */
export async function callMediaPlayer(
  homeassistant: Pick<HomeAssistantConfig, 'url' | 'token'>,
  service: MediaPlayerService,
  entityId: string,
  data: Record<string, unknown> = {},
  options: FetchMonitorOptions = {},
): Promise<void> {
  const fetchFn = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 30_000
  const url = endpoint(homeassistant.url, `/api/services/media_player/${service}`, fail)
  const init: RequestInit = {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${homeassistant.token}`, 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ entity_id: entityId, ...data }),
    signal: AbortSignal.timeout(timeoutMs),
  }

  let response: Response
  try {
    response = await fetchFn(url, init)
  } catch (error) {
    throw fail('fetch', networkErrorMessage(error, timeoutMs))
  }
  await discard(response)
  if (response.ok) return
  if (response.status === 401 || response.status === 403) throw fail('fetch', `Home Assistant refused the access token (HTTP ${response.status})`)
  throw fail('fetch', `HTTP ${response.status} ${response.statusText}`.trim())
}
