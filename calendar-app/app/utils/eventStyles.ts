import { isSingleEmoji } from '../../shared/emoji'
import { TRANSPARENT } from '../../shared/event-colour'
import type { Casing } from '../../shared/casing'
import type { EventStyle, EventStyleSettings } from '../../shared/settings'
import { calendarPatternProblem } from './calendarEditor'
import { normaliseHex } from './personColour'

// The logic behind the Calendars tab's event styles: what the form holds, the
// body a save sends, and the checks made before the server is asked. Pure: no
// Nuxt or Vue imports.

export interface EventStyleDraft {
  /** Tells styles apart as they move, not part of the body. */
  key: number
  match: string
  matchIn: ('title' | 'description')[]
  /** `#RRGGBB`, `transparent`, or empty to leave events the colour they have. */
  colour: string
  icon: string
  /** Empty to leave titles the casing they have. */
  casing: Casing | ''
}

/** An event background as the picker holds it: `#RRGGBB` in capitals, `transparent`, or empty for none set. */
export const eventColourDraft = (colour = ''): string => colour === TRANSPARENT ? TRANSPARENT : normaliseHex(colour) ?? ''

let styleKeys = 0

export function newEventStyleDraft(style: Partial<EventStyle> = {}): EventStyleDraft {
  return {
    key: ++styleKeys,
    match: style.match ?? '',
    matchIn: [...(style.match_in ?? ['title'])],
    colour: eventColourDraft(style.colour),
    icon: style.icon ?? '',
    casing: style.casing ?? '',
  }
}

export function eventStylesBody(drafts: readonly EventStyleDraft[]): EventStyleSettings {
  return {
    styles: drafts.map(draft => ({
      match: draft.match.trim(),
      match_in: (['title', 'description'] as const).filter(where => draft.matchIn.includes(where)),
      ...(draft.colour !== '' && { colour: draft.colour }),
      ...(draft.icon.trim() !== '' && { icon: draft.icon.trim() }),
      ...(draft.casing !== '' && { casing: draft.casing }),
    })),
  }
}

/** The problems with the styles, by the body's paths (`styles[0].match`), as the server names them. */
export function eventStyleErrors(drafts: readonly EventStyleDraft[]): Record<string, string> {
  const errors: Record<string, string> = {}
  drafts.forEach((draft, index) => {
    const path = `styles[${index}]`
    const problem = calendarPatternProblem(draft.match.trim())
    if (draft.match.trim() === '') errors[`${path}.match`] = 'must not be empty'
    else if (problem) errors[`${path}.match`] = `isn't a valid regular expression: ${problem}`
    if (draft.matchIn.length === 0) errors[`${path}.match_in`] = 'must include the title, the description or both'
    if (draft.icon.trim() !== '' && !isSingleEmoji(draft.icon.trim())) errors[`${path}.icon`] = 'must be a single emoji'
    if (draft.colour === '' && draft.icon.trim() === '' && draft.casing === '') errors[path] = 'needs a colour, an emoji or a casing'
  })
  return errors
}

/** A title for the preview: the first of the words matched, when they are plain words, else `Event`. */
export function eventStyleSample(match: string): string {
  const word = match.split('|')[0]!.trim()
  return /^[\p{L}\p{N}][\p{L}\p{N} '&-]*$/u.test(word) ? word[0]!.toUpperCase() + word.slice(1) : 'Event'
}
