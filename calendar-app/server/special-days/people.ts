import type { SpecialDayPerson } from '../../shared/special-days'

// The configured people as special days read them (PR S.5): linking a day to a
// person, filling `{who}` and `{initial}` from them, and tinting the tile with
// their colour. Read from the config each time days are resolved, so a rename
// or a new colour follows at once.

/** The people in `config`, in config order, as a special day carries them: id, name, initial and colour. */
export function specialDayPeople(config: { people: readonly SpecialDayPerson[] }): SpecialDayPerson[] {
  return config.people.map(({ id, name, initial, colour }) => ({ id, name, initial, colour }))
}
