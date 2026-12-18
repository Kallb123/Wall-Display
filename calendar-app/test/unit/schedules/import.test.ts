import { describe, expect, it, vi } from 'vitest'
import { MAX_SCHEDULE_NAME } from '../../../shared/schedules'
import { importConfigSchedules, scheduleFromConfig, withoutDisplaySchedules } from '../../../server/schedules/import'
import { createSchedule, getSchedule, listSchedules } from '../../../server/schedules/store'
import { scheduleImports } from '../../../server/db/schema'
import { migratedMemoryDb } from '../db/helpers'
import { parsedConfig, PHOTOS } from '../settings/helpers'

// The one-time copy of a display's YAML `schedules:` into the library.
// Displays come out of the real config schema, so the rules have the shape
// (and the defaults, such as every day) the app gives them.

const NOW = new Date('2026-10-28T12:00:00Z')
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri']

type Rule = Record<string, unknown>
const rule = (extra: Rule = {}): Rule => ({ view: 'week', from: '07:00', to: '09:00', days: WEEKDAYS, ...extra })
const schedule = (id: string, ...rules: Rule[]) => ({ id, rules })

function display(schedules: unknown[], name = 'Hallway', extra: Record<string, unknown> = {}) {
  return parsedConfig(extra, { name, schedules }).displays[0]!
}

function logger() {
  return { info: vi.fn(), warn: vi.fn() }
}

function run(displays: ReturnType<typeof display>[], db = migratedMemoryDb().db, choose = vi.fn(), log = logger()) {
  const made = importConfigSchedules({ db, displays, choose, now: NOW, log })
  return { made, db, choose, log }
}

describe('scheduleFromConfig', () => {
  it('is null for a display with no YAML schedules', () => {
    expect(scheduleFromConfig(display([]))).toBeNull()
  })

  it('turns a rule into an entry with one step that lasts the window', () => {
    const converted = scheduleFromConfig(display([schedule('day', rule())]))

    expect(converted).toEqual({
      input: {
        name: 'Hallway (from config)',
        entries: [{ days: WEEKDAYS, from: '07:00', to: '09:00', action: { type: 'playlist', steps: [{ view: 'week', seconds: 7200 }] } }],
        overrides: [],
      },
      dropped: [],
    })
  })

  it('counts a window that wraps midnight past midnight', () => {
    const converted = scheduleFromConfig(display([schedule('night', rule({ view: 'night', from: '22:00', to: '06:00' }))]))

    expect(converted!.input.entries[0]).toMatchObject({ from: '22:00', to: '06:00', action: { steps: [{ view: 'night', seconds: 28800 }] } })
  })

  it('carries the layout and the photo feed', () => {
    const converted = scheduleFromConfig(display([schedule('day',
      rule({ view: 'custom', layout: 'kitchen', from: '06:00', to: '07:00' }),
      rule({ view: 'photo', photo_feed: 'shared', from: '10:00', to: '11:00' }),
      rule({ view: 'month', from: '12:00', to: '13:00' }),
    )], 'Hallway', PHOTOS))!

    const steps = converted.input.entries.map(entry => (entry.action as { steps: object[] }).steps[0])
    expect(steps).toEqual([
      { view: 'custom', layout: 'kitchen', seconds: 3600 },
      { view: 'photo', photo_feed: 'shared', seconds: 3600 },
      { view: 'month', seconds: 3600 },
    ])
  })

  it('keeps config order across schedules, then rules', () => {
    const converted = scheduleFromConfig(display([
      schedule('first', rule({ from: '08:00', to: '09:00' }), rule({ from: '01:00', to: '02:00' })),
      schedule('second', rule({ from: '05:00', to: '06:00' })),
    ]))!

    expect(converted.input.entries.map(entry => entry.from)).toEqual(['08:00', '01:00', '05:00'])
  })

  it('drops a rule that overlaps an earlier kept one, with a reason naming the weekday', () => {
    const converted = scheduleFromConfig(display([
      schedule('a', rule({ from: '07:00', to: '09:00', days: ['mon', 'tue'] })),
      schedule('b', rule({ view: 'agenda', from: '08:00', to: '10:00', days: ['tue', 'wed'] })),
    ]))!

    expect(converted.input.entries).toHaveLength(1)
    expect(converted.dropped).toHaveLength(1)
    expect(converted.dropped[0]).toContain('schedule "b" rule 1 (agenda 08:00–10:00)')
    expect(converted.dropped[0]).toContain('overlaps an earlier rule on tue')
  })

  it('treats a window that runs past midnight as overlapping the next morning', () => {
    const converted = scheduleFromConfig(display([schedule('a',
      rule({ from: '22:00', to: '06:00', days: ['mon'] }),
      rule({ view: 'agenda', from: '05:00', to: '07:00', days: ['tue'] }),
      rule({ view: 'agenda', from: '06:00', to: '07:00', days: ['tue'] }),
    )]))!

    expect(converted.input.entries.map(entry => entry.from)).toEqual(['22:00', '06:00'])
    expect(converted.dropped).toHaveLength(1)
    expect(converted.dropped[0]).toContain('rule 2')
    expect(converted.dropped[0]).toContain('tue')
  })

  it('keeps no more than 50 entries and says so for each one left out', () => {
    const week = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
    const hour = (i: number) => String(Math.floor(i / 7) * 2).padStart(2, '0')
    const rules = Array.from({ length: 52 }, (_, i) => rule({ from: `${hour(i)}:00`, to: `${hour(i)}:30`, days: [week[i % 7]] }))
    const converted = scheduleFromConfig(display([schedule('many', ...rules)]))!

    expect(converted.input.entries).toHaveLength(50)
    expect(converted.dropped).toHaveLength(2)
    expect(converted.dropped[0]).toContain('rule 51')
    expect(converted.dropped[0]).toContain('at most 50')
  })

  it('names the schedule after the display, cut to 60 characters', () => {
    const long = 'A'.repeat(80)
    const name = scheduleFromConfig(display([schedule('day', rule())], long))!.input.name

    expect(name).toHaveLength(MAX_SCHEDULE_NAME)
    expect(name).toBe(`${'A'.repeat(MAX_SCHEDULE_NAME - ' (from config)'.length)} (from config)`)
  })
})

describe('importConfigSchedules', () => {
  it('stores the schedule, tells choose its new id, and leaves a marker', () => {
    const { made, db, choose, log } = run([display([schedule('day', rule())])])

    expect(made).toHaveLength(1)
    expect(made[0]).toMatchObject({ id: 'hallway-from-config', name: 'Hallway (from config)' })
    expect(getSchedule(db, 'hallway-from-config')).toEqual(made[0])
    expect(choose).toHaveBeenCalledExactlyOnceWith('hallway', 'hallway-from-config')
    expect(db.select().from(scheduleImports).all()).toEqual([{ displayId: 'hallway', scheduleId: 'hallway-from-config', importedAt: NOW }])
    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('imports once per display: a second call makes nothing and says nothing', () => {
    const { db } = migratedMemoryDb()
    const displays = [display([schedule('day', rule())])]
    run(displays, db)
    const again = run(displays, db)

    expect(again.made).toEqual([])
    expect(again.choose).not.toHaveBeenCalled()
    expect(again.log.warn).not.toHaveBeenCalled()
    expect(again.log.info).not.toHaveBeenCalled()
    expect(listSchedules(db)).toHaveLength(1)
  })

  it('skips a display with no YAML schedules without a word or a marker', () => {
    const { made, db, choose, log } = run([display([])])

    expect(made).toEqual([])
    expect(choose).not.toHaveBeenCalled()
    expect(log.info).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
    expect(db.select().from(scheduleImports).all()).toEqual([])
  })

  it('gives a name another schedule has a " 2", ignoring case', () => {
    const { db } = migratedMemoryDb()
    createSchedule(db, { name: 'HALLWAY (from config)', entries: [] }, NOW)
    const first = run([display([schedule('day', rule())])], db)

    expect(first.made[0]!.name).toBe('Hallway (from config) 2')
    expect(first.made[0]!.id).toBe('hallway-from-config-2')
  })

  it('numbers on to " 3" when " 2" is taken too, and keeps within 60 characters', () => {
    const { db } = migratedMemoryDb()
    const long = 'B'.repeat(80)
    const one = run([display([schedule('day', rule())], long)], db)
    const two = run([display([schedule('day', rule())], long)].map(d => ({ ...d, id: 'other' })), db)
    const three = run([display([schedule('day', rule())], long)].map(d => ({ ...d, id: 'third' })), db)

    expect(one.made[0]!.name).toHaveLength(60)
    expect(two.made[0]!.name).toMatch(/ 2$/)
    expect(three.made[0]!.name).toMatch(/ 3$/)
    for (const made of [one, two, three]) expect(made.made[0]!.name.length).toBeLessThanOrEqual(MAX_SCHEDULE_NAME)
    expect(listSchedules(db)).toHaveLength(3)
  })

  it('logs each rule left out as a warning', () => {
    const { made, log } = run([display([schedule('a', rule(), rule({ view: 'agenda', from: '08:00', to: '10:00' }))])])

    expect(made[0]!.entries).toHaveLength(1)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('left out')
    expect(log.warn.mock.calls[0]![0]).toContain('hallway')
  })

  it('leaves a marker with a null schedule and no choose when no rule is kept', () => {
    // The first rule is always kept, so a display where nothing is kept has a schedule with no rules (built by hand: the config schema may refuse it).
    const empty = { ...display([schedule('a', rule())]), schedules: [{ id: 'empty', rules: [] }] } as unknown as ReturnType<typeof display>
    const { made, db, choose, log } = run([empty])

    expect(made).toEqual([])
    expect(choose).not.toHaveBeenCalled()
    expect(listSchedules(db)).toEqual([])
    expect(db.select().from(scheduleImports).all()).toEqual([{ displayId: 'hallway', scheduleId: null, importedAt: NOW }])
    expect(log.info).not.toHaveBeenCalled()
    expect(run([empty], db).log.warn).not.toHaveBeenCalled()
  })

  it('handles each display on its own', () => {
    const hallway = display([schedule('day', rule())])
    const kitchen = { ...display([schedule('day', rule({ view: 'agenda' }))], 'Kitchen'), id: 'kitchen' }
    const bare = { ...display([]), id: 'bare' }
    const { made, db, choose } = run([hallway, bare, kitchen])

    expect(made.map(m => m.name)).toEqual(['Hallway (from config)', 'Kitchen (from config)'])
    expect(choose.mock.calls).toEqual([['hallway', 'hallway-from-config'], ['kitchen', 'kitchen-from-config']])
    expect(db.select().from(scheduleImports).all().map(row => row.displayId).sort()).toEqual(['hallway', 'kitchen'])
  })
})

describe('withoutDisplaySchedules', () => {
  const yaml = [{ id: 'day', rules: [{ view: 'week', from: '07:00', to: '09:00' }] }]

  it('takes the schedules key off every display and keeps the rest of each entry and of the config', () => {
    const raw = { people: [{ id: 'mum' }], displays: [{ id: 'hallway', name: 'Hallway', theme: 'dark', schedules: yaml }, { id: 'kitchen', name: 'Kitchen', schedules: [] }, { id: 'bare', name: 'Bare' }] }

    const result = withoutDisplaySchedules(raw)

    expect(result.raw).toEqual({ people: [{ id: 'mum' }], displays: [{ id: 'hallway', name: 'Hallway', theme: 'dark' }, { id: 'kitchen', name: 'Kitchen' }, { id: 'bare', name: 'Bare' }] })
    expect(result.removed).toEqual([{ display_id: 'hallway', count: 1 }, { display_id: 'kitchen', count: 0 }])
  })

  it('does not change what it is given', () => {
    const raw = { displays: [{ id: 'hallway', name: 'Hallway', schedules: yaml }] }

    withoutDisplaySchedules(raw)

    expect(raw.displays[0]).toHaveProperty('schedules', yaml)
  })

  it('reports nothing, and returns the same config, when no display has the key', () => {
    const raw = { displays: [{ id: 'hallway', name: 'Hallway' }] }

    const result = withoutDisplaySchedules(raw)

    expect(result.removed).toEqual([])
    expect(result.raw).toBe(raw)
  })

  it('copes with a config with no displays, or entries that are not objects', () => {
    expect(withoutDisplaySchedules({})).toEqual({ raw: {}, removed: [] })
    expect(withoutDisplaySchedules({ displays: [null, 'x', { schedules: 'oops' }] }).removed).toEqual([{ display_id: null, count: 0 }])
  })
})
