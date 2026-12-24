import type { Motion, NightText, Orientation, TakeoverArtPlace, Theme } from '../../shared/display'
import type { WeatherCondition } from '../../shared/weather'
import { DISPLAY_PREFERENCE_KEYS } from '../../shared/settings'
import type { DisplayPreferenceKey, DisplayPreferences, NightAction, PreferencesUpdate } from '../../shared/settings'
import { STYLE_LABELS, STYLED_COMPONENT_LABELS, STYLED_COMPONENTS } from '../../shared/styles'
import type { Style, StyleOverrides, StyledComponent, ViewStyles } from '../../shared/styles'
import { sameJson } from '../../shared/same-json'
import { requestFailure } from './remote'

// The Displays tab's editable preferences (PR 5.6): the helpers the two forms
// share. A form keeps a draft, a copy of the values in force that the person
// edits. Saving sends only the keys they changed, and Reset sends the key in
// `reset`, so the server drops its saved change and the config's value is back.

export const THEME_LABELS: Record<Theme, string> = { light: 'Light', dark: 'Dark' }
export const WEEK_START_LABELS = { monday: 'Monday', sunday: 'Sunday' } as const
export const NIGHT_TEXT_LABELS: Record<NightText, string> = { none: 'None', first_event: 'First event', next_alarm: 'Next alarm' }
export const ORIENTATION_LABELS: Record<Orientation, string> = { auto: 'Auto', landscape: 'Landscape', portrait: 'Portrait' }
export const MOTION_LABELS: Record<Motion, string> = { off: 'Off', subtle: 'Subtle' }
export const TAKEOVER_ART_LABELS: Record<TakeoverArtPlace, string> = { behind: 'Behind', over_in_portrait: 'Over in portrait', over: 'Over' }
export const NIGHT_ACTION_LABELS: Record<NightAction, string> = { none: 'Nothing', night_view: 'Show a layout', screen_off: 'Screen off' }

/** The two sections a display's preferences are split into on its card (issue 236), and the keys each edits. */
export type DisplayPreferencePart = 'look' | 'timing'
const TIMING_KEYS: readonly DisplayPreferenceKey[] = ['schedule', 'resume_after_minutes', 'month_return_minutes']
export const DISPLAY_PART_KEYS: Record<DisplayPreferencePart, readonly DisplayPreferenceKey[]> = {
  look: DISPLAY_PREFERENCE_KEYS.filter(key => !TIMING_KEYS.includes(key)),
  timing: TIMING_KEYS,
}

/** The views with a weather-on-dates switch, in the order the form lists them, and what each is called there. */
export const WEATHER_ON_DATES_KEYS = ['month', 'week', 'week_parts', 'agenda'] as const
export const WEATHER_ON_DATES_LABELS: Record<(typeof WEATHER_ON_DATES_KEYS)[number], string> = { month: 'Month', week: 'Week', week_parts: 'Day parts', agenda: 'Agenda' }

/** The conditions an animation can be chosen for, in the order the form lists them: the wet ones first, as those are the ones with an animation to match. */
export const WEATHER_ANIMATION_CONDITIONS = [
  'rainy', 'pouring', 'lightning-rainy', 'snowy', 'snowy-rainy', 'hail', 'lightning',
  'sunny', 'clear-night', 'partlycloudy', 'cloudy', 'fog', 'windy', 'windy-variant', 'exceptional',
] as const satisfies readonly WeatherCondition[]

/** The per-view styles in words, for "Reset to …": each view that has a style of its own, or "Same as display" for none. */
export function stylesText(styles: StyleOverrides): string {
  const set = STYLED_COMPONENTS.filter(component => styles[component] !== undefined)
  if (set.length === 0) return 'Same as display'
  return set.map(component => `${STYLED_COMPONENT_LABELS[component]} ${STYLE_LABELS[styles[component]!].toLowerCase()}`).join(', ')
}

/** A display's style in a few words, for the status line: "Soft style", or "Classic style, Soft month" when one view differs, or how many when more do. */
export function styleSummary(style: Style, styles: ViewStyles): string {
  const differing = STYLED_COMPONENTS.filter((component): component is StyledComponent => styles[component] !== style)
  const base = `${STYLE_LABELS[style]} style`
  if (differing.length === 0) return base
  if (differing.length === 1) return `${base}, ${STYLE_LABELS[styles[differing[0]!]]} ${STYLED_COMPONENT_LABELS[differing[0]!].toLowerCase()}`
  return `${base}, ${differing.length} calendars differ`
}

/** `07:00`, for a whole hour of the day (24 is the end of it). */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

const minutes = (count: number): string => `${count} ${count === 1 ? 'minute' : 'minutes'}`

/** What a display's closed Look section says. The theme and style are in the card's heading already. */
export function lookSummary(values: Pick<DisplayPreferences, 'orientation' | 'week_start' | 'week_hours'>): string {
  return [
    `${ORIENTATION_LABELS[values.orientation]} orientation`,
    `Week starts on ${WEEK_START_LABELS[values.week_start]}`,
    `${hourLabel(values.week_hours.from)} to ${hourLabel(values.week_hours.to)}`,
  ].join(' · ')
}

/** What a display's closed Schedule and timing section says. `name` is the schedule's, when the library is known. */
export function timingSummary(values: Pick<DisplayPreferences, 'schedule' | 'resume_after_minutes' | 'month_return_minutes'>, name?: string): string {
  return [
    ...(values.schedule === null ? ['No schedule'] : [name ?? values.schedule, `Resumes after ${minutes(values.resume_after_minutes)}`]),
    `Month returns after ${minutes(values.month_return_minutes)}`,
  ].join(' · ')
}

/** Whether two preference values are the same, looking inside week hours and quiet hours, whatever order their keys are in. */
export function sameValue(a: unknown, b: unknown): boolean {
  return sameJson(a, b)
}

/** A copy of a set of values to edit, which may be a reactive object (so not `structuredClone`). */
export function draftOf<T extends object>(values: T): T {
  return JSON.parse(JSON.stringify(values)) as T
}

/** The keys whose draft differs from what is in force, in key order. */
export function editedKeys<T extends object>(draft: T, values: T, keys: readonly (keyof T & string)[]): (keyof T & string)[] {
  return keys.filter(key => !sameValue(draft[key], values[key]))
}

/** What to PUT to save the draft: only the edited keys, or null when nothing was edited. */
export function saveUpdate<T extends object>(draft: T, values: T, keys: readonly (keyof T & string)[]): PreferencesUpdate<T> | null {
  const edited = editedKeys(draft, values, keys)
  if (edited.length === 0) return null
  const set: Partial<T> = {}
  for (const key of edited) set[key] = draft[key]
  return { set }
}

/**
 * The draft once the server has answered with new values: a key takes the new
 * value if it was just sent or if the person hadn't edited it; a key they
 * edited and didn't send (the answer came from another save) is kept.
 */
export function refreshedDraft<T extends object>(draft: T, before: T, after: T, keys: readonly (keyof T & string)[], sent: readonly string[]): T {
  const next = draftOf(after)
  for (const key of keys) {
    if (!sent.includes(key) && !sameValue(draft[key], before[key])) next[key] = draft[key]
  }
  return next
}

/** A number box's text as a number, or null when it is blank or isn't one. */
export function numberOrNull(text: string): number | null {
  if (text.trim() === '') return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

/** What a failed save came to: the status, the server's message and, for a 400, a message per refused key. */
export interface PreferenceFailure {
  status: number | null
  message: string | null
  fields: Record<string, string>
}

/** Reads a failed `$fetch` of a preferences write. A 400's `data.fields` is kept as the server worded it. */
export function preferenceFailure(error: unknown): PreferenceFailure {
  const { status, message } = requestFailure(error)
  const fields: Record<string, string> = {}
  const body = typeof error === 'object' && error !== null ? (error as { data?: { data?: { fields?: unknown }, fields?: unknown } | null }).data : null
  const raw = body?.data?.fields ?? body?.fields
  if (status === 400 && typeof raw === 'object' && raw !== null) {
    for (const [key, text] of Object.entries(raw)) {
      if (typeof text === 'string') fields[key] = text
    }
  }
  return { status, message, fields }
}
