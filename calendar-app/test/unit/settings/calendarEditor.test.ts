import { describe, expect, it } from 'vitest'
import {
  calendarAudience,
  calendarBody,
  calendarBodySchema,
  calendarCode,
  calendarCreateBody,
  calendarCreateSchema,
  calendarDirty,
  calendarDraft,
  calendarDraftErrors,
  calendarDraftOfBody,
  calendarFieldError,
  calendarFollowName,
  calendarIdFromName,
  calendarMoveRule,
  calendarPatternProblem,
  calendarPollFields,
  calendarPollSeconds,
  calendarRuleErrors,
  calendarRulePastMidnight,
  calendarRuleSummary,
  calendarSetSourceType,
  newCalendarDraft,
  newCalendarRuleDraft,
} from '../../../app/utils/calendarEditor'
import type { CalendarSettings, PeopleStatus } from '../../../shared/settings'

const ics = (changes: Partial<CalendarSettings> = {}): CalendarSettings => ({
  id: 'family',
  name: 'Family',
  person: 'mum',
  icon: '🏠',
  detect_people: true,
  detect_in: ['title', 'description'],
  strip_names: false,
  rules: [{ match: 'swim', people: ['kids'], icon: '🏊', from: '16:00', to: '18:00', days: ['tue', 'thu'] }],
  source: { type: 'ics', url: 'saved', host: 'calendar.google.com', poll_seconds: 120 },
  ...changes,
})

const ha = (): CalendarSettings => ({
  id: 'bins',
  person: 'dad',
  detect_people: false,
  detect_in: ['title'],
  strip_names: true,
  rules: [],
  source: { type: 'homeassistant', entity_id: 'calendar.bins', poll_seconds: 300 },
})

const ctx = (changes = {}) => ({ takenIds: ['family'], isNew: true, urlState: 'not_set' as const, ...changes })

describe('the poll interval', () => {
  it('is shown in minutes when it is whole minutes, else in seconds', () => {
    expect(calendarPollFields(120)).toEqual({ poll: '2', pollUnit: 'minutes' })
    expect(calendarPollFields(90)).toEqual({ poll: '90', pollUnit: 'seconds' })
    expect(calendarPollFields(30)).toEqual({ poll: '30', pollUnit: 'seconds' })
  })

  it('converts what was typed to seconds, or null when it is not a number', () => {
    expect(calendarPollSeconds('5', 'minutes')).toBe(300)
    expect(calendarPollSeconds(' 45 ', 'seconds')).toBe(45)
    expect(calendarPollSeconds('', 'seconds')).toBeNull()
    expect(calendarPollSeconds('1.5', 'minutes')).toBeNull()
    expect(calendarPollSeconds('0', 'minutes')).toBeNull()
  })

  it('moves a default interval with the source type, and leaves a chosen one', () => {
    const draft = newCalendarDraft('mum')
    calendarSetSourceType(draft, 'homeassistant')
    expect(calendarBody(null, { ...draft, entityId: 'calendar.x' }).source).toEqual({ type: 'homeassistant', entity_id: 'calendar.x', poll_seconds: 300 })
    const chosen = newCalendarDraft('mum')
    chosen.poll = '10'
    chosen.pollUnit = 'minutes'
    calendarSetSourceType(chosen, 'homeassistant')
    expect(calendarPollSeconds(chosen.poll, chosen.pollUnit)).toBe(600)
  })
})

describe('the id', () => {
  it('is a slug of the name, different from the ids taken', () => {
    expect(calendarIdFromName('Family calendar', [])).toBe('family-calendar')
    expect(calendarIdFromName('  Café & Bar! ', [])).toBe('cafe-bar')
    expect(calendarIdFromName('Family', ['family', 'family-2'])).toBe('family-3')
    expect(calendarIdFromName('!!!', [])).toBe('')
  })

  it('follows the name until it has been typed in', () => {
    const draft = newCalendarDraft('mum')
    draft.name = 'School'
    calendarFollowName(draft, [])
    expect(draft.id).toBe('school')
    draft.id = 'term'
    draft.idTouched = true
    draft.name = 'School term'
    calendarFollowName(draft, [])
    expect(draft.id).toBe('term')
  })
})

describe('the body', () => {
  it('writes the whole calendar from the saved one, and no ICS address', () => {
    const saved = ics()
    expect(calendarBody(saved, calendarDraft(saved))).toEqual({
      name: 'Family',
      person: 'mum',
      icon: '🏠',
      detect_people: true,
      detect_in: ['title', 'description'],
      strip_names: false,
      rules: [{ match: 'swim', people: ['kids'], icon: '🏊', from: '16:00', to: '18:00', days: ['tue', 'thu'] }],
      source: { type: 'ics', poll_seconds: 120 },
    })
  })

  it('sends a typed ICS address, trimmed, and only then', () => {
    const saved = ics()
    const draft = calendarDraft(saved)
    draft.url = { mode: 'replace', text: ' https://example.com/a.ics ' }
    expect(calendarBody(saved, draft).source).toEqual({ type: 'ics', url: 'https://example.com/a.ics', poll_seconds: 120 })
    draft.url = { mode: 'replace', text: '' }
    expect(calendarBody(saved, draft).source).toEqual({ type: 'ics', poll_seconds: 120 })
  })

  it('takes typed text for a calendar with no address saved, without pressing Replace', () => {
    const draft = newCalendarDraft('mum')
    draft.url = { mode: 'keep', text: 'https://example.com/a.ics' }
    expect(calendarBody(null, draft).source).toEqual({ type: 'ics', url: 'https://example.com/a.ics', poll_seconds: 120 })
  })

  it('leaves out an empty name and icon, and an empty rule field', () => {
    const draft = newCalendarDraft('mum')
    draft.rules.push(newCalendarRuleDraft({ match: ' x ', icon: '⭐' }))
    const body = calendarBody(null, draft)
    expect(body).not.toHaveProperty('name')
    expect(body).not.toHaveProperty('icon')
    expect(body.rules).toEqual([{ match: ' x ', icon: '⭐' }])
  })

  it('sends the event background, and reads it back from the Code view', () => {
    const saved = ics({ colour: 'transparent' })
    const draft = calendarDraft(saved)
    expect(draft.colour).toBe('transparent')
    expect(calendarBody(saved, draft).colour).toBe('transparent')
    expect(calendarBodySchema.safeParse(calendarBody(saved, draft)).success).toBe(true)
    expect(calendarDraftOfBody({ ...calendarBody(saved, draft), colour: '#6ba368' }, draft).colour).toBe('#6BA368')
    draft.colour = ''
    expect(calendarBody(saved, draft)).not.toHaveProperty('colour')
  })

  it('sends the casing of the calendar and its rules, and reads them back from the Code view', () => {
    const saved = ics({ casing: 'title', rules: [{ match: 'gym', casing: 'uppercase' }] })
    const draft = calendarDraft(saved)
    const body = calendarBody(saved, draft)
    expect(body).toMatchObject({ casing: 'title', rules: [{ match: 'gym', casing: 'uppercase' }] })
    expect(calendarBodySchema.safeParse(body).success).toBe(true)
    expect(calendarBody(saved, calendarDraftOfBody(body, draft))).toEqual(body)
    draft.casing = ''
    expect(calendarBody(saved, draft)).not.toHaveProperty('casing')
  })

  it('writes days in week order, and detection as the config has it', () => {
    const draft = newCalendarDraft('mum')
    draft.rules.push(newCalendarRuleDraft({ days: ['sun', 'mon'], people: ['a'] }))
    expect(calendarBody(null, draft).rules![0]!.days).toEqual(['mon', 'sun'])
    draft.detect = 'anywhere'
    expect(calendarBody(null, draft).detect_people).toBe('anywhere')
    draft.detect = 'off'
    expect(calendarBody(null, draft).detect_people).toBe(false)
  })

  it('writes a Home Assistant source with the entity', () => {
    const draft = calendarDraft(ha())
    expect(calendarBody(ha(), draft)).toMatchObject({ detect_people: false, detect_in: ['title'], strip_names: true, source: { type: 'homeassistant', entity_id: 'calendar.bins', poll_seconds: 300 } })
  })

  it('puts the id in a create body and in the code of an unsaved calendar only', () => {
    const draft = newCalendarDraft('mum')
    draft.id = ' school '
    expect(calendarCreateBody(null, draft).id).toBe('school')
    expect(calendarCode(null, draft)).toHaveProperty('id', 'school')
    expect(calendarCode(ics(), calendarDraft(ics()))).not.toHaveProperty('id')
  })

  it('reads a body typed in the Code view back into the form', () => {
    const saved = ics()
    const body = { ...calendarBody(saved, calendarDraft(saved)), source: { type: 'ics' as const, url: 'https://x.test/a.ics', poll_seconds: 90 } }
    const draft = calendarDraftOfBody(body, calendarDraft(saved))
    expect(draft.url).toEqual({ mode: 'replace', text: 'https://x.test/a.ics' })
    expect(draft).toMatchObject({ poll: '90', pollUnit: 'seconds', id: 'family' })
    expect(calendarBody(saved, draft)).toEqual(body)
  })
})

describe('whether the form changed', () => {
  it('is clean until something is edited, including a rule or a typed address', () => {
    const saved = ics()
    const baseline = calendarDraft(saved)
    const draft = calendarDraft(saved)
    expect(calendarDirty(saved, draft, baseline)).toBe(false)
    draft.rules[0]!.icon = '🎾'
    expect(calendarDirty(saved, draft, baseline)).toBe(true)
    const typed = calendarDraft(saved)
    typed.url = { mode: 'replace', text: 'https://x' }
    expect(calendarDirty(saved, typed, baseline)).toBe(true)
    const opened = calendarDraft(saved)
    opened.url = { mode: 'replace', text: '' }
    expect(calendarDirty(saved, opened, baseline)).toBe(false)
  })

  it('counts a new id', () => {
    const baseline = newCalendarDraft('mum')
    const draft = newCalendarDraft('mum')
    draft.id = 'x'
    expect(calendarDirty(null, draft, baseline)).toBe(true)
  })
})

describe('the form\'s own checks', () => {
  const valid = () => {
    const draft = newCalendarDraft('mum')
    draft.id = 'school'
    draft.url = { mode: 'keep', text: 'https://x.test/a.ics' }
    return draft
  }

  it('passes a good new calendar', () => {
    expect(calendarDraftErrors(valid(), ctx())).toEqual({})
  })

  it('checks the id of a new calendar only', () => {
    const draft = valid()
    draft.id = ''
    expect(calendarDraftErrors(draft, ctx()).id).toMatch(/needed/)
    draft.id = 'Bad Id'
    expect(calendarDraftErrors(draft, ctx()).id).toMatch(/lowercase/)
    draft.id = 'family'
    expect(calendarDraftErrors(draft, ctx()).id).toMatch(/already used/)
    expect(calendarDraftErrors(draft, ctx({ isNew: false })).id).toBeUndefined()
  })

  it('needs an ICS address unless one is saved', () => {
    const draft = valid()
    draft.url = { mode: 'keep', text: '' }
    expect(calendarDraftErrors(draft, ctx())['source.url']).toBe('is needed')
    expect(calendarDraftErrors(draft, ctx({ isNew: false, urlState: 'saved' }))['source.url']).toBeUndefined()
  })

  it('needs a calendar entity for Home Assistant', () => {
    const draft = valid()
    calendarSetSourceType(draft, 'homeassistant')
    expect(calendarDraftErrors(draft, ctx())['source.entity_id']).toBeDefined()
    draft.entityId = 'calendar.bins'
    expect(calendarDraftErrors(draft, ctx())).toEqual({})
  })

  it('wants an interval of at least 30 seconds', () => {
    const draft = valid()
    draft.poll = '20'
    draft.pollUnit = 'seconds'
    expect(calendarDraftErrors(draft, ctx())['source.poll_seconds']).toMatch(/at least 30/)
    draft.poll = 'soon'
    expect(calendarDraftErrors(draft, ctx())['source.poll_seconds']).toMatch(/whole number/)
  })

  it('wants somewhere to look for names while detection is on', () => {
    const draft = valid()
    draft.detectIn = []
    expect(calendarDraftErrors(draft, ctx()).detect_in).toBeDefined()
    draft.detect = 'off'
    expect(calendarDraftErrors(draft, ctx()).detect_in).toBeUndefined()
  })

  it('checks a rule: pattern, icon, window, and that it does and matches something', () => {
    const draft = valid()
    draft.rules.push(
      newCalendarRuleDraft({ match: '(', people: ['kids'] }),
      newCalendarRuleDraft({ match: 'x' }),
      newCalendarRuleDraft({ icon: '⭐' }),
      newCalendarRuleDraft({ icon: 'ab', from: '09:00', days: ['mon'] }),
      newCalendarRuleDraft({ from: '09:00', to: '09:00', icon: '⭐' }),
      newCalendarRuleDraft({ match: 'ok', icon: '⭐', from: '22:00', to: '06:00' }),
    )
    const errors = calendarDraftErrors(draft, ctx())
    expect(errors['rules[0].match']).toMatch(/valid regular expression/)
    expect(errors['rules[1]']).toMatch(/people, an icon/)
    expect(errors['rules[2].when']).toMatch(/something to match on/)
    expect(errors['rules[3].icon']).toBe('must be a single emoji')
    expect(errors['rules[3].to']).toMatch(/needed too/)
    expect(errors['rules[4].to']).toMatch(/differ/)
    expect(Object.keys(errors).filter(key => key.startsWith('rules[5]'))).toEqual([])
  })

  it('names the browser\'s own reason for a pattern that won\'t compile, without the pattern', () => {
    expect(calendarPatternProblem('swim|run')).toBeNull()
    const problem = calendarPatternProblem('a(b')
    expect(problem).toBeTruthy()
    expect(problem).not.toContain('/a(b/')
  })
})

describe('where a refusal belongs', () => {
  const fields = { 'id': 'is taken', 'source.url': 'must be a URL', 'rules[2].match': 'bad', 'rules[2].people[1]': 'unknown', 'rules[2]': 'must set people', 'rules[2].colour': 'odd', 'rules[10].icon': 'x' }

  it('finds a field by path, or something inside it', () => {
    expect(calendarFieldError(fields, 'id')).toBe('is taken')
    expect(calendarFieldError(fields, 'source')).toBe('must be a URL')
    expect(calendarFieldError(fields, 'name')).toBeUndefined()
    expect(calendarFieldError(fields, 'rules[1]')).toBeUndefined()
  })

  it('sorts a rule\'s problems into its fields, and does not confuse rules[1] with rules[10]', () => {
    expect(calendarRuleErrors(fields, 2)).toEqual({
      match: 'bad',
      people: 'unknown',
      from: undefined,
      to: undefined,
      days: undefined,
      icon: undefined,
      general: ['must set people', 'colour odd'],
    })
    expect(calendarRuleErrors(fields, 1).general).toEqual([])
    expect(calendarRuleErrors(fields, 10).icon).toBe('x')
  })
})

describe('rules', () => {
  it('move up and down, and stay put at the ends', () => {
    const rules = [newCalendarRuleDraft({ match: 'a' }), newCalendarRuleDraft({ match: 'b' }), newCalendarRuleDraft({ match: 'c' })]
    calendarMoveRule(rules, 1, -1)
    expect(rules.map(rule => rule.match)).toEqual(['b', 'a', 'c'])
    calendarMoveRule(rules, 2, 1)
    calendarMoveRule(rules, 0, -1)
    expect(rules.map(rule => rule.match)).toEqual(['b', 'a', 'c'])
  })

  it('are summarised, and a window past midnight is noticed', () => {
    expect(calendarRuleSummary(newCalendarRuleDraft({ match: 'swim', from: '16:00', to: '18:00', days: ['thu', 'tue'] }))).toBe('"swim" · 16:00 to 18:00 · Tue, Thu')
    expect(calendarRuleSummary(newCalendarRuleDraft())).toBe('Not set up yet')
    expect(calendarRulePastMidnight({ from: '22:00', to: '06:00' })).toBe(true)
    expect(calendarRulePastMidnight({ from: '06:00', to: '22:00' })).toBe(false)
    expect(calendarRulePastMidnight({ from: '', to: '' })).toBe(false)
  })
})

describe('the people and groups a rule can name', () => {
  it('lists people, then groups, marked as groups', () => {
    const status: PeopleStatus = {
      people: [{ id: 'mum', name: 'Mum', values: { name: 'Mum', aliases: [], colour: '#C67139', initial: 'M' } }],
      groups: [{ id: 'kids', name: 'Kids', aliases: [], people: ['mum'] }],
    }
    expect(calendarAudience(status)).toEqual([
      { id: 'mum', name: 'Mum', group: false },
      { id: 'kids', name: 'Kids', group: true },
    ])
  })
})

describe('the Code view\'s schema', () => {
  it('accepts what the form sends', () => {
    const saved = ics()
    const body = calendarBody(saved, calendarDraft(saved))
    expect(calendarBodySchema.safeParse(body).success).toBe(true)
    expect(calendarCreateSchema.safeParse({ id: 'family', ...body }).success).toBe(true)
  })

  it('refuses what the server would', () => {
    const issues = (value: unknown) => {
      const parsed = calendarBodySchema.safeParse(value)
      return parsed.success ? [] : parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`)
    }
    const base = { person: 'mum', source: { type: 'ics', poll_seconds: 120 } }
    expect(issues({ ...base, source: { type: 'ics', poll_seconds: 10 } })).toHaveLength(1)
    expect(issues({ ...base, rules: [{ match: '(' , people: ['a'] }] })[0]).toMatch(/invalid regular expression/)
    expect(issues({ ...base, rules: [{ icon: '⭐' }] })[0]).toMatch(/match/)
    expect(issues({ ...base, rules: [{ match: 'x' }] })[0]).toMatch(/people, an icon/)
    expect(issues({ ...base, rules: [{ match: 'x', icon: '⭐', from: '09:00' }] })[0]).toMatch(/needs to as well|to:/)
    expect(issues({ ...base, source: { type: 'homeassistant', entity_id: 'sensor.x' } })[0]).toMatch(/calendar entity/)
  })

  it('reads the YAML day sets as lists of days', () => {
    const parsed = calendarBodySchema.parse({ person: 'mum', source: { type: 'ics' }, rules: [{ match: 'x', icon: '⭐', days: 'weekends' }] })
    expect(parsed.rules![0]!.days).toEqual(['sat', 'sun'])
  })
})
