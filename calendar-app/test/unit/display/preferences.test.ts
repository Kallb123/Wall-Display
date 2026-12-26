import { describe, expect, it } from 'vitest'
import type { DisplayPreferences } from '../../../shared/settings'
import { DISPLAY_PREFERENCE_KEYS } from '../../../shared/settings'
import {
  DISPLAY_PART_KEYS,
  draftOf,
  editedKeys,
  hourLabel,
  lookSummary,
  numberOrNull,
  preferenceFailure,
  refreshedDraft,
  sameValue,
  saveUpdate,
  styleSummary,
  stylesText,
  timingSummary,
} from '../../../app/utils/preferences'

const values: DisplayPreferences = {
  theme: 'light',
  highlight_font: 'caprasimo',
  style: 'soft', styles: {},
  week_start: 'monday',
  month_return_minutes: 5,
  week_hours: { from: 7, to: 21 },
  day_parts: { afternoon: 12, evening: 17 },
  weather_on_dates: { month: true, week: true, week_parts: true, agenda: true },
  weather_animations: {}, wind_above: null, wind_unit: null,
  show_locations: true,
  burn_in: true,
  motion: 'off',
  takeover_art: 'behind',
  night_text: 'none',
  orientation: 'auto',
}

describe('sameValue', () => {
  it('compares objects by what is in them', () => {
    expect(sameValue({ from: 7, to: 21 }, { from: 7, to: 21 })).toBe(true)
    expect(sameValue({ from: 7, to: 21 }, { from: 7, to: 22 })).toBe(false)
    expect(sameValue(null, { from: 1, to: 2 })).toBe(false)
    expect(sameValue(null, null)).toBe(true)
  })
})

describe('saveUpdate', () => {
  it('is null when nothing was edited', () => {
    expect(saveUpdate(draftOf(values), values, DISPLAY_PREFERENCE_KEYS)).toBeNull()
  })

  it('sends only the keys that were edited', () => {
    const draft = draftOf(values)
    draft.theme = 'dark'
    draft.week_hours.to = 22
    draft.day_parts.evening = 18
    expect(editedKeys(draft, values, DISPLAY_PREFERENCE_KEYS)).toEqual(['theme', 'week_hours', 'day_parts'])
    expect(saveUpdate(draft, values, DISPLAY_PREFERENCE_KEYS)).toEqual({ set: { theme: 'dark', week_hours: { from: 7, to: 22 }, day_parts: { afternoon: 12, evening: 18 } } })
  })

  it('sends the whole weather_on_dates when one view is switched', () => {
    const draft = draftOf(values)
    draft.weather_on_dates.week_parts = false
    expect(saveUpdate(draft, values, DISPLAY_PREFERENCE_KEYS)).toEqual({ set: { weather_on_dates: { month: true, week: true, week_parts: false, agenda: true } } })
  })

  it('sends show_locations when it is switched off', () => {
    const draft = draftOf(values)
    draft.show_locations = false
    expect(saveUpdate(draft, values, DISPLAY_PREFERENCE_KEYS)).toEqual({ set: { show_locations: false } })
  })

  it('does not send a key that was edited and put back', () => {
    const draft = draftOf(values)
    draft.burn_in = false
    draft.burn_in = true
    expect(saveUpdate(draft, values, DISPLAY_PREFERENCE_KEYS)).toBeNull()
  })

  it('keeps a null the person typed, for the server to turn away', () => {
    const draft = draftOf(values)
    draft.month_return_minutes = null as unknown as number
    expect(saveUpdate(draft, values, DISPLAY_PREFERENCE_KEYS)).toEqual({ set: { month_return_minutes: null } })
  })
})

describe('refreshedDraft', () => {
  const after = { ...values, theme: 'dark' as const }

  it('takes the answer for a key that was sent', () => {
    const draft = { ...draftOf(values), theme: 'dark' as const }
    expect(refreshedDraft(draft, values, after, DISPLAY_PREFERENCE_KEYS, ['theme']).theme).toBe('dark')
  })

  it('keeps an edit that was not sent, as when the answer came from another save', () => {
    const draft = { ...draftOf(values), burn_in: false }
    const next = refreshedDraft(draft, values, { ...values, theme: 'light' }, DISPLAY_PREFERENCE_KEYS, ['theme'])
    expect(next.burn_in).toBe(false)
    expect(next.theme).toBe('light')
  })

  it('takes new values for keys nobody edited', () => {
    expect(refreshedDraft(draftOf(values), values, after, DISPLAY_PREFERENCE_KEYS, []).theme).toBe('dark')
  })
})

describe('labels', () => {
  it('writes hours as times', () => {
    expect(hourLabel(7)).toBe('07:00')
    expect(hourLabel(24)).toBe('24:00')
  })
})

describe('numberOrNull', () => {
  it('is null for a blank or a non-number', () => {
    expect(numberOrNull('')).toBeNull()
    expect(numberOrNull('  ')).toBeNull()
    expect(numberOrNull('abc')).toBeNull()
    expect(numberOrNull('12')).toBe(12)
    expect(numberOrNull('2.5')).toBe(2.5)
  })
})

describe('preferenceFailure', () => {
  const failure = (statusCode: number, body: unknown) => Object.assign(new Error('x'), { statusCode, data: body })

  it('reads the fields of a 400, with the message', () => {
    const error = failure(400, { statusCode: 400, message: 'night_below_lux is needed', data: { fields: { night_below_lux: 'is needed when night_action is night_view' } } })
    expect(preferenceFailure(error)).toEqual({ status: 400, message: 'night_below_lux is needed', fields: { night_below_lux: 'is needed when night_action is night_view' } })
  })

  it('has no fields for another status, or a body without them', () => {
    expect(preferenceFailure(failure(500, { message: 'Boom', data: { fields: { a: 'b' } } })).fields).toEqual({})
    expect(preferenceFailure(failure(400, { message: 'Bad' })).fields).toEqual({})
  })

  it('ignores field messages that are not text', () => {
    expect(preferenceFailure(failure(400, { data: { fields: { a: 1, b: 'ok' } } })).fields).toEqual({ b: 'ok' })
  })

  it('has no status when the server never answered', () => {
    expect(preferenceFailure(new TypeError('Failed to fetch'))).toEqual({ status: null, message: null, fields: {} })
  })
})

describe('per-view styles in words', () => {
  it('stylesText lists the views with a style of their own', () => {
    expect(stylesText({})).toBe('Same as display')
    expect(stylesText({ month: 'classic', week_parts: 'soft' })).toBe('Month classic, Day parts rows soft')
  })

  it('styleSummary says the display style, and which calendars differ', () => {
    const soft = { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' } as const

    expect(styleSummary('soft', soft)).toBe('Soft style')
    const classic = { month: 'classic', week: 'classic', week_parts: 'classic', agenda: 'classic', days: 'classic', today: 'classic', stars: 'classic' } as const
    expect(styleSummary('classic', classic)).toBe('Classic style')
    expect(styleSummary('classic', { ...classic, month: 'soft' })).toBe('Classic style, Soft month')
    expect(styleSummary('soft', { ...soft, week: 'classic', agenda: 'classic' })).toBe('Soft style, 2 calendars differ')
  })
})

describe('the sections of a display\'s preferences', () => {
  it('has every key in one section, and only one', () => {
    expect([...DISPLAY_PART_KEYS.look, ...DISPLAY_PART_KEYS.timing].sort()).toEqual([...DISPLAY_PREFERENCE_KEYS].sort())
  })

  it('says what is set', () => {
    expect(lookSummary(values)).toBe('Auto orientation · Week starts on Monday · 07:00 to 21:00')
    expect(timingSummary({ schedule: null, resume_after_minutes: 30, month_return_minutes: 1 })).toBe('No schedule · Month returns after 1 minute')
    expect(timingSummary({ schedule: 'holiday', resume_after_minutes: 1, month_return_minutes: 5 }, 'Holiday')).toBe('Holiday · Resumes after 1 minute · Month returns after 5 minutes')
    // The library couldn't be read, or the schedule has gone from it.
    expect(timingSummary({ schedule: 'holiday', resume_after_minutes: 30, month_return_minutes: 5 })).toContain('holiday · ')
  })
})
