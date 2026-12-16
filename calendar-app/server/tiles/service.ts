import { readingOf, tileAttributes, tileEntities, tileShowsOn, wallTileOf } from '../../shared/tiles'
import type { EntityReading, TileBody, WallTiles } from '../../shared/tiles'
import { safeErrorMessage } from '../sources/errors'
import { MAX_JITTER_MS, retryDelayMs } from '../sources/scheduler'

// Keeps the readings of the tiles' entities up to date and works out what each
// display is sent (issue 73). It reads every entity a tile or one of its
// conditions names in two ways: by polling (the same shape as the timers: a
// first poll soon after start, backing off while Home Assistant fails, one
// fetch at a time, the last good answer kept) and from states pushed in by the
// WebSocket (see the plugin), which are applied at once.
//
// A reading that has not been refreshed for `staleMs` is kept, and marked as
// stale, so the wall goes on showing the last known value and can say it is
// old. Which tiles show is not decided here: the conditions include the time of
// day, so the display checks them against its own clock (shared/tiles.ts), and
// is sent every tile with the readings it needs. What a fetch does is injected,
// so this file holds no network code and a test drives it with fake timers.
//
// The tiles are edited on the settings page, so the list can change while the
// service runs (`update`): an entity that is still read keeps its reading, one
// that is new is read at once, and one that no tile reads any more is dropped.

/** A tile as the service is given it: what the display draws, and which displays it shows on (null for every one). */
export type ServiceTile = TileBody & { id: string }

export interface TilesServiceOptions {
  /** The tiles, in the order they are drawn. */
  tiles: readonly ServiceTile[]
  /** The ids of the displays in the config: where a tile with no `displays` shows. */
  displayIds: readonly string[]
  /** Fetches one entity's state object, unread. May throw: the service backs off and tries again. */
  load: (entityId: string) => Promise<unknown>
  /** The time between polls of each entity, in milliseconds. */
  intervalMs: number
  /** How long a reading may go without being refreshed before it is marked stale, in milliseconds. */
  staleMs: number
  /** Called with a display's tiles and readings whenever what it would be sent changes. */
  onChange: (displayId: string, tiles: WallTiles) => void
  /** For tests. Default: `Math.random`. */
  random?: () => number
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn' | 'error'>
}

/** How one entity's polls went. Neither field holds a URL or a token. */
export interface TilesEntityStatus {
  entity_id: string
  last_success_at: string | null
  last_error: string | null
}

/** How the last polls went, for anything that wants to say so. */
export interface TilesStatus {
  /** The most recent time any entity was read (polled or pushed), as an ISO 8601 instant, or null if none has been. */
  last_success_at: string | null
  /** The safe message of the first entity whose last poll failed, otherwise null. */
  last_error: string | null
  entities: TilesEntityStatus[]
}

export interface TilesService {
  /** Schedules the first poll of each entity, a little apart. */
  start: () => void
  /** Cancels everything that is waiting and ignores whatever is still in flight. */
  stop: () => void
  /** A display's tiles in order, with the readings of the entities they read. No tiles for a display that has none. */
  get: (displayId: string) => WallTiles
  /** Takes a new list of tiles (after an edit), reads the entities it adds at once, drops those it no longer needs, and tells each display whose tiles changed. */
  update: (tiles: readonly ServiceTile[]) => void
  /** The entities the tiles read now, in the order they were first needed. */
  entities: () => string[]
  /** The last reading of every entity the tiles read, by entity id. None for an entity not read yet. */
  readings: () => WallTiles['readings']
  /** A state from the WebSocket, applied at once: the entity's state object, or null for an entity that was removed. Entities that are not read are ignored. */
  push: (entityId: string, state: unknown) => void
  status: () => TilesStatus
  /** Polls every entity now. Never rejects. An entity with a poll in flight is waited for rather than asked again. */
  refresh: () => Promise<void>
}

interface Tracked {
  entityId: string
  /** The attributes the tiles read of it. */
  attributes: ReadonlySet<string>
  /** The last good reading, or null before the first. */
  reading: EntityReading | null
  /** Goes up with each pushed state, so a poll that started before one doesn't undo it. */
  version: number
  failures: number
  /** The failure last logged, so the same one is not logged at every poll. */
  loggedError: string | null
  lastError: string | null
  lastSuccessAt: string | null
  timer: ReturnType<typeof setTimeout> | undefined
  /** Marks the reading stale when it has not been refreshed in time. */
  staleTimer: ReturnType<typeof setTimeout> | undefined
  running: Promise<void> | undefined
}

export function createTilesService(options: TilesServiceOptions): TilesService {
  const { load, intervalMs, staleMs, onChange, random = Math.random, log = console } = options
  let started = false
  let stopped = false

  const tracked = new Map<string, Tracked>()
  const newTracked = (entityId: string, wanted: ReadonlySet<string>): Tracked => ({
    entityId,
    attributes: wanted,
    reading: null,
    version: 0,
    failures: 0,
    loggedError: null,
    lastError: null,
    lastSuccessAt: null,
    timer: undefined,
    staleTimer: undefined,
    running: undefined,
  })

  /** Each display's tiles, and the entities they read, worked out when the tiles change. */
  let perDisplay = new Map<string, { tiles: WallTiles['tiles'], entities: string[] }>()

  /** Takes a list of tiles: which entities to read, with which attributes, and what each display gets. Returns the entities it starts reading, and those whose attributes grew. */
  function take(list: readonly ServiceTile[]): Tracked[] {
    const wanted = tileAttributes(list)
    const toRead: Tracked[] = []
    for (const [entityId, entity] of tracked) {
      if (wanted.has(entityId)) continue
      clearTimeout(entity.timer)
      clearTimeout(entity.staleTimer)
      tracked.delete(entityId)
    }
    for (const [entityId, attributes] of wanted) {
      const entity = tracked.get(entityId)
      if (!entity) {
        const fresh = newTracked(entityId, attributes)
        tracked.set(entityId, fresh)
        toRead.push(fresh)
      } else if ([...attributes].some(name => !entity.attributes.has(name))) {
        entity.attributes = attributes
        toRead.push(entity)
      } else {
        entity.attributes = attributes
      }
    }
    perDisplay = new Map(options.displayIds.map((displayId) => {
      const mine = list.filter(tile => tileShowsOn(tile, displayId))
      return [displayId, { tiles: mine.map(wallTileOf), entities: [...new Set(mine.flatMap(tileEntities))] }]
    }))
    return toRead
  }
  take(options.tiles)

  function tilesFor(displayId: string): WallTiles {
    const mine = perDisplay.get(displayId)
    if (!mine) return { tiles: [], readings: {} }
    const readings: WallTiles['readings'] = {}
    for (const entityId of mine.entities) {
      const reading = tracked.get(entityId)?.reading
      if (reading) readings[entityId] = reading
    }
    return { tiles: mine.tiles, readings }
  }

  /** What each display was last sent (or has from connecting, before anything was read), as JSON to compare by value. */
  const sent = new Map(options.displayIds.map(displayId => [displayId, JSON.stringify(tilesFor(displayId))]))

  /** Tells the app about each display whose tiles or readings changed. */
  function publish(): void {
    if (stopped) return
    for (const displayId of options.displayIds) {
      const tiles = tilesFor(displayId)
      const json = JSON.stringify(tiles)
      if (sent.get(displayId) === json) continue
      sent.set(displayId, json)
      try {
        onChange(displayId, tiles)
      } catch (error) {
        log.error(`[tiles] telling the app about the change failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /** Takes what an entity says now, fresh, and starts the wait after which it goes stale. A removed entity (null) or one that is not a state keeps no reading. */
  function apply(entity: Tracked, raw: unknown): void {
    entity.reading = readingOf(raw, entity.attributes)
    entity.lastSuccessAt = new Date().toISOString()
    clearTimeout(entity.staleTimer)
    entity.staleTimer = setTimeout(() => {
      entity.staleTimer = undefined
      if (!entity.reading || entity.reading.stale) return
      entity.reading = { ...entity.reading, stale: true }
      publish()
    }, staleMs)
  }

  function schedule(entity: Tracked, delayMs: number): void {
    clearTimeout(entity.timer)
    // A refresh before start() fetches once and leaves the timing to start().
    if (stopped || !started || tracked.get(entity.entityId) !== entity) return
    entity.timer = setTimeout(() => {
      entity.timer = undefined
      void run(entity)
    }, delayMs)
  }

  function run(entity: Tracked): Promise<void> {
    const current = poll(entity).finally(() => {
      if (entity.running === current) entity.running = undefined
    })
    entity.running = current
    return current
  }

  /** One fetch of one entity, and its next one scheduled. Never rejects: a failing Home Assistant must not take the server down. */
  async function poll(entity: Tracked): Promise<void> {
    // A forced poll takes the place of the one that was waiting.
    clearTimeout(entity.timer)
    entity.timer = undefined
    const version = entity.version

    let raw: unknown
    try {
      raw = await load(entity.entityId)
    } catch (error) {
      const message = safeErrorMessage(error)
      if (stopped || tracked.get(entity.entityId) !== entity) return
      entity.failures++
      entity.lastError = message
      const delay = retryDelayMs(intervalMs, entity.failures)
      // The last good reading stays as it was, until it goes stale. Only the safe message is logged: the URL is a secret.
      if (message !== entity.loggedError) {
        entity.loggedError = message
        log.warn(`[tiles] ${entity.entityId}: ${message}; the last good reading is kept, trying again in ${Math.round(delay / 1000)} s`)
      }
      schedule(entity, delay)
      return
    }
    // After stop() the app may be shutting down, and an entity no tile reads any more is forgotten. Say nothing, do nothing.
    if (stopped || tracked.get(entity.entityId) !== entity) return

    if (entity.loggedError !== null) log.info(`[tiles] ${entity.entityId}: working again after ${entity.failures} failed ${entity.failures === 1 ? 'attempt' : 'attempts'}`)
    entity.failures = 0
    entity.lastError = null
    entity.loggedError = null
    schedule(entity, intervalMs)

    // A state pushed while this was in flight is newer than the answer, which is dropped.
    if (entity.version === version) apply(entity, raw)
    publish()
  }

  return {
    start() {
      if (started || stopped) return
      started = true
      for (const entity of tracked.values()) schedule(entity, random() * Math.min(MAX_JITTER_MS, intervalMs))
    },

    stop() {
      stopped = true
      for (const entity of tracked.values()) {
        clearTimeout(entity.timer)
        clearTimeout(entity.staleTimer)
        entity.timer = undefined
        entity.staleTimer = undefined
      }
    },

    get: displayId => tilesFor(displayId),

    update(list) {
      if (stopped) return
      const toRead = take(list)
      // The new ones are read now, not after a jitter: someone has just saved a tile and is looking at the wall.
      if (started) for (const entity of toRead) void (entity.running ?? run(entity))
      publish()
    },

    entities: () => [...tracked.keys()],

    readings() {
      const all: WallTiles['readings'] = {}
      for (const [entityId, entity] of tracked) if (entity.reading) all[entityId] = entity.reading
      return all
    },

    push(entityId, state) {
      const entity = tracked.get(entityId)
      if (!entity || stopped) return
      entity.version++
      apply(entity, state)
      publish()
    },

    status() {
      const all = [...tracked.values()]
      const successes = all.map(entity => entity.lastSuccessAt).filter((at): at is string => at !== null).sort()
      return {
        last_success_at: successes.at(-1) ?? null,
        last_error: all.find(entity => entity.lastError !== null)?.lastError ?? null,
        entities: all.map(entity => ({ entity_id: entity.entityId, last_success_at: entity.lastSuccessAt, last_error: entity.lastError })),
      }
    },

    async refresh() {
      if (stopped) return
      await Promise.all([...tracked.values()].map(entity => entity.running ?? run(entity)))
    },
  }
}
