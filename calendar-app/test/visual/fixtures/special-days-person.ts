import { resolutionRange, resolveSpecialDays } from '../../../shared/special-days'
import type { SpecialDay, SpecialDayPerson, SpecialDaysResolution } from '../../../shared/special-days'
import { DAYS, SCENES } from './special-days'

// A birthday linked to a person (PR S.5), kept apart from the fixture days so the
// existing baselines do not move: Theo's fourth birthday on Fri 30 Oct
// 2026, on the birthday scene, with no `who` typed (the greeting takes his name
// from the person). Theo's colour and initial are as in config.dev.yaml.

export const THEO: SpecialDayPerson = { id: 'theo', name: 'Theo', initial: 'T', colour: '#5F94C4' }

const isla = DAYS.find(day => day.id === 'isla-birthday')!

export const THEO_BIRTHDAY: SpecialDay = {
  ...isla,
  id: 'theo-birthday',
  name: 'Theo\'s birthday',
  month: 10,
  day: 30,
  who: null,
  person_id: 'theo',
  since_year: 2022,
  extra_art: null,
  extra_art_portrait: null,
}

/** What the server sends a display for `today`: Theo's birthday alone, linked to him. */
export function linkedDayOn(today: string): SpecialDaysResolution {
  return resolveSpecialDays([THEO_BIRTHDAY], SCENES, { ...resolutionRange(today), today, people: [THEO] })
}
