// What `GET /api/events` returns, shared by the server and the pages that show
// events. The wire format is snake_case, like the state and command contract.

/** A person on an event, with what the wall needs to draw them. */
export interface EventPerson {
  id: string
  name: string
  initial: string
  colour: string
}

/** A bin, as the wall draws it. */
export interface EventBin {
  name: string
  /** `#RRGGBB`. */
  colour: string
  /** One character drawn on it. */
  initial?: string
}

/** What makes an event a bin day. */
export interface EventBins {
  /** The bins that go out, in the order they are set up. Never empty. */
  types: EventBin[]
  /** `HH:MM`: when the wall starts to say so the evening before. Null for never. */
  remind_from: string | null
}

/** One event, or one instance of a recurring event, as the display and the remote see it. */
export interface CalendarEvent {
  id: number
  calendar_id: string
  /** The title as the source had it. */
  title: string
  /** What the wall shows: the title, with any names stripped, in the casing an event style, a rule or the calendar sets. */
  display_title: string
  /** One emoji to draw before the title, from an event style, else a calendar rule, else the calendar's `icon`. Null: none is set, or the title already starts with an emoji. */
  icon: string | null
  location: string | null
  /** ISO 8601 instants, in UTC. */
  start: string
  end: string
  all_day: boolean
  /** All-day events only: `YYYY-MM-DD`. */
  start_date: string | null
  /** All-day events only: `YYYY-MM-DD`, the day after the last day. */
  end_date: string | null
  /** In the order person detection found them; the first sets the colour. */
  people: EventPerson[]
  /** The background an event style, or else its calendar, gives the whole event, in place of its people's colours: `#RRGGBB`, or `transparent` for none. Left out when neither does. */
  style_colour?: string
  /** Set on a bin day: the wall draws the bins beside the day's number and leaves the event out of its lists. */
  bins?: EventBins
}

export interface EventsResponse {
  /** The range that was asked for, as ISO 8601 instants. */
  from: string
  to: string
  events: CalendarEvent[]
}
