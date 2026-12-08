import { describe, expect, it } from 'vitest'
import { MonitorError } from '../../../server/monitor/errors'
import { callMediaPlayer, fetchMonitorState } from '../../../server/monitor/ha'

// The two requests against an injected fetch: no network.

const TOKEN = 'ha-long-lived-token-0123456789abcdef'
const BASE = 'http://ha.example.com:8123/prefix/'
const HA = { url: BASE, token: TOKEN }
const ENTITY = 'media_player.kitchen_monitor'

interface Seen {
  url: string
  init: RequestInit
}

function stub(respond: (seen: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = []
  const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
    const entry = { url: String(input), init: init ?? {} }
    seen.push(entry)
    return respond(entry)
  }) as typeof fetch
  return { fetch: fetchStub, seen }
}

const json = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

/** The error a request fails with, after checking that it says nothing about where it went or what it sent. */
async function failure(promise: Promise<unknown>): Promise<MonitorError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(MonitorError)
    const failed = error as MonitorError
    for (const text of [failed.message, failed.name, String(failed), JSON.stringify(failed), failed.stack ?? '']) {
      for (const secret of [TOKEN, 'ha.example.com', '8123', '/api/', 'prefix']) expect(text).not.toContain(secret)
    }
    expect(failed.cause).toBeUndefined()
    return failed
  }
  throw new Error('expected a failure')
}

describe('fetchMonitorState', () => {
  it('reads the entity with a GET and the token, under the base path', async () => {
    const { fetch, seen } = stub(() => json({ entity_id: ENTITY, state: 'on', attributes: {} }))

    const state = await fetchMonitorState(HA, ENTITY, { fetch })

    expect(state).toEqual({ entity_id: ENTITY, state: 'on', attributes: {} })
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe(`http://ha.example.com:8123/prefix/api/states/${ENTITY}`)
    expect(seen[0]!.init.method).toBeUndefined()
    expect(seen[0]!.init.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` })
  })

  it.each([401, 403])('says the token was refused on HTTP %i', async (status) => {
    const { fetch } = stub(() => json('no', status))

    const error = await failure(fetchMonitorState(HA, ENTITY, { fetch }))

    expect(error.message).toBe(`Home Assistant refused the access token (HTTP ${status})`)
  })

  it('names the entity, but nothing else, when it does not exist', async () => {
    const { fetch } = stub(() => json('no', 404))

    expect((await failure(fetchMonitorState(HA, ENTITY, { fetch }))).message).toBe(`Home Assistant has no entity "${ENTITY}" (HTTP 404)`)
  })

  it('does not take an answer that is not JSON or not an entity', async () => {
    expect((await failure(fetchMonitorState(HA, ENTITY, { fetch: stub(() => json('<html>')).fetch }))).kind).toBe('parse')
    expect((await failure(fetchMonitorState(HA, ENTITY, { fetch: stub(() => json([])).fetch }))).message).toBe('the response is not an entity state')
    expect((await failure(fetchMonitorState(HA, ENTITY, { fetch: stub(() => json('null')).fetch }))).kind).toBe('parse')
  })

  it('says a network failure without the address in it', async () => {
    const { fetch } = stub(() => { throw new TypeError(`fetch failed: connect ECONNREFUSED ha.example.com:8123 with ${TOKEN}`) })

    expect((await failure(fetchMonitorState(HA, ENTITY, { fetch }))).kind).toBe('fetch')
  })
})

describe('callMediaPlayer', () => {
  it('POSTs the service with the entity id and the data as JSON, and the token', async () => {
    const { fetch, seen } = stub(() => json([]))

    await callMediaPlayer(HA, 'select_source', ENTITY, { source: 'HDMI' }, { fetch })

    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe('http://ha.example.com:8123/prefix/api/services/media_player/select_source')
    expect(seen[0]!.init.method).toBe('POST')
    expect(seen[0]!.init.headers).toMatchObject({ 'Authorization': `Bearer ${TOKEN}`, 'Content-Type': 'application/json' })
    expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ entity_id: ENTITY, source: 'HDMI' })
  })

  it.each(['turn_on', 'turn_off'] as const)('sends %s with only the entity id', async (service) => {
    const { fetch, seen } = stub(() => json([]))

    await callMediaPlayer(HA, service, ENTITY, undefined, { fetch })

    expect(seen[0]!.url).toBe(`http://ha.example.com:8123/prefix/api/services/media_player/${service}`)
    expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ entity_id: ENTITY })
  })

  it.each([401, 403])('says the token was refused on HTTP %i', async (status) => {
    const { fetch } = stub(() => json('no', status))

    expect((await failure(callMediaPlayer(HA, 'turn_on', ENTITY, {}, { fetch }))).message).toBe(`Home Assistant refused the access token (HTTP ${status})`)
  })

  it('says the status of any other failure, and nothing from the body', async () => {
    const { fetch } = stub(() => new Response(`boom ${TOKEN} ha.example.com`, { status: 500, statusText: 'Internal Server Error' }))

    expect((await failure(callMediaPlayer(HA, 'turn_on', ENTITY, {}, { fetch }))).message).toBe('HTTP 500 Internal Server Error')
  })

  it('says a network failure without the address in it', async () => {
    const { fetch } = stub(() => { throw new TypeError(`fetch failed: connect ECONNREFUSED ha.example.com:8123 with ${TOKEN}`) })

    expect((await failure(callMediaPlayer(HA, 'turn_off', ENTITY, {}, { fetch }))).kind).toBe('fetch')
  })

  it('does not take a URL that is not one', async () => {
    const { fetch } = stub(() => json([]))

    await expect(callMediaPlayer({ url: 'not a url', token: TOKEN }, 'turn_on', ENTITY, {}, { fetch })).rejects.toThrow('the Home Assistant URL is not valid')
  })
})
