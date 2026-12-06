import { describe, expect, it } from 'vitest'
import type { PresenceInputStatus, PresenceStatus } from '../../../shared/presence'
import {
  presenceAgeLabel,
  presenceCameraLabel,
  presenceChip,
  presenceFromDetail,
  presenceInputExtras,
  presenceInputHealth,
  presenceInputState,
  presenceModeLabel,
  presenceNow,
  presenceStale,
  presenceStateLabel,
} from '../../../app/utils/presence'

const input = (changes: Partial<PresenceInputStatus> = {}): PresenceInputStatus => ({ id: 'radar', present: true, healthy: true, blind: false, ghosts: 0, ...changes })

describe('the fused state', () => {
  it('says who is there', () => {
    expect(presenceStateLabel(true)).toBe('Someone there')
    expect(presenceStateLabel(false)).toBe('Nobody')
    expect(presenceStateLabel(null)).toBe('No reading yet')
  })

  it('draws a chip, with a ring when there is no reading', () => {
    expect(presenceChip(true)).toEqual({ label: 'Someone there', tone: 'ok', detail: null })
    expect(presenceChip(null).tone).toBe('off')
  })

  it('reads the detail\'s ON and OFF', () => {
    expect(presenceFromDetail('ON')).toBe(true)
    expect(presenceFromDetail('OFF')).toBe(false)
    expect(presenceFromDetail(null)).toBeNull()
  })

  it('prefers the detail, and falls back to pi/presence', () => {
    const detail = { state: 'OFF' as const, mode: 'any' as const, reason: 'x', failed: false, inputs: [], age_seconds: 1 }
    expect(presenceNow({ present: true, camera: null, detail })).toBe(false)
    expect(presenceNow({ present: true, camera: null, detail: { ...detail, state: null } })).toBe(true)
    expect(presenceNow({ present: false, camera: null, detail: null } satisfies PresenceStatus)).toBe(false)
  })
})

describe('labels', () => {
  it('names the modes', () => {
    expect(presenceModeLabel('any')).toBe('Any sensor')
    expect(presenceModeLabel('confirm')).toBe('Confirmed')
    expect(presenceModeLabel('score')).toBe('Score')
  })

  it('says an input\'s own answer, and that null is not nobody', () => {
    expect(presenceInputState(true)).toBe('Someone')
    expect(presenceInputState(false)).toBe('Nobody')
    expect(presenceInputState(null)).toBe('Don\'t know')
  })

  it('says how an input is, worst first', () => {
    expect(presenceInputHealth(input())).toBe('Working')
    expect(presenceInputHealth(input({ blind: true }))).toBe('Can\'t see')
    expect(presenceInputHealth(input({ blind: true, off: true }))).toBe('Switched off')
    expect(presenceInputHealth(input({ healthy: false, blind: true, off: true }))).toBe('Failed')
  })

  it('names the camera switch', () => {
    expect(presenceCameraLabel('on')).toBe('On')
    expect(presenceCameraLabel('off')).toBe('Off')
  })
})

describe('presenceInputExtras', () => {
  it('has nothing for an input with no extras', () => {
    expect(presenceInputExtras(input())).toEqual([])
  })

  it('gives a distance to two places, or says nobody is in range', () => {
    expect(presenceInputExtras(input({ distance_m: 2.1 }))).toEqual(['2.10 m'])
    expect(presenceInputExtras(input({ distance_m: null }))).toEqual(['Nobody in range'])
  })

  it('counts people', () => {
    expect(presenceInputExtras(input({ people: 0 }))).toEqual(['0 people'])
    expect(presenceInputExtras(input({ people: 1 }))).toEqual(['1 person'])
    expect(presenceInputExtras(input({ people: 3 }))).toEqual(['3 people'])
    expect(presenceInputExtras(input({ people: null }))).toEqual(['No count'])
  })

  it('shows motion as a percentage', () => {
    expect(presenceInputExtras(input({ motion: 0.025 }))).toEqual(['Motion 2.5 %'])
    expect(presenceInputExtras(input({ motion: 0 }))).toEqual(['Motion 0 %'])
    expect(presenceInputExtras(input({ motion: null }))).toEqual(['No motion reading'])
  })

  it('shows unconfirmed readings only when there are some, last', () => {
    expect(presenceInputExtras(input({ ghosts: 3, people: 1 }))).toEqual(['1 person', '3 unconfirmed'])
  })
})

describe('age', () => {
  const aged = (age_seconds: number) => ({ age_seconds })

  it('is just now, then seconds', () => {
    expect(presenceAgeLabel(aged(0))).toBe('Updated just now')
    expect(presenceAgeLabel(aged(40))).toBe('Updated 40 s ago')
  })

  it('goes stale at 90 seconds, and counts minutes', () => {
    expect(presenceStale(aged(89))).toBe(false)
    expect(presenceStale(aged(90))).toBe(true)
    expect(presenceAgeLabel(aged(90))).toBe('No update for 1 minute')
    expect(presenceAgeLabel(aged(185))).toBe('No update for 3 minutes')
  })
})
