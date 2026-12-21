import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import type { IncomingHttpHeaders, Server as HttpServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import type { AddressInfo, Server as TcpServer, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Aedes } from 'aedes'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, setup } from '@nuxt/test-utils/e2e'
import type { WeatherResponse } from '../../shared/weather'
import type { EventsResponse } from '../../shared/types/events'
import { builtApp } from '../helpers/builtApp'

// Issue 207: the services follow the config. A save on the System or Home Assistant tab changes
// the connection a service is using, and the service moves to the new one with
// no restart. Two fake Home Assistants and two fake brokers stand in for the
// old and the new.
const appDir = fileURLToPath(new URL('../..', import.meta.url))
const DEADLINE_MS = 20_000

/** Polls `read` until it gives something other than undefined, or the deadline passes. */
async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + DEADLINE_MS
  for (;;) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

interface FakeHa {
  port: number
  token: string
  seen: { method: string | undefined, url: string | undefined, headers: IncomingHttpHeaders }[]
  stop: () => Promise<void>
}

/** A Home Assistant with `weather.home` in `condition` and the calendar `calendar.bins` with one event, `waste`, that wants `token`. */
async function startHa(token: string, condition: string, waste: string): Promise<FakeHa> {
  const seen: FakeHa['seen'] = []
  const server: HttpServer = createHttpServer((request, response) => {
    request.resume()
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, headers: request.headers })
      if (request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(401).end()
        return
      }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      if (request.method === 'GET' && request.url === '/api/states/weather.home') {
        response.end(JSON.stringify({ entity_id: 'weather.home', state: condition, attributes: { temperature: 12.4, temperature_unit: '°C' }, last_updated: '2026-10-28T11:00:00+00:00' }))
      }
      else if (request.method === 'POST' && request.url === '/api/services/weather/get_forecasts?return_response') {
        response.end(JSON.stringify({ changed_states: [], service_response: { 'weather.home': { forecast: [] } } }))
      }
      else if (request.method === 'GET' && request.url?.startsWith('/api/calendars/calendar.bins')) {
        response.end(JSON.stringify([{ summary: waste, start: { date: '2026-10-14' }, end: { date: '2026-10-15' }, uid: `${waste}-1014` }]))
      }
      else {
        response.writeHead(404).end()
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    token,
    seen,
    async stop() {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

interface FakeBroker {
  url: string
  /** Connections accepted since the start, and the ones open now. */
  connects: () => number
  open: () => number
  /** Every payload published on a topic, in order. */
  published: (topic: string) => string[]
  /** Every topic anything was published on. */
  topics: () => string[]
  stop: () => Promise<void>
}

async function startBroker(): Promise<FakeBroker> {
  const aedes = await Aedes.createBroker()
  const sockets = new Set<Socket>()
  const server: TcpServer = createTcpServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    aedes.handle(socket)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  let connects = 0
  const topics = new Map<string, string[]>()
  aedes.on('client', () => connects++)
  aedes.on('publish', (packet) => {
    const payloads = topics.get(packet.topic) ?? []
    payloads.push(packet.payload.toString())
    topics.set(packet.topic, payloads)
  })
  return {
    url: `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`,
    connects: () => connects,
    open: () => sockets.size,
    published: topic => topics.get(topic) ?? [],
    topics: () => [...topics.keys()],
    async stop() {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await new Promise<void>(resolve => aedes.close(() => resolve()))
    },
  }
}

describe('the services follow a saved connection setting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  const haA = await startHa('token-A-0123456789abcdef', 'rainy', 'Waste from A')
  const haB = await startHa('token-B-fedcba9876543210', 'sunny', 'Waste from B')
  const broker1 = await startBroker()
  const broker2 = await startBroker()
  afterAll(async () => {
    await Promise.all([haA.stop(), haB.stop(), broker1.stop(), broker2.stop()])
    rmSync(dir, { recursive: true, force: true })
  })

  const bins = `  - id: bins
    person: home
    source: { type: homeassistant, entity_id: calendar.bins }
`
  const dev = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8').replaceAll('file:./', `file:${appDir}/`).replace('\ndisplays:', `${bins}\ndisplays:`)
  const configFile = join(dir, 'config.yaml')
  writeFileSync(configFile, `${dev}
homeassistant:
  url: http://127.0.0.1:${haA.port}
  token: ${haA.token}
weather:
  entity_id: weather.home
mqtt:
  url: ${broker1.url}
sync:
  months_back: 60
  months_ahead: 60
`)

  await setup({ ...builtApp, env: { WALLCAL_CONFIG_FILE: configFile, WALLCAL_DATA_DIR: join(dir, 'data') } })

  const availability = 'wallcal/hallway/availability'
  const currentCondition = async () => (await $fetch<WeatherResponse>('/api/weather')).weather?.current.condition
  const binTitles = async () => (await $fetch<EventsResponse>('/api/events?from=2026-10-01&to=2026-11-01')).events.filter(event => event.calendar_id === 'bins').map(event => event.title)

  it('starts on Home Assistant A and broker 1', async () => {
    expect(await until('weather from A', async () => await currentCondition())).toBe('rainy')
    await until('waste from A', async () => (await binTitles()).includes('Waste from A') || undefined)
    await until('broker 1 online', () => broker1.published(availability).includes('online') || undefined)
  })

  it('PUT /homeassistant moves the weather and the calendar to Home Assistant B', async () => {
    await $fetch('/api/settings/homeassistant', { method: 'PUT', body: { url: `http://127.0.0.1:${haB.port}`, token: haB.token } })

    await until('weather from B', async () => (await currentCondition()) === 'sunny' || undefined)
    // The calendar is synced from B straight after the save, with no refresh asked for.
    await until('waste from B', async () => (await binTitles()).includes('Waste from B') || undefined)
    expect(await binTitles()).not.toContain('Waste from A')
    expect(haB.seen.length).toBeGreaterThan(0)
    for (const request of haB.seen) expect(request.headers.authorization).toBe(`Bearer ${haB.token}`)
    expect(haB.seen.some(request => request.url === '/api/states/weather.home')).toBe(true)
    expect(haB.seen.some(request => request.url?.startsWith('/api/calendars/calendar.bins'))).toBe(true)
    // And A is left alone from here on.
    const before = haA.seen.length
    await $fetch('/api/refresh', { method: 'POST' })
    expect(haA.seen.length).toBe(before)
  })

  it('PUT /mqtt moves the display to broker 2, and broker 1 sees it go offline', async () => {
    const online1 = broker1.published(availability).filter(payload => payload === 'online').length
    expect(broker2.connects()).toBe(0)

    await $fetch('/api/settings/mqtt', { method: 'PUT', body: { url: broker2.url } })

    await until('broker 2 online', () => broker2.published(availability).includes('online') || undefined)
    await until('broker 1 offline', () => broker1.published(availability).at(-1) === 'offline' || undefined)
    expect(broker1.published(availability).filter(payload => payload === 'online')).toHaveLength(online1)
    await until('broker 1 emptied', () => broker1.open() === 0 || undefined)
    // The discovery configs are published again on the new broker.
    await until('discovery on broker 2', () => broker2.topics().some(topic => topic.startsWith('homeassistant/') && topic.endsWith('/config')) || undefined)
  })

  it('saving a display preference does not reconnect', async () => {
    const connects = broker2.connects()
    const published = broker2.published(availability).length

    await $fetch('/api/settings/preferences/displays/hallway', { method: 'PUT', body: { set: { theme: 'dark' } } })
    await $fetch('/api/settings/preferences/displays/hallway', { method: 'PUT', body: { set: { theme: 'light' } } })
    // A reconnect would be quick; give it a moment to show up, and look for the connection and the republished availability.
    await new Promise(resolve => setTimeout(resolve, 1500))

    expect(broker2.connects()).toBe(connects)
    expect(broker2.open()).toBe(1)
    expect(broker2.published(availability)).toHaveLength(published)
    expect(broker1.connects()).toBe(1)
  })

  it('DELETE /mqtt disconnects, and broker 2 sees offline', async () => {
    await $fetch('/api/settings/mqtt', { method: 'DELETE' })

    await until('broker 2 offline', () => broker2.published(availability).at(-1) === 'offline' || undefined)
    await until('broker 2 emptied', () => broker2.open() === 0 || undefined)
  })
})
