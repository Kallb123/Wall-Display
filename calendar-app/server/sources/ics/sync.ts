import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { createPeopleResolver } from '../../../shared/people'
import type { CalendarConfig, Group, Person, SyncConfig } from '../../config/schema'
import type { Db } from '../../db/client'
import { syncStatus } from '../../db/schema'
import { safeErrorMessage } from '../errors'
import { ensureCalendarRow, recordSyncStatus, replaceCalendarEvents } from '../store'
import type { ReplaceResult } from '../store'
import { syncWindow } from '../time'
import { expandIcs } from './expand'
import { fetchIcs } from './fetch'

// One ICS calendar, end to end: fetch (conditionally), expand over the sync
// window, replace the stored events, record how it went. Nothing here runs by
// itself. The scheduler calls it on each calendar's poll interval and adds
// backoff for the calendars that fail.

export interface SyncIcsArgs {
  db: Db
  /** A calendar whose source is `ics`. */
  calendar: CalendarConfig
  /** Everyone in the config, for person detection. */
  people: readonly Person[]
  /** Groups of people, for person detection. */
  groups?: readonly Group[]
  /** The display time zone. */
  timeZone: string
  sync: SyncConfig
  /** Default: the current time. */
  now?: Date
  /** For tests. Default: the global `fetch`. */
  fetch?: typeof fetch
}

export type SyncIcsResult =
  | { status: 'not-modified' }
  | ({ status: 'updated', warnings: string[] } & ReplaceResult)

/**
 * Syncs one calendar. Throws if the fetch or the parse fails, after recording
 * the (URL-free) reason in `sync_status` and leaving the stored events as they
 * were.
 */
export async function syncIcsCalendar({ db, calendar, people, groups = [], timeZone, sync, now = new Date(), fetch: fetchFn }: SyncIcsArgs): Promise<SyncIcsResult> {
  if (calendar.source.type !== 'ics') throw new Error(`calendar "${calendar.id}" is not an ICS calendar`)
  const { url } = calendar.source

  ensureCalendarRow(db, calendar, people, groups, timeZone)
  const window = syncWindow(now, timeZone, sync.months_back, sync.months_ahead)
  // What the stored events were expanded for. A feed that hasn't changed still
  // has to be read again when the window moves (a new month), or the zone or
  // default person changed, or the calendar's address did (issue 207: a sync
  // for the old address may finish after the new one was saved, and its
  // validators must not be used to ask the new feed whether it changed).
  const expansionKey = [window.start.toISOString(), window.end.toISOString(), timeZone, calendar.person, createHash('sha256').update(url).digest('hex').slice(0, 16)].join('|')
  const stored = db.select().from(syncStatus).where(eq(syncStatus.calendarId, calendar.id)).get()
  const previous = stored?.expansionKey === expansionKey ? stored : undefined
  const attemptedAt = now

  try {
    const response = await fetchIcs(url, {
      etag: previous?.etag ?? null,
      lastModified: previous?.lastModified ?? null,
    }, { fetch: fetchFn })

    if (response.status === 'not-modified') {
      recordSyncStatus(db, calendar.id, { lastAttemptAt: attemptedAt, lastSuccessAt: attemptedAt, lastError: null })
      return { status: 'not-modified' }
    }

    const { events, warnings } = expandIcs(response.body, window, { timeZone })
    const result = replaceCalendarEvents(db, calendar.id, events, createPeopleResolver(calendar, people, groups, timeZone))
    // Only now, with the events safely stored, remember the validators.
    recordSyncStatus(db, calendar.id, {
      lastAttemptAt: attemptedAt,
      lastSuccessAt: attemptedAt,
      lastError: null,
      etag: response.etag,
      lastModified: response.lastModified,
      expansionKey,
      eventCount: result.total,
    })
    return { status: 'updated', warnings, ...result }
  } catch (error) {
    recordSyncStatus(db, calendar.id, { lastAttemptAt: attemptedAt, lastError: safeErrorMessage(error) })
    throw error
  }
}
