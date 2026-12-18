import { describe, expect, it } from 'vitest'
import { PERSON_PALETTE, TOO_CLOSE, badgeContrast, badgeReadable, colourDistance, firstFreeColour, isOneCharacter, lookalikeOf, normaliseHex, personUpdate } from '../../../app/utils/personColour'

describe('the person colour palette', () => {
  it('has the dark letter readable on every swatch', () => {
    for (const { colour, label } of PERSON_PALETTE) {
      expect(badgeReadable(colour), `${label} ${colour} (${badgeContrast(colour).toFixed(2)})`).toBe(true)
    }
  })

  it('has swatches that can be told apart, and no repeats', () => {
    expect(new Set(PERSON_PALETTE.map(swatch => swatch.colour)).size).toBe(PERSON_PALETTE.length)
    for (const a of PERSON_PALETTE) {
      for (const b of PERSON_PALETTE) {
        if (a !== b) expect(colourDistance(a.colour, b.colour), `${a.label} and ${b.label}`).toBeGreaterThanOrEqual(TOO_CLOSE)
      }
    }
  })

  it('is all in the form the config takes', () => {
    for (const { colour } of PERSON_PALETTE) expect(colour).toMatch(/^#[0-9A-F]{6}$/)
  })
})

describe('normaliseHex', () => {
  it('takes six or three digits, with or without the #, in capitals', () => {
    expect(normaliseHex('#c67139')).toBe('#C67139')
    expect(normaliseHex(' c67139 ')).toBe('#C67139')
    expect(normaliseHex('#abc')).toBe('#AABBCC')
  })

  it('answers null for anything else', () => {
    for (const text of ['', '#', '#12345', '#1234567', 'red', '#ggg000']) expect(normaliseHex(text)).toBeNull()
  })
})

describe('badgeReadable', () => {
  it('says the dark letter does not read on a dark colour', () => {
    expect(badgeReadable('#1F2A44')).toBe(false)
    expect(badgeReadable('#FFFFFF')).toBe(true)
  })
})

describe('lookalikeOf', () => {
  const people = [{ id: 'mum', colour: '#C67139' }, { id: 'theo', colour: '#5F94C4' }]

  it('finds the person whose colour is nearly the same', () => {
    expect(lookalikeOf('#C8733B', people)?.id).toBe('mum')
  })

  it('finds no one when every colour is clearly different', () => {
    expect(lookalikeOf('#9A7BC4', people)).toBeNull()
  })

  it('is 0 apart for the same colour', () => {
    expect(colourDistance('#5F94C4', '#5F94C4')).toBe(0)
  })
})

describe('personUpdate', () => {
  const entry = { values: { name: 'Mum', aliases: ['Mummy'], colour: '#C67139', initial: 'M' } }
  const same = { ...entry.values }

  it('sets only what differs from what is in force', () => {
    expect(personUpdate(entry, { ...same, colour: '#5F94C4' })).toEqual({ set: { colour: '#5F94C4' } })
  })

  it('is null when nothing changed', () => {
    expect(personUpdate(entry, same)).toBeNull()
  })

  it('sets a new name (trimmed) and aliases as a whole list', () => {
    expect(personUpdate(entry, { ...same, name: ' Mother ', aliases: ['Mummy', 'Mama'] })).toEqual({ set: { name: 'Mother', aliases: ['Mummy', 'Mama'] } })
    expect(personUpdate(entry, { ...same, name: 'Mum ', aliases: ['Mummy'] })).toBeNull()
  })
})

describe('isOneCharacter', () => {
  it('takes a letter or an emoji, and nothing longer or blank', () => {
    expect(isOneCharacter('M')).toBe(true)
    expect(isOneCharacter('🦊')).toBe(true)
    expect(isOneCharacter('MM')).toBe(false)
    expect(isOneCharacter(' ')).toBe(false)
    expect(isOneCharacter('')).toBe(false)
  })
})

describe('firstFreeColour', () => {
  it('is the first palette colour nobody has, whatever the case', () => {
    expect(firstFreeColour([])).toBe('#C67139')
    expect(firstFreeColour([{ colour: '#c67139' }, { colour: '#7A8A5E' }])).toBe('#D27FA0')
  })

  it('starts again when everyone has a palette colour', () => {
    expect(firstFreeColour(PERSON_PALETTE)).toBe('#C67139')
  })
})
