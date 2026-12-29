import { describe, expect, it } from 'vitest'
import { applyCasing } from '../../../shared/casing'

describe('applyCasing', () => {
  it('leaves a title as it is when no casing is set', () => {
    expect(applyCasing('Swimming at THE pool', null)).toBe('Swimming at THE pool')
    expect(applyCasing('Swimming at THE pool', undefined)).toBe('Swimming at THE pool')
  })

  it('writes everything in small letters, or in capitals', () => {
    expect(applyCasing('🏊 Café with ÉLODIE', 'lowercase')).toBe('🏊 café with élodie')
    expect(applyCasing('🏊 Café with Élodie', 'uppercase')).toBe('🏊 CAFÉ WITH ÉLODIE')
  })

  it.each([
    // The small words stay small, except first and last.
    ['a trip to the zoo with nan', 'A Trip to the Zoo with Nan'],
    ['The Cat And The Hat', 'The Cat and the Hat'],
    ['what is it for', 'What Is It For'],
    // A new part starts afresh.
    ['theo: the big match', 'Theo: The Big Match'],
    ['dinner - the red lion (a pub)', 'Dinner - The Red Lion (A Pub)'],
    // Apostrophes, hyphens, numbers and accents.
    ['parents\' evening at isla’s school', 'Parents\' Evening at Isla’s School'],
    ['follow-up x-ray 7pm', 'Follow-Up X-Ray 7pm'],
    ['élodie\'s 5th birthday', 'Élodie\'s 5th Birthday'],
    ['🎂 the party', '🎂 The Party'],
    // Abbreviations and names keep their capitals, and shouting does not.
    ['PE kit and iPhone repair', 'PE Kit and iPhone Repair'],
    ['mrs McDonald on the NHS', 'Mrs McDonald on the NHS'],
    ['SWIMMING lesson', 'Swimming Lesson'],
    ['TRIP TO THE ZOO', 'Trip to the Zoo'],
    ['PE', 'PE'],
    // Addresses are left alone.
    ['call on meet.google.com today', 'Call on meet.google.com Today'],
    ['', ''],
  ])('capitalises the important words of "%s"', (title, expected) => {
    expect(applyCasing(title, 'title')).toBe(expected)
  })
})
