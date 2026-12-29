import type { CalendarConfig } from '../config/schema'

// What changed between two lists of the config's calendars (issue 207), for the
// sync plugin. Pure. The calendars are the resolved config's, so an address
// held in a secret is its value: a new address under the same secret name is a
// changed source. Nothing here is logged.

const sourceOf = (calendar: CalendarConfig): string => {
  const { source } = calendar
  return JSON.stringify(source.type === 'ics' ? [source.type, source.url] : [source.type, source.entity_id])
}

/** What is read from the config each time events are listed, so no stored event changes with it. */
const lookOf = (calendar: CalendarConfig): string => JSON.stringify([calendar.icon, calendar.colour, calendar.casing, calendar.rules])

export interface CalendarChanges {
  added: string[]
  removed: string[]
  /** Calendars in both whose source (its type, address or entity, not its poll interval) is different. */
  sourceChanged: string[]
  /** Calendars in both whose events look different: their icon, colour, casing or rules. */
  lookChanged: string[]
}

export function calendarChanges(before: readonly CalendarConfig[], after: readonly CalendarConfig[]): CalendarChanges {
  const was = new Map(before.map(calendar => [calendar.id, calendar]))
  const now = new Map(after.map(calendar => [calendar.id, calendar]))
  return {
    added: after.filter(calendar => !was.has(calendar.id)).map(calendar => calendar.id),
    removed: before.filter(calendar => !now.has(calendar.id)).map(calendar => calendar.id),
    sourceChanged: after.filter(calendar => {
      const old = was.get(calendar.id)
      return old !== undefined && sourceOf(old) !== sourceOf(calendar)
    }).map(calendar => calendar.id),
    lookChanged: after.filter((calendar) => {
      const old = was.get(calendar.id)
      return old !== undefined && lookOf(old) !== lookOf(calendar)
    }).map(calendar => calendar.id),
  }
}
