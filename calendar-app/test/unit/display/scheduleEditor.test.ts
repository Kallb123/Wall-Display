import { describe, expect, it } from 'vitest'
import { MAX_ENTRIES, MAX_SCHEDULE_NAME, MAX_STEPS, scheduleInputSchema } from '../../../shared/schedules'
import type { Schedule, ScheduleEntry, ScheduleInput, ScheduleStep } from '../../../shared/schedules'
import { WEEKDAYS } from '../../../shared/schedule-windows'
import type { Weekday } from '../../../shared/schedule-windows'
import {
  SCHEDULE_DAY_LABELS,
  SCHEDULE_DAY_PRESETS,
  clashingEntries,
  durationParts,
  isDayPreset,
  moveScheduleItem,
  newScheduleEntry,
  newScheduleInput,
  newScheduleStep,
  runsPastMidnight,
  sameScheduleInput,
  scheduleActionLabel,
  scheduleBody,
  scheduleEditorErrors,
  scheduleStepErrors,
  scheduleEntryLabel,
  scheduleInputOf,
  scheduleNowLine,
  scheduleStepLabel,
  stepDurationLabel,
  stepTakesPhotoFeed,
  stepWithDuration,
  stepWithView,
  toggleScheduleDay,
  weekStripBars,
  weekStripNow,
  normaliseClockTime,
} from '../../../app/utils/scheduleEditor'

const WEEKDAYS_ONLY: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']

const playlist = (days: Weekday[], from: string, to: string, ...steps: ScheduleStep[]): ScheduleEntry => ({ days, from, to, action: { type: 'playlist', steps } })
const screenOff = (days: Weekday[], from: string, to: string, wake = false): ScheduleEntry => ({ days, from, to, action: { type: 'screen_off', wake_on_presence: wake } })
const step = (view: ScheduleStep['view'], seconds: number, extra: Partial<ScheduleStep> = {}): ScheduleStep => ({ view, seconds, ...extra })

const kitchen = (): ScheduleInput => ({
  name: 'Kitchen week',
  overrides: [],
  entries: [
    playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('agenda', 120), step('month', 180)),
    screenOff([...WEEKDAYS], '22:30', '06:30'),
  ],
})

const LAYOUTS = [{ id: 'kitchen', name: 'Kitchen wall' }, { id: 'planner', name: 'Planner' }]
const context = { layouts: LAYOUTS, photosConfigured: true }
const London = 'Europe/London'

describe('new schedules', () => {
  it('starts a step on the month for 5 minutes', () => {
    expect(newScheduleStep()).toEqual({ view: 'month', seconds: 300 })
  })

  it('starts an entry every day from 07:00 to 22:00 with one step, and a copy each time', () => {
    const entry = newScheduleEntry()

    expect(entry).toEqual({ days: [...WEEKDAYS], from: '07:00', to: '22:00', action: { type: 'playlist', steps: [{ view: 'month', seconds: 300 }] } })
    entry.days.pop()
    expect(newScheduleEntry().days).toEqual([...WEEKDAYS])
    expect(newScheduleEntry()).not.toBe(newScheduleEntry())
  })

  it('starts a form with no name and one entry, which the checks ask a name for', () => {
    const input = newScheduleInput()

    expect(input.name).toBe('')
    expect(input.entries).toHaveLength(1)
    expect(scheduleEditorErrors(input, context)).toEqual([{ path: 'name', message: 'is needed' }])
    expect(scheduleInputSchema.safeParse({ ...input, name: 'x' }).success).toBe(true)
  })
})

describe('scheduleInputOf and sameScheduleInput', () => {
  const saved = (): Schedule => ({ id: 'kitchen-week', ...kitchen() })

  it('copies a saved schedule without its id, deeply', () => {
    const schedule = saved()
    const input = scheduleInputOf(schedule)

    expect(input).toEqual(kitchen())
    expect('id' in input).toBe(false)
    input.entries[0]!.days.pop()
    ;(input.entries[0]!.action as { steps: ScheduleStep[] }).steps[0]!.seconds = 999
    expect(schedule).toEqual(saved())
  })

  it('compares the name trimmed, and everything else exactly', () => {
    expect(sameScheduleInput(kitchen(), { ...kitchen(), name: '  Kitchen week ' })).toBe(true)
    expect(sameScheduleInput(kitchen(), { ...kitchen(), name: 'Kitchen Week' })).toBe(false)

    const changed = kitchen()
    changed.entries[0]!.from = '06:45'
    expect(sameScheduleInput(kitchen(), changed)).toBe(false)

    const shorter = kitchen()
    shorter.entries.pop()
    expect(sameScheduleInput(kitchen(), shorter)).toBe(false)
  })

  it('finds nothing to save once a schedule has been saved, though the server sends its keys in another order and the days in week order', () => {
    const draft = kitchen()
    draft.entries[0]!.days = [...draft.entries[0]!.days].reverse()
    // Keys in another order than the form made them, as a server answering with its schema's order would.
    const stored = JSON.parse(JSON.stringify(scheduleBody(draft), (_key, value: unknown) =>
      value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value)) as ScheduleInput

    expect(JSON.stringify(stored)).not.toBe(JSON.stringify(draft))
    expect(sameScheduleInput(draft, stored)).toBe(true)
  })
})

describe('scheduleBody', () => {
  it('trims the name and puts every entry\'s days in week order', () => {
    const draft: ScheduleInput = { name: '  Kitchen  ', overrides: [], entries: [playlist(['fri', 'mon', 'wed'], '07:00', '09:00', step('month', 60))] }

    const body = scheduleBody(draft)

    expect(body.name).toBe('Kitchen')
    expect(body.entries[0]!.days).toEqual(['mon', 'wed', 'fri'])
    expect(scheduleInputSchema.safeParse(body).success).toBe(true)
  })

  it('trims the overrides\' names and keeps the rest of them as they are (PR P.9)', () => {
    const override = { id: 'christmas', name: ' Christmas Day ', dates: { type: 'yearly' as const, month: 12, day: 25 }, mode: 'replace_day' as const, entries: [{ from: '00:00', to: '00:00', action: { type: 'screen_off' as const, wake_on_presence: false } }] }

    const body = scheduleBody({ ...kitchen(), overrides: [override] })

    expect(body.overrides).toEqual([{ ...override, name: 'Christmas Day' }])
    expect(scheduleInputSchema.safeParse(body).success).toBe(true)
  })

  it('leaves the draft as it was', () => {
    const draft: ScheduleInput = { name: ' x ', overrides: [], entries: [playlist(['sun', 'mon'], '07:00', '09:00', step('month', 60))] }

    scheduleBody(draft)

    expect(draft.name).toBe(' x ')
    expect(draft.entries[0]!.days).toEqual(['sun', 'mon'])
  })
})

describe('days', () => {
  it('has labels for every day, Monday first', () => {
    expect(WEEKDAYS.map(day => SCHEDULE_DAY_LABELS[day])).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
  })

  it('offers every day, weekdays and weekends', () => {
    expect(SCHEDULE_DAY_PRESETS.map(preset => [preset.label, [...preset.days]])).toEqual([
      ['Every day', [...WEEKDAYS]],
      ['Weekdays', WEEKDAYS_ONLY],
      ['Weekends', ['sat', 'sun']],
    ])
  })

  it('knows a preset by its days in any order, and not by a near miss', () => {
    const weekdays = SCHEDULE_DAY_PRESETS[1]!.days
    expect(isDayPreset(['fri', 'thu', 'wed', 'tue', 'mon'], weekdays)).toBe(true)
    expect(isDayPreset(WEEKDAYS_ONLY, weekdays)).toBe(true)
    expect(isDayPreset(['mon', 'tue', 'wed', 'thu'], weekdays)).toBe(false)
    expect(isDayPreset([...WEEKDAYS], weekdays)).toBe(false)
    expect(isDayPreset(['mon', 'tue', 'wed', 'thu', 'sat'], weekdays)).toBe(false)
    expect(isDayPreset([], [])).toBe(true)
  })

  it('adds a day in week order and takes one away', () => {
    expect(toggleScheduleDay(['mon', 'fri'], 'wed')).toEqual(['mon', 'wed', 'fri'])
    expect(toggleScheduleDay(['mon', 'wed', 'fri'], 'wed')).toEqual(['mon', 'fri'])
    expect(toggleScheduleDay(['sun'], 'mon')).toEqual(['mon', 'sun'])
    expect(toggleScheduleDay([], 'sat')).toEqual(['sat'])
    expect(toggleScheduleDay(['sat'], 'sat')).toEqual([])
  })

  it('does not change the list it is given', () => {
    const days: Weekday[] = ['fri', 'mon']
    toggleScheduleDay(days, 'wed')
    expect(days).toEqual(['fri', 'mon'])
  })
})

describe('scheduleEntryLabel', () => {
  it('names the days and the window with an en dash', () => {
    expect(scheduleEntryLabel({ days: WEEKDAYS_ONLY, from: '06:30', to: '08:30' })).toBe('Weekdays 06:30–08:30')
    expect(scheduleEntryLabel({ days: [...WEEKDAYS], from: '22:30', to: '06:30' })).toBe('Every day 22:30–06:30')
    expect(scheduleEntryLabel({ days: ['sat', 'sun'], from: '07:30', to: '16:00' })).toBe('Weekends 07:30–16:00')
    expect(scheduleEntryLabel({ days: ['mon', 'wed'], from: '07:00', to: '08:00' })).toBe('Mon and Wed 07:00–08:00')
  })

  it('says No days before one is picked', () => {
    expect(scheduleEntryLabel({ days: [], from: '07:00', to: '08:00' })).toBe('No days 07:00–08:00')
  })
})

describe('runsPastMidnight', () => {
  it('is true when the window ends before it starts, and not at the same time or later', () => {
    expect(runsPastMidnight({ from: '22:30', to: '06:30' })).toBe(true)
    expect(runsPastMidnight({ from: '06:30', to: '22:30' })).toBe(false)
    expect(runsPastMidnight({ from: '06:30', to: '06:30' })).toBe(false)
    expect(runsPastMidnight({ from: '23:59', to: '00:00' })).toBe(true)
  })
})

describe('durations', () => {
  it('splits seconds into the form\'s boxes', () => {
    expect(durationParts(300)).toEqual({ minutes: 5, seconds: 0 })
    expect(durationParts(150)).toEqual({ minutes: 2, seconds: 30 })
    expect(durationParts(45)).toEqual({ minutes: 0, seconds: 45 })
    expect(durationParts(86_400)).toEqual({ minutes: 1440, seconds: 0 })
  })

  it('words a length', () => {
    expect(stepDurationLabel(300)).toBe('5 min')
    expect(stepDurationLabel(5400)).toBe('1 h 30 min')
    expect(stepDurationLabel(3600)).toBe('1 h')
    expect(stepDurationLabel(45)).toBe('45 s')
    expect(stepDurationLabel(150)).toBe('2 min 30 s')
    expect(stepDurationLabel(86_400)).toBe('24 h')
    expect(stepDurationLabel(3601)).toBe('1 h 1 s')
    expect(stepDurationLabel(0)).toBe('0 s')
  })
})

describe('labels for steps and actions', () => {
  it('names a view, or a custom layout by its name', () => {
    expect(scheduleStepLabel({ view: 'month' }, LAYOUTS)).toBe('Month')
    expect(scheduleStepLabel({ view: 'agenda' }, LAYOUTS)).toBe('Agenda')
    expect(scheduleStepLabel({ view: 'custom', layout: 'planner' }, LAYOUTS)).toBe('Planner')
  })

  it('falls back to Custom layout for a layout that is gone or not chosen', () => {
    expect(scheduleStepLabel({ view: 'custom', layout: 'deleted' }, LAYOUTS)).toBe('Custom layout')
    expect(scheduleStepLabel({ view: 'custom' }, LAYOUTS)).toBe('Custom layout')
    expect(scheduleStepLabel({ view: 'custom', layout: 'planner' }, [])).toBe('Custom layout')
  })

  it('words a playlist as its steps and lengths in order, and screen off with or without presence', () => {
    expect(scheduleActionLabel({ type: 'playlist', steps: [step('agenda', 120), step('month', 180)] }, LAYOUTS)).toBe('Agenda 2 min → Month 3 min')
    expect(scheduleActionLabel({ type: 'playlist', steps: [step('custom', 90, { layout: 'kitchen' })] }, LAYOUTS)).toBe('Kitchen wall 1 min 30 s')
    expect(scheduleActionLabel({ type: 'screen_off', wake_on_presence: false }, LAYOUTS)).toBe('Screen off')
    expect(scheduleActionLabel({ type: 'screen_off', wake_on_presence: true }, LAYOUTS)).toBe('Screen off (wakes for someone there)')
  })
})

describe('stepTakesPhotoFeed', () => {
  it('is true for the views that show photos and for a custom layout, and false for the rest', () => {
    expect(stepTakesPhotoFeed('photo')).toBe(true)
    expect(stepTakesPhotoFeed('week_photo')).toBe(true)
    expect(stepTakesPhotoFeed('custom')).toBe(true)
    expect(stepTakesPhotoFeed('month')).toBe(false)
    expect(stepTakesPhotoFeed('agenda')).toBe(false)
    expect(stepTakesPhotoFeed('night')).toBe(false)
  })
})

describe('moveScheduleItem', () => {
  it('moves an item up or down one place', () => {
    expect(moveScheduleItem(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c'])
    expect(moveScheduleItem(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b'])
  })

  it('gives the same list, as a copy, when the item cannot go', () => {
    const list = ['a', 'b', 'c']

    for (const moved of [moveScheduleItem(list, 0, -1), moveScheduleItem(list, 2, 1), moveScheduleItem(list, 5, 1), moveScheduleItem(list, -1, 1)]) {
      expect(moved).toEqual(list)
      expect(moved).not.toBe(list)
    }
  })

  it('does not change the list it is given', () => {
    const list = ['a', 'b']
    moveScheduleItem(list, 0, 1)
    expect(list).toEqual(['a', 'b'])
  })
})

describe('stepWithView', () => {
  it('gives a custom step the first layout, or keeps the one it has', () => {
    expect(stepWithView(step('month', 300), 'custom', LAYOUTS)).toEqual({ view: 'custom', seconds: 300, layout: 'kitchen' })
    expect(stepWithView(step('custom', 300, { layout: 'planner' }), 'custom', LAYOUTS)).toEqual({ view: 'custom', seconds: 300, layout: 'planner' })
  })

  it('leaves a custom step with no layout when there are none, for the checks to name', () => {
    const next = stepWithView(step('month', 300), 'custom', [])

    expect(next).toEqual({ view: 'custom', seconds: 300 })
    expect('layout' in next).toBe(false)
    expect(scheduleEditorErrors({ name: 'x', entries: [playlist(['mon'], '07:00', '08:00', next)] }, { layouts: [], photosConfigured: true }))
      .toEqual([{ path: 'entries.0.steps.0', message: 'Pick a layout. There are none yet: add one on the Layouts tab.' }])
  })

  it('drops the layout when the view is not custom', () => {
    expect(stepWithView(step('custom', 300, { layout: 'planner' }), 'agenda', LAYOUTS)).toEqual({ view: 'agenda', seconds: 300 })
  })

  it('keeps a photo feed for a view that shows photos and drops it for one that does not', () => {
    const feeding = step('photo', 300, { photo_feed: 'immich' })

    expect(stepWithView(feeding, 'week_photo', LAYOUTS)).toEqual({ view: 'week_photo', seconds: 300, photo_feed: 'immich' })
    expect(stepWithView(feeding, 'custom', LAYOUTS)).toEqual({ view: 'custom', seconds: 300, layout: 'kitchen', photo_feed: 'immich' })
    expect(stepWithView(feeding, 'month', LAYOUTS)).toEqual({ view: 'month', seconds: 300 })
  })

  it('does not change the step it is given', () => {
    const original = step('custom', 300, { layout: 'planner', photo_feed: 'immich' })
    stepWithView(original, 'month', LAYOUTS)
    expect(original).toEqual({ view: 'custom', seconds: 300, layout: 'planner', photo_feed: 'immich' })
  })
})

describe('stepWithDuration', () => {
  it('sets seconds from minutes and seconds', () => {
    expect(stepWithDuration(step('month', 300), 2, 30).seconds).toBe(150)
    expect(stepWithDuration(step('month', 300), 0, 45).seconds).toBe(45)
    expect(stepWithDuration(step('month', 300), 1440, 0).seconds).toBe(86_400)
  })

  it('counts blank or invalid boxes as 0 and rounds fractions', () => {
    expect(stepWithDuration(step('month', 300), Number.NaN, 45).seconds).toBe(45)
    expect(stepWithDuration(step('month', 300), 3, Number.NaN).seconds).toBe(180)
    expect(stepWithDuration(step('month', 300), Number.POSITIVE_INFINITY, 10).seconds).toBe(10)
    expect(stepWithDuration(step('month', 300), 1.5, 0.4).seconds).toBe(90)
  })

  it('does not clamp, so the checks can say a length is out of range', () => {
    expect(stepWithDuration(step('month', 300), 0, 10).seconds).toBe(10)
    expect(stepWithDuration(step('month', 300), 1441, 0).seconds).toBe(86_460)
  })

  it('keeps the rest of the step', () => {
    expect(stepWithDuration(step('custom', 300, { layout: 'kitchen', photo_feed: 'local' }), 1, 0)).toEqual({ view: 'custom', layout: 'kitchen', photo_feed: 'local', seconds: 60 })
  })
})

describe('scheduleEditorErrors', () => {
  const one = (...entries: ScheduleEntry[]): ScheduleInput => ({ name: 'Kitchen', entries })
  const errorsOf = (draft: ScheduleInput, extra: Partial<typeof context & { otherNames: string[] }> = {}) => scheduleEditorErrors(draft, { ...context, ...extra })

  it('finds nothing wrong with a good schedule', () => {
    expect(errorsOf(kitchen())).toEqual([])
    expect(scheduleInputSchema.safeParse(kitchen()).success).toBe(true)
  })

  it('has nothing to say about a schedule with no entries', () => {
    expect(errorsOf(one())).toEqual([])
  })

  describe('the name', () => {
    it('is needed, and spaces do not count', () => {
      expect(errorsOf({ name: '', entries: [] })).toEqual([{ path: 'name', message: 'is needed' }])
      expect(errorsOf({ name: '   ', entries: [] })).toEqual([{ path: 'name', message: 'is needed' }])
    })

    it('may be at most 60 characters after trimming', () => {
      expect(errorsOf({ name: 'x'.repeat(MAX_SCHEDULE_NAME), entries: [] })).toEqual([])
      expect(errorsOf({ name: ` ${'x'.repeat(MAX_SCHEDULE_NAME)} `, entries: [] })).toEqual([])
      expect(errorsOf({ name: 'x'.repeat(MAX_SCHEDULE_NAME + 1), entries: [] })).toEqual([{ path: 'name', message: 'must be at most 60 characters' }])
    })

    it.each(['Evenings', 'evenings', 'EVENINGS', '  eVeNiNgS '])('is taken when another schedule is called Evenings and this one is %j', (name) => {
      expect(errorsOf({ name, entries: [] }, { otherNames: ['Mornings', 'Evenings'] })).toEqual([{ path: 'name', message: 'is taken by another schedule' }])
    })

    it('is not taken by a different name or an empty list of others', () => {
      expect(errorsOf({ name: 'Evenings 2', entries: [] }, { otherNames: ['Evenings'] })).toEqual([])
      expect(errorsOf({ name: 'Evenings', entries: [] }, { otherNames: [] })).toEqual([])
    })
  })

  describe('entries', () => {
    it('asks for a day', () => {
      expect(errorsOf(one(playlist([], '07:00', '08:00', step('month', 60))))).toEqual([{ path: 'entries.0.days', message: 'Pick at least one day.' }])
    })

    it('refuses a window that ends when it starts', () => {
      expect(errorsOf(one(playlist(['mon'], '07:00', '07:00', step('month', 60))))).toEqual([{ path: 'entries.0.to', message: 'The window must end at another time than it starts.' }])
    })

    it('asks for a start and an end time when one is blank or not a time', () => {
      expect(errorsOf(one(playlist(['mon'], '', '08:00', step('month', 60))))).toEqual([{ path: 'entries.0.to', message: 'Give the start and end as 24-hour times, like 06:30 and 22:00.' }])
      expect(errorsOf(one(playlist(['mon'], '07:00', '25:00', step('month', 60))))).toEqual([{ path: 'entries.0.to', message: 'Give the start and end as 24-hour times, like 06:30 and 22:00.' }])
      expect(errorsOf(one(playlist(['mon'], '7:00', '08:00', step('month', 60))))).toEqual([{ path: 'entries.0.to', message: 'Give the start and end as 24-hour times, like 06:30 and 22:00.' }])
    })

    it('allows a window past midnight', () => {
      expect(errorsOf(one(screenOff([...WEEKDAYS], '22:30', '06:30')))).toEqual([])
    })

    it('allows at most 50 entries', () => {
      const many = (count: number) => one(...Array.from({ length: count }, (_, index) => playlist([WEEKDAYS[index % 7]!], `${String(Math.floor(index / 7)).padStart(2, '0')}:00`, `${String(Math.floor(index / 7)).padStart(2, '0')}:30`, step('month', 60))))

      expect(errorsOf(many(MAX_ENTRIES))).toEqual([])
      expect(errorsOf(many(MAX_ENTRIES + 1))).toEqual([{ path: 'entries', message: 'There can be at most 50 entries.' }])
    })

    it('numbers the entries from 0 in the path', () => {
      const errors = errorsOf(one(playlist(['mon'], '07:00', '08:00', step('month', 60)), playlist([], '09:00', '10:00', step('month', 60)), screenOff(['tue'], '09:00', '09:00')))

      expect(errors.map(error => error.path)).toEqual(['entries.1.days', 'entries.2.to'])
    })

    it('has no steps to check in a screen-off entry', () => {
      expect(errorsOf(one(screenOff(['mon'], '07:00', '08:00', true)))).toEqual([])
    })
  })

  describe('steps', () => {
    it('asks for a step in an empty playlist', () => {
      expect(errorsOf(one(playlist(['mon'], '07:00', '08:00')))).toEqual([{ path: 'entries.0.steps', message: 'Add at least one step.' }])
    })

    it('allows at most 20 steps', () => {
      const steps = (count: number) => Array.from({ length: count }, () => step('month', 60))

      expect(errorsOf(one(playlist(['mon'], '07:00', '08:00', ...steps(MAX_STEPS))))).toEqual([])
      expect(errorsOf(one(playlist(['mon'], '07:00', '08:00', ...steps(MAX_STEPS + 1))))).toEqual([{ path: 'entries.0.steps', message: 'A playlist can have at most 20 steps.' }])
    })

    it('refuses a step under 30 seconds, and a step of 30 is fine', () => {
      expect(errorsOf(one(playlist(['mon'], '07:00', '08:00', step('month', 30))))).toEqual([])
      expect(errorsOf(one(playlist(['mon'], '07:00', '08:00', step('month', 29))))).toEqual([{ path: 'entries.0.steps.0', message: 'A step lasts at least 30 seconds.' }])
      expect(errorsOf(one(playlist(['mon'], '07:00', '08:00', step('month', 0))))).toEqual([{ path: 'entries.0.steps.0', message: 'A step lasts at least 30 seconds.' }])
    })

    it('refuses a step over a day, and a step of exactly a day is fine', () => {
      expect(errorsOf(one(playlist(['mon'], '07:00', '08:00', step('month', 86_400))))).toEqual([])
      expect(errorsOf(one(playlist(['mon'], '07:00', '08:00', step('month', 86_401))))).toEqual([{ path: 'entries.0.steps.0', message: 'A step lasts at most a day (1440 minutes).' }])
    })

    it('refuses a length that is not a whole number of seconds', () => {
      expect(errorsOf(one(playlist(['mon'], '07:00', '08:00', step('month', 60.5))))).toEqual([{ path: 'entries.0.steps.0', message: 'A step lasts at least 30 seconds.' }])
    })

    it('numbers the steps from 0 in the path', () => {
      const errors = errorsOf(one(playlist(['mon'], '07:00', '08:00', step('month', 60), step('agenda', 5), step('week', 60), step('month', 99_999))))

      expect(errors.map(error => error.path)).toEqual(['entries.0.steps.1', 'entries.0.steps.3'])
    })

    describe('a custom step', () => {
      const custom = (layout?: string) => one(playlist(['mon'], '07:00', '08:00', step('custom', 60, layout === undefined ? {} : { layout })))

      it('is fine with a layout that exists', () => {
        expect(errorsOf(custom('planner'))).toEqual([])
      })

      it('asks for a layout when it has none, and points to the Layouts tab', () => {
        expect(errorsOf(custom())).toEqual([{ path: 'entries.0.steps.0', message: 'Pick a layout. There are none yet: add one on the Layouts tab.' }])
      })

      it('says a layout that was deleted is gone', () => {
        expect(errorsOf(custom('deleted'))).toEqual([{ path: 'entries.0.steps.0', message: 'That layout no longer exists. Pick another.' }])
      })

      it('says the same when there are no layouts at all', () => {
        expect(errorsOf(custom('planner'), { layouts: [] })).toEqual([{ path: 'entries.0.steps.0', message: 'That layout no longer exists. Pick another.' }])
      })
    })

    describe('a photo view', () => {
      it.each(['photo', 'week_photo'] as const)('needs a photo source for %s', (view) => {
        const draft = one(playlist(['mon'], '07:00', '08:00', step(view, 60)))

        expect(errorsOf(draft, { photosConfigured: false })).toEqual([{ path: 'entries.0.steps.0', message: 'No photo source is set up, so this view would have nothing to show.' }])
        expect(errorsOf(draft)).toEqual([])
      })

      it('does not matter for the other views', () => {
        expect(errorsOf(one(playlist(['mon'], '07:00', '08:00', step('month', 60), step('agenda', 60), step('night', 60))), { photosConfigured: false })).toEqual([])
      })
    })

    it('gives one step more than one message when it has more than one thing wrong', () => {
      const errors = errorsOf(one(playlist(['mon'], '07:00', '08:00', step('photo', 5))), { photosConfigured: false })

      expect(errors.map(error => error.message)).toEqual(['A step lasts at least 30 seconds.', 'No photo source is set up, so this view would have nothing to show.'])
    })
  })

  describe('overlaps', () => {
    it('names the clash on the later entry, in the words the plan gives', () => {
      const errors = errorsOf(one(
        playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('agenda', 120)),
        playlist(WEEKDAYS_ONLY, '08:00', '09:00', step('month', 180)),
      ))

      expect(errors).toEqual([{ path: 'entries.1', message: 'Weekdays 08:00–09:00 overlaps Weekdays 06:30–08:30.' }])
    })

    it('does not count windows that only touch', () => {
      expect(errorsOf(one(
        playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('agenda', 120)),
        playlist(WEEKDAYS_ONLY, '08:30', '09:00', step('month', 180)),
      ))).toEqual([])
    })

    it('does not count the same hours on different days', () => {
      expect(errorsOf(one(
        playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('agenda', 120)),
        playlist(['sat', 'sun'], '06:30', '08:30', step('month', 180)),
      ))).toEqual([])
    })

    it('finds a window past midnight that runs into the next morning\'s entry', () => {
      const errors = errorsOf(one(
        screenOff([...WEEKDAYS], '22:30', '06:30'),
        playlist(['tue'], '06:00', '07:00', step('month', 60)),
      ))

      expect(errors).toEqual([{ path: 'entries.1', message: 'Tue 06:00–07:00 overlaps Every day 22:30–06:30.' }])
    })

    it('leaves out an entry with no days or no length, which has its own message, and numbers the rest by the form', () => {
      const errors = errorsOf(one(
        playlist([], '06:00', '09:00', step('month', 60)),
        playlist(['mon'], '07:00', '07:00', step('month', 60)),
        playlist(['mon'], '06:00', '08:00', step('month', 60)),
        playlist(['mon'], '07:00', '09:00', step('month', 60)),
      ))

      expect(errors.filter(error => error.path === 'entries.3')).toEqual([{ path: 'entries.3', message: 'Mon 07:00–09:00 overlaps Mon 06:00–08:00.' }])
      expect(errors.map(error => error.path)).toEqual(['entries.0.days', 'entries.1.to', 'entries.3'])
    })
  })
})

describe('clashingEntries', () => {
  it('is empty when nothing overlaps', () => {
    expect(clashingEntries(kitchen().entries).size).toBe(0)
    expect(clashingEntries([]).size).toBe(0)
  })

  it('has both entries of each clash, by index in the form', () => {
    const entries = [
      playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('agenda', 120)),
      playlist(['sat'], '06:30', '08:30', step('agenda', 120)),
      playlist(WEEKDAYS_ONLY, '08:00', '09:00', step('month', 180)),
    ]

    expect([...clashingEntries(entries)].sort()).toEqual([0, 2])
  })

  it('skips an entry with no days or no length, keeping the others\' numbers', () => {
    const entries = [
      playlist([], '06:30', '08:30', step('agenda', 120)),
      playlist(['mon'], '07:00', '07:00', step('agenda', 120)),
      playlist(['mon'], '06:00', '08:00', step('month', 60)),
      screenOff(['mon'], '07:00', '09:00'),
    ]

    expect([...clashingEntries(entries)].sort()).toEqual([2, 3])
  })
})

describe('weekStripBars', () => {
  it('draws one bar for each day of an entry, Monday as row 0', () => {
    const bars = weekStripBars([playlist(['mon', 'wed'], '07:00', '09:30', step('month', 60))])

    expect(bars).toEqual([
      { day: 0, start: 420, end: 570, entry: 0, kind: 'playlist', clash: false, continued: false },
      { day: 2, start: 420, end: 570, entry: 0, kind: 'playlist', clash: false, continued: false },
    ])
  })

  it('splits a window past midnight onto the next row', () => {
    const bars = weekStripBars([screenOff(['tue'], '22:30', '06:30')])

    expect(bars).toEqual([
      { day: 1, start: 1350, end: 1440, entry: 0, kind: 'screen_off', clash: false, continued: false },
      { day: 2, start: 0, end: 390, entry: 0, kind: 'screen_off', clash: false, continued: true },
    ])
  })

  it('carries Sunday\'s past-midnight window onto Monday', () => {
    const bars = weekStripBars([screenOff(['sun'], '22:30', '06:30')])

    expect(bars).toEqual([
      { day: 6, start: 1350, end: 1440, entry: 0, kind: 'screen_off', clash: false, continued: false },
      { day: 0, start: 0, end: 390, entry: 0, kind: 'screen_off', clash: false, continued: true },
    ])
  })

  it('draws no second bar for a window that ends at midnight', () => {
    expect(weekStripBars([playlist(['fri'], '20:00', '00:00', step('month', 60))])).toEqual([
      { day: 4, start: 1200, end: 1440, entry: 0, kind: 'playlist', clash: false, continued: false },
    ])
  })

  it('draws every day for a window past midnight on every day, and numbers entries by their place', () => {
    const bars = weekStripBars(kitchen().entries)

    expect(bars.filter(bar => bar.entry === 0).map(bar => bar.day)).toEqual([0, 1, 2, 3, 4])
    expect(bars.filter(bar => bar.entry === 1)).toHaveLength(14)
    expect(bars.filter(bar => bar.entry === 1 && bar.continued).map(bar => bar.day)).toEqual([1, 2, 3, 4, 5, 6, 0])
  })

  it('draws nothing for a window with no length, and nothing for no days', () => {
    expect(weekStripBars([playlist(['mon'], '07:00', '07:00', step('month', 60)), playlist([], '07:00', '08:00', step('month', 60))])).toEqual([])
  })

  it('marks the bars of entries that clash', () => {
    const bars = weekStripBars([
      playlist(['mon'], '06:30', '08:30', step('agenda', 120)),
      playlist(['mon'], '08:00', '09:00', step('month', 180)),
      playlist(['tue'], '08:00', '09:00', step('month', 180)),
    ])

    expect(bars.map(bar => [bar.entry, bar.clash])).toEqual([[0, true], [1, true], [2, false]])
  })
})

describe('weekStripNow', () => {
  it('gives the row and the minutes in the schedule\'s own zone', () => {
    // Mon 14 Dec 2026, 09:41 GMT.
    expect(weekStripNow(new Date('2026-12-14T09:41:00Z'), London)).toEqual({ day: 0, minutes: 581 })
  })

  it('uses the zone, not the process\'s: late Monday in London is already Tuesday in Auckland', () => {
    const instant = new Date('2026-12-14T23:30:00Z')

    expect(weekStripNow(instant, London)).toEqual({ day: 0, minutes: 23 * 60 + 30 })
    expect(weekStripNow(instant, 'Pacific/Auckland')).toEqual({ day: 1, minutes: 12 * 60 + 30 })
    expect(weekStripNow(instant, 'America/New_York')).toEqual({ day: 0, minutes: 18 * 60 + 30 })
  })

  it('follows summer time: 23:30 UTC on a BST Wednesday is half past midnight on Thursday', () => {
    expect(weekStripNow(new Date('2026-07-15T23:30:00Z'), London)).toEqual({ day: 3, minutes: 30 })
    expect(weekStripNow(new Date('2026-07-15T12:00:00Z'), London)).toEqual({ day: 2, minutes: 13 * 60 })
  })

  it('has Sunday as row 6', () => {
    expect(weekStripNow(new Date('2026-12-20T12:00:00Z'), London)).toEqual({ day: 6, minutes: 720 })
  })
})

describe('scheduleNowLine', () => {
  const week = (): ScheduleInput => ({
    name: 'Kitchen',
    entries: [
      playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('agenda', 120), step('month', 180)),
      screenOff([...WEEKDAYS], '22:30', '06:30'),
    ],
  })
  const line = (draft: ScheduleInput, at: string, zone = London) => scheduleNowLine(draft, zone, new Date(at), LAYOUTS)

  it('says what a playlist shows and the next step with its time', () => {
    // Mon 06:31 GMT: 1 minute into the 2-minute agenda step, so the month comes at 06:32.
    expect(line(week(), '2026-12-14T06:31:00Z')).toBe('Right now this shows Agenda, then Month at 06:32.')
    // 06:33: the month step, until 06:35, then round to the agenda.
    expect(line(week(), '2026-12-14T06:33:00Z')).toBe('Right now this shows Month, then Agenda at 06:35.')
  })

  it('names the override in charge, and reads it with the override days it is given', () => {
    const draft: ScheduleInput = {
      ...week(),
      overrides: [{
        id: 'christmas',
        name: 'Christmas Day',
        dates: { type: 'yearly', month: 12, day: 25 },
        mode: 'replace_day',
        entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist', steps: [step('photo', 600), step('month', 300)] } }],
      }, {
        id: 'birthdays',
        name: 'Birthdays',
        dates: { type: 'special_day', scene: 'birthday' },
        mode: 'on_top',
        entries: [{ from: '10:00', to: '11:00', action: { type: 'screen_off', wake_on_presence: false } }],
      }],
    }
    expect(scheduleNowLine(draft, London, new Date('2026-12-25T10:02:00Z'), LAYOUTS)).toBe('Right now Christmas Day: this shows Photo frame, then Month at 10:10.')
    expect(scheduleNowLine(draft, London, new Date('2026-12-25T23:00:00Z'), LAYOUTS)).toBe('Right now Christmas Day: this shows Photo frame, then Month at 23:10.')
    // A special-day override follows the days the server resolved, and a screen-off override says so.
    expect(scheduleNowLine(draft, London, new Date('2026-12-14T10:30:00Z'), LAYOUTS, { birthdays: ['2026-12-14'] })).toBe('Right now Birthdays: the screen is off, until 11:00.')
  })

  it('names a custom step by its layout', () => {
    const draft: ScheduleInput = { name: 'x', entries: [playlist(['mon'], '06:00', '09:00', step('custom', 60, { layout: 'planner' }), step('month', 60))] }

    expect(line(draft, '2026-12-14T06:10:00Z')).toBe('Right now this shows Planner, then Month at 06:11.')
  })

  it('says when the next change is the end of the window into screen off or nothing', () => {
    const draft: ScheduleInput = { name: 'x', entries: [
      playlist(['mon'], '06:00', '07:00', step('month', 3600)),
      screenOff(['mon'], '07:00', '09:00'),
    ] }

    expect(line(draft, '2026-12-14T06:10:00Z')).toBe('Right now this shows Month, then the screen goes off at 07:00.')

    const alone: ScheduleInput = { name: 'x', entries: [playlist(['mon'], '06:00', '07:00', step('month', 3600))] }
    expect(line(alone, '2026-12-14T06:10:00Z')).toBe('Right now this shows Month, then the wall stays as it is at 07:00.')
  })

  it('says the screen is off until the window ends, past midnight', () => {
    expect(line(week(), '2026-12-14T23:15:00Z')).toBe('Right now the screen is off, until Tue 06:30.')
    expect(line(week(), '2026-12-15T05:00:00Z')).toBe('Right now the screen is off, until 06:30.')
  })

  it('says the screen is off until a time today', () => {
    expect(line({ name: 'x', entries: [screenOff([...WEEKDAYS], '00:00', '06:30')] }, '2026-12-14T03:00:00Z')).toBe('Right now the screen is off, until 06:30.')
  })

  it('says no entry is in force in a gap, with when the next starts', () => {
    // Mon 12:00 is between the morning playlist and the night's screen off.
    expect(line(week(), '2026-12-14T12:00:00Z')).toBe('Right now no entry is in force, so the wall stays as it is. The next starts 22:30.')
  })

  it('names the day when the next entry starts on another day', () => {
    // Sat 10:00: nothing until Monday's 06:30... except Friday night's screen off has ended.
    const draft: ScheduleInput = { name: 'x', entries: [playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('month', 60))] }

    expect(line(draft, '2026-12-19T10:00:00Z')).toBe('Right now no entry is in force, so the wall stays as it is. The next starts Mon 06:30.')
  })

  it('has no next time for an entry that never changes', () => {
    const draft: ScheduleInput = { name: 'x', entries: [playlist([...WEEKDAYS], '00:00', '23:59', step('month', 3600))] }

    expect(line(draft, '2026-12-14T06:10:00Z')).toMatch(/^Right now this shows Month/)
  })

  it('is null for a clash, for no entries and for a form the schema refuses', () => {
    const clash: ScheduleInput = { name: 'x', entries: [
      playlist(WEEKDAYS_ONLY, '06:30', '08:30', step('agenda', 120)),
      playlist(WEEKDAYS_ONLY, '08:00', '09:00', step('month', 180)),
    ] }

    expect(line(clash, '2026-12-14T07:00:00Z')).toBeNull()
    expect(line({ name: 'x', entries: [] }, '2026-12-14T07:00:00Z')).toBeNull()
    expect(line({ name: '', entries: week().entries }, '2026-12-14T07:00:00Z')).toBeNull()
    expect(line({ name: 'x', entries: [playlist(['mon'], '06:00', '09:00', step('month', 5))] }, '2026-12-14T07:00:00Z')).toBeNull()
  })

  describe('in a time zone', () => {
    it('reads the windows on the zone\'s clock: 06:31 in London is 07:31 in Berlin, outside the morning window', () => {
      expect(line(week(), '2026-12-14T06:31:00Z', 'Europe/Berlin')).toBe('Right now this shows Agenda, then Month at 07:32.')
      // 06:31 UTC is 19:31 in Auckland (NZDT), a gap there.
      expect(line(week(), '2026-12-14T06:31:00Z', 'Pacific/Auckland')).toBe('Right now no entry is in force, so the wall stays as it is. The next starts 22:30.')
    })

    it('shows the times on the zone\'s clock in summer: 05:31 UTC in July is 06:31 BST', () => {
      expect(line(week(), '2026-07-15T05:31:00Z')).toBe('Right now this shows Agenda, then Month at 06:32.')
    })

    it('does not start the morning an hour early or late across the clock change', () => {
      // Sun 25 Oct 2026 ends BST at 02:00; Mon 26 Oct 06:31 is GMT = 06:31Z.
      expect(line(week(), '2026-10-26T06:31:00Z')).toBe('Right now this shows Agenda, then Month at 06:32.')
      // The same wall time the Friday before was BST (05:31Z).
      expect(line(week(), '2026-10-23T05:31:00Z')).toBe('Right now this shows Agenda, then Month at 06:32.')
    })
  })
})

describe('normaliseClockTime', () => {
  it('makes HH:MM of the ways a time is typed', () => {
    expect(normaliseClockTime('6:30')).toBe('06:30')
    expect(normaliseClockTime('0630')).toBe('06:30')
    expect(normaliseClockTime('6.30')).toBe('06:30')
    expect(normaliseClockTime(' 22:00 ')).toBe('22:00')
  })

  it('keeps anything else as typed, for the checks to name', () => {
    expect(normaliseClockTime('25:00')).toBe('25:00')
    expect(normaliseClockTime('6pm')).toBe('6pm')
    expect(normaliseClockTime('')).toBe('')
  })
})

describe('scene steps (PR P.10)', () => {
  const SCENES = [{ id: 'christmas', name: 'Christmas' }, { id: 'birthday', name: 'Birthday' }]
  const sceneStep: ScheduleStep = { view: 'scene', scene: 'christmas', seconds: 600 }

  it('names a scene step by its scene, or just Scene', () => {
    expect(scheduleStepLabel(sceneStep, [], SCENES)).toBe('Christmas scene')
    expect(scheduleStepLabel(sceneStep, [])).toBe('Scene')
    expect(scheduleActionLabel({ type: 'playlist', steps: [sceneStep, step('photo', 1200)] }, [], SCENES)).toBe('Christmas scene 10 min → Photo frame 20 min')
  })

  it('gives a step turned into a scene the first scene, and takes it away again', () => {
    expect(stepWithView({ view: 'photo', photo_feed: 'family', seconds: 60 }, 'scene', [], SCENES)).toEqual({ view: 'scene', scene: 'christmas', seconds: 60 })
    expect(stepWithView(sceneStep, 'month', [], SCENES)).toEqual({ view: 'month', seconds: 600 })
    expect(stepWithView({ view: 'month', seconds: 60 }, 'scene', [], [])).toEqual({ view: 'scene', seconds: 60 })
    expect(stepTakesPhotoFeed('scene')).toBe(false)
  })

  it('wants a scene that exists, once the scenes are known', () => {
    const context = { layouts: [], photosConfigured: true }
    expect(scheduleStepErrors(sceneStep, { ...context, scenes: SCENES })).toEqual([])
    expect(scheduleStepErrors(sceneStep, { ...context, scenes: [] })).toEqual(['That scene no longer exists. Pick another.'])
    expect(scheduleStepErrors(sceneStep, context)).toEqual([])
    expect(scheduleStepErrors({ view: 'scene', seconds: 600 }, context)).toEqual(['Pick a scene. There are none yet: add one on the Special days tab.'])
    expect(scheduleInputSchema.safeParse({ name: 'X', overrides: [], entries: [playlist(['mon'], '07:00', '09:00', sceneStep)] }).success).toBe(true)
  })
})
