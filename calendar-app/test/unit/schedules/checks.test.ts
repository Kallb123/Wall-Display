import { describe, expect, it } from 'vitest'
import type { Schedule, ScheduleInput } from '../../../shared/schedules'
import { checkScheduleSteps, overridesFollowingScene, overridesFollowingSpecialDay, schedulesShowingScene } from '../../../server/schedules/checks'

const context = { layoutIds: ['kitchen'], photosConfigured: true, feeds: ['local', 'mountains'], specialDayIds: ['christmas'], sceneIds: ['birthday'] }

function withSteps(...steps: Record<string, unknown>[]): ScheduleInput {
  return {
    name: 'Test',
    entries: [
      { days: ['mon'], from: '01:00', to: '02:00', action: { type: 'screen_off', wake_on_presence: false } },
      { days: ['tue'], from: '07:00', to: '09:00', action: { type: 'playlist', steps: steps.map(step => ({ seconds: 60, ...step })) } },
    ],
    overrides: [],
  } as ScheduleInput
}

describe('checkScheduleSteps', () => {
  it('is null when everything the steps name is there', () => {
    expect(checkScheduleSteps(withSteps({ view: 'custom', layout: 'kitchen' }, { view: 'photo', photo_feed: 'local' }, { view: 'week' }), context)).toBeNull()
    expect(checkScheduleSteps({ name: 'Empty', entries: [], overrides: [] }, context)).toBeNull()
  })

  it('refuses a layout that is not in the library', () => {
    expect(checkScheduleSteps(withSteps({ view: 'week' }, { view: 'custom', layout: 'hall' }), context)).toBe('entries.1.action.steps.1.layout "hall" is not a layout')
  })

  it('refuses a scene step whose scene does not exist, in the week and in an override', () => {
    expect(checkScheduleSteps(withSteps({ view: 'scene', scene: 'birthday' }), context)).toBeNull()
    expect(checkScheduleSteps(withSteps({ view: 'week' }, { view: 'scene', scene: 'gone' }), context)).toBe('entries.1.action.steps.1.scene "gone" is not a special day scene')
    const input = withSteps({ view: 'week' })
    input.overrides = [{ id: 'x', name: 'X', dates: { type: 'date', date: '2026-12-25' }, mode: 'replace_day', entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist', steps: [{ view: 'scene', scene: 'gone', seconds: 60 }] } }] }] as ScheduleInput['overrides']
    expect(checkScheduleSteps(input, context)).toBe('overrides.0.entries.0.action.steps.0.scene "gone" is not a special day scene')
  })

  it('needs no photo source for a scene step', () => {
    expect(checkScheduleSteps(withSteps({ view: 'scene', scene: 'birthday' }), { ...context, photosConfigured: false, feeds: [] })).toBeNull()
  })

  it('finds the schedules that show a scene', () => {
    const schedule = (name: string, input: ScheduleInput) => ({ id: name.toLowerCase(), ...input, name }) as unknown as Schedule
    const showing = schedule('Party', withSteps({ view: 'scene', scene: 'birthday' }))
    const other = schedule('Plain', withSteps({ view: 'week' }))
    expect(schedulesShowingScene([showing, other], 'birthday')).toEqual(['Party'])
    expect(schedulesShowingScene([showing, other], 'gone')).toEqual([])
  })

  it('refuses a photo view when no photos are set up', () => {
    const none = { ...context, photosConfigured: false, feeds: [] }
    expect(checkScheduleSteps(withSteps({ view: 'photo' }), none)).toBe('entries.1.action.steps.0.view photo needs a photo source, and none is set up')
    expect(checkScheduleSteps(withSteps({ view: 'week_photo' }), none)).toContain('week_photo needs a photo source')
    expect(checkScheduleSteps(withSteps({ view: 'week' }), none)).toBeNull()
  })

  it('refuses a photo feed that is not set up, listing the ones that are', () => {
    expect(checkScheduleSteps(withSteps({ view: 'photo', photo_feed: 'nope' }), context)).toBe('entries.1.action.steps.0.photo_feed "nope" is not a photo feed that is set up (use local, mountains), or leave it out for the layout\'s or the display\'s own choice')
    expect(checkScheduleSteps(withSteps({ view: 'month', photo_feed: 'nope' }), { ...context, feeds: [] })).toContain('there is no photos block in the config')
  })

  it('reports the first problem', () => {
    expect(checkScheduleSteps(withSteps({ view: 'custom', layout: 'hall' }, { view: 'photo', photo_feed: 'nope' }), context)).toContain('steps.0.layout')
  })

  describe('date overrides', () => {
    const playlist = (...steps: Record<string, unknown>[]) => ({ type: 'playlist', steps: steps.map(step => ({ seconds: 60, ...step })) })
    function withOverride(dates: Record<string, unknown>, ...steps: Record<string, unknown>[]): ScheduleInput {
      return {
        name: 'Test',
        entries: [],
        overrides: [
          { id: 'first', name: 'First', dates: { type: 'yearly', month: 12, day: 25 }, mode: 'replace_day', entries: [{ from: '00:00', to: '00:00', action: { type: 'screen_off', wake_on_presence: false } }] },
          { id: 'second', name: 'Second', dates, mode: 'on_top', entries: [{ from: '07:00', to: '09:00', action: { type: 'screen_off', wake_on_presence: false } }, { from: '10:00', to: '11:00', action: playlist(...steps) }] },
        ],
      } as ScheduleInput
    }

    it('is null when the special day, the scene and what the steps name are there', () => {
      expect(checkScheduleSteps(withOverride({ type: 'special_day', special_day: 'christmas' }, { view: 'custom', layout: 'kitchen' }, { view: 'photo', photo_feed: 'local' }), context)).toBeNull()
      expect(checkScheduleSteps(withOverride({ type: 'special_day', scene: 'birthday' }, { view: 'week' }), context)).toBeNull()
      expect(checkScheduleSteps(withOverride({ type: 'date', date: '2026-12-25' }, { view: 'week' }), context)).toBeNull()
    })

    it('refuses a special day that does not exist, naming the field', () => {
      expect(checkScheduleSteps(withOverride({ type: 'special_day', special_day: 'easter' }, { view: 'week' }), context)).toBe('overrides.1.dates.special_day "easter" is not a special day')
    })

    it('refuses a scene that does not exist, naming the field', () => {
      expect(checkScheduleSteps(withOverride({ type: 'special_day', scene: 'nope' }, { view: 'week' }), context)).toBe('overrides.1.dates.scene "nope" is not a special day scene')
    })

    it('checks the steps of an override\'s entries like the week\'s, with paths into the override', () => {
      expect(checkScheduleSteps(withOverride({ type: 'date', date: '2026-12-25' }, { view: 'week' }, { view: 'custom', layout: 'hall' }), context)).toBe('overrides.1.entries.1.action.steps.1.layout "hall" is not a layout')
      expect(checkScheduleSteps(withOverride({ type: 'date', date: '2026-12-25' }, { view: 'photo' }), { ...context, photosConfigured: false, feeds: [] })).toBe('overrides.1.entries.1.action.steps.0.view photo needs a photo source, and none is set up')
      expect(checkScheduleSteps(withOverride({ type: 'date', date: '2026-12-25' }, { view: 'photo', photo_feed: 'nope' }), context)).toContain('overrides.1.entries.1.action.steps.0.photo_feed "nope" is not a photo feed that is set up')
    })

    it('looks at the week before the overrides, and at an override\'s day before its steps', () => {
      const input = withOverride({ type: 'special_day', special_day: 'easter' }, { view: 'custom', layout: 'hall' })
      input.entries = [{ days: ['mon'], from: '07:00', to: '09:00', action: { type: 'playlist', steps: [{ view: 'custom', layout: 'attic', seconds: 60 }] } }]

      expect(checkScheduleSteps(input, context)).toBe('overrides.1.dates.special_day "easter" is not a special day')
      input.overrides[1]!.dates = { type: 'date', date: '2026-12-25' }
      expect(checkScheduleSteps(input, context)).toBe('entries.0.action.steps.0.layout "attic" is not a layout')
    })
  })

  describe('which overrides follow a special day or a scene', () => {
    const schedules = [
      { id: 'a', name: 'Holidays', entries: [], overrides: [
        { id: 'x', name: 'Christmas Day', dates: { type: 'special_day' as const, special_day: 'christmas' }, mode: 'replace_day' as const, entries: [] },
        { id: 'y', name: 'Birthdays', dates: { type: 'special_day' as const, scene: 'birthday' }, mode: 'on_top' as const, entries: [] },
        { id: 'z', name: 'New year', dates: { type: 'yearly' as const, month: 1, day: 1 }, mode: 'replace_day' as const, entries: [] },
      ] },
      { id: 'b', name: 'Other', entries: [], overrides: [{ id: 'w', name: 'Xmas too', dates: { type: 'special_day' as const, special_day: 'christmas' }, mode: 'on_top' as const, entries: [] }] },
    ]

    it('names the schedule and the override of each that follows the special day', () => {
      expect(overridesFollowingSpecialDay(schedules, 'christmas')).toEqual(['schedule "Holidays" override "Christmas Day"', 'schedule "Other" override "Xmas too"'])
      expect(overridesFollowingSpecialDay(schedules, 'easter')).toEqual([])
    })

    it('names the ones that follow the scene', () => {
      expect(overridesFollowingScene(schedules, 'birthday')).toEqual(['schedule "Holidays" override "Birthdays"'])
      expect(overridesFollowingScene(schedules, 'christmas')).toEqual([])
    })
  })
})
