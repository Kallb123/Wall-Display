import { describe, expect, it } from 'vitest'
import { specialDayPeople } from '../../../server/special-days/people'

describe('specialDayPeople', () => {
  it('keeps the id, name, initial and colour of each person, in config order, and nothing else', () => {
    const config = {
      people: [
        { id: 'isla', name: 'Isla', initial: 'I', colour: '#D27FA0', aliases: ['Izzy'] },
        { id: 'theo', name: 'Theo', initial: 'T', colour: '#5F94C4', aliases: [] },
      ],
    }

    expect(specialDayPeople(config)).toEqual([
      { id: 'isla', name: 'Isla', initial: 'I', colour: '#D27FA0' },
      { id: 'theo', name: 'Theo', initial: 'T', colour: '#5F94C4' },
    ])
  })

  it('is empty for a config with no people', () => {
    expect(specialDayPeople({ people: [] })).toEqual([])
  })
})
