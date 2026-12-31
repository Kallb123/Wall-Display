import type { BinSettings, BinType } from '../../shared/settings'
import { calendarPatternProblem } from './calendarEditor'
import { normaliseHex } from './personColour'

// The logic behind the Calendars tab's bin days: what the form holds, the body
// a save sends, and the checks made before the server is asked. Pure: no Nuxt
// or Vue imports.

/** The colours bins and their lids tend to be. */
export const BIN_PALETTE: readonly { colour: string, label: string }[] = [
  { colour: '#3B3B3B', label: 'Black' },
  { colour: '#8A8F94', label: 'Grey' },
  { colour: '#7A4E2D', label: 'Brown' },
  { colour: '#3F8F4F', label: 'Green' },
  { colour: '#2F6FBF', label: 'Blue' },
  { colour: '#7B4FA3', label: 'Purple' },
  { colour: '#C23B34', label: 'Red' },
  { colour: '#E2762B', label: 'Orange' },
  { colour: '#EBC034', label: 'Yellow' },
  { colour: '#F4F1EA', label: 'White' },
]

/** The reminder's time when it is turned on. */
export const DEFAULT_REMIND_FROM = '18:00'

export interface BinDraft {
  /** Tells bins apart as they are removed, not part of the body. */
  key: number
  name: string
  match: string
  matchIn: ('title' | 'description')[]
  /** `#RRGGBB`. */
  colour: string
  /** One character, or empty for none. */
  initial: string
}

export interface BinsDraft {
  /** `HH:MM`, or null for no reminder. */
  remindFrom: string | null
  bins: BinDraft[]
}

let binKeys = 0

export function newBinDraft(bin: Partial<BinType> = {}): BinDraft {
  return {
    key: ++binKeys,
    name: bin.name ?? '',
    match: bin.match ?? '',
    matchIn: [...(bin.match_in ?? ['title'])],
    colour: normaliseHex(bin.colour ?? '') ?? BIN_PALETTE[0]!.colour,
    initial: bin.initial ?? '',
  }
}

/** The first bin colour that none of `bins` has, or the first one when all are taken. */
export const freeBinColour = (bins: readonly { colour: string }[]): string =>
  (BIN_PALETTE.find(({ colour }) => !bins.some(bin => bin.colour === colour)) ?? BIN_PALETTE[0]!).colour

export const binsDraft = (settings: BinSettings): BinsDraft => ({ remindFrom: settings.remind_from, bins: settings.types.map(bin => newBinDraft(bin)) })

export function binsBody(draft: BinsDraft): BinSettings {
  return {
    remind_from: draft.remindFrom,
    types: draft.bins.map(bin => ({
      name: bin.name.trim(),
      match: bin.match.trim(),
      match_in: (['title', 'description'] as const).filter(where => bin.matchIn.includes(where)),
      colour: bin.colour,
      ...(bin.initial.trim() && { initial: bin.initial.trim() }),
    })),
  }
}

/** The problems with the draft, by the body's paths (`types[0].match`), as the server names them. */
export function binErrors(draft: BinsDraft): Record<string, string> {
  const errors: Record<string, string> = {}
  if (draft.remindFrom === '') errors.remind_from = 'must be a time'
  draft.bins.forEach((bin, index) => {
    const path = `types[${index}]`
    const problem = calendarPatternProblem(bin.match.trim())
    if (bin.name.trim() === '') errors[`${path}.name`] = 'must not be empty'
    if (bin.match.trim() === '') errors[`${path}.match`] = 'must not be empty'
    else if (problem) errors[`${path}.match`] = `isn't a valid regular expression: ${problem}`
    if ([...bin.initial.trim()].length > 1) errors[`${path}.initial`] = 'must be a single character'
    if (bin.matchIn.length === 0) errors[`${path}.match_in`] = 'must include the title, the description or both'
  })
  return errors
}
