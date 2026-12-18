import { describe, expect, it } from 'vitest'
import { applyGroupCreate, applyGroupRemove, applyGroupUpdate, applyPersonCreate, applyPersonRemove, applyPersonUpdate, changedPersonIds, peopleStatus, whoUsesGroup, whoUsesPerson } from '../../../server/settings/people'
import { SettingsRefusedError, UnknownItemError } from '../../../server/settings/refusal'
import type { SettingsChange } from '../../../server/settings/refusal'
import { saveChange } from '../../../server/settings/save'
import { storeWith } from '../config/storeHelpers'
import { rawConfig } from './helpers'

// People and groups: the bodies, the writes against the config's own checks,
// and who still uses a person or group. Against a real config store, so a
// refusal that comes from the config's checks is the real one.

const config = () => rawConfig({
  people: [
    { id: 'mum', name: 'Mum', colour: '#C67139', aliases: ['Mummy'] },
    { id: 'theo', name: 'Theo', colour: '#5F94C4', initial: 'T' },
    { id: 'isla', name: 'Isla', colour: '#D27FA0' },
  ],
  groups: [{ id: 'kids', name: 'Kids', aliases: ['Children'], people: ['theo', 'isla'] }],
  calendars: [{ id: 'family', name: 'Family', person: 'mum', rules: [{ match: 'swim', people: ['theo'] }, { match: 'party', people: ['kids'] }], source: { type: 'ics', url: 'https://example.com/family.ics' } }],
})

function setup(raw = config()) {
  const context = storeWith(raw)
  const save = (build: (raw: ReturnType<typeof context.store.raw>) => SettingsChange) => saveChange(context.store, build)
  return { ...context, save }
}

/** What a write is refused with. */
function refusal(run: () => unknown) {
  try {
    run()
  } catch (error) {
    if (error instanceof SettingsRefusedError) return error.refusal
    throw error
  }
  throw new Error('was not refused')
}

describe('peopleStatus', () => {
  it('lists everyone with their name, aliases, colour and initial, and the groups, in config order', () => {
    expect(peopleStatus(setup().store.config())).toEqual({
      people: [
        { id: 'mum', name: 'Mum', values: { name: 'Mum', aliases: ['Mummy'], colour: '#C67139', initial: 'M' } },
        { id: 'theo', name: 'Theo', values: { name: 'Theo', aliases: [], colour: '#5F94C4', initial: 'T' } },
        { id: 'isla', name: 'Isla', values: { name: 'Isla', aliases: [], colour: '#D27FA0', initial: 'I' } },
      ],
      groups: [{ id: 'kids', name: 'Kids', aliases: ['Children'], people: ['theo', 'isla'] }],
    })
  })
})

describe('changedPersonIds', () => {
  it('names the people added, removed or changed in what the page edits', () => {
    const before = setup().store.config().people
    const after = [{ ...before[0]!, aliases: ['Mummy', 'Sarah'] }, before[1]!, { id: 'nan', name: 'Nan', colour: '#000000', initial: 'N', aliases: [] }]

    expect(changedPersonIds(before, after)).toEqual(['mum', 'isla', 'nan'])
    expect(changedPersonIds(before, before)).toEqual([])
  })
})

describe('applyPersonCreate', () => {
  it('adds a person at the end, with the first letter of the name as their initial', () => {
    const { save, store, configEvents } = setup()

    save(raw => applyPersonCreate(raw, { id: 'nan', name: 'Nan', colour: '#4F9D96' }))

    expect(store.config().people.at(-1)).toEqual({ id: 'nan', name: 'Nan', colour: '#4F9D96', initial: 'N', aliases: [] })
    expect(store.raw().people).toHaveLength(4)
    expect(configEvents).toEqual([{ sections: ['people'] }])
  })

  it('keeps the aliases and initial it is given', () => {
    const { save, store } = setup()

    save(raw => applyPersonCreate(raw, { id: 'nan', name: 'Nan', aliases: ['Nana', 'Grandma'], colour: '#4F9D96', initial: 'G' }))

    expect(store.config().people.at(-1)).toMatchObject({ aliases: ['Nana', 'Grandma'], initial: 'G' })
  })

  it('refuses a body that is wrong, naming each field by its path, and saves nothing', () => {
    const { save, configEvents } = setup()

    expect(refusal(() => save(raw => applyPersonCreate(raw, { id: 'Nan!', name: ' ', aliases: ['ok', ''], colour: 'teal', initial: 'NN', age: 3 })))).toEqual({
      fields: {
        id: expect.stringContaining('lowercase letters'),
        name: 'must not be empty',
        'aliases[1]': 'must not be empty',
        colour: expect.stringContaining('#C67139'),
        initial: 'must be a single character',
        age: 'is not a setting here',
      },
      problems: [],
    })
    expect(refusal(() => save(raw => applyPersonCreate(raw, {})))).toEqual({ fields: { id: 'is required', name: 'is required', colour: 'is required' }, problems: [] })
    expect(refusal(() => save(raw => applyPersonCreate(raw, 'nan')))).toEqual({ fields: {}, problems: ['The body must be a JSON object'] })
    expect(configEvents).toEqual([])
  })

  it('refuses an id that a person or a group has', () => {
    const { save } = setup()

    expect(refusal(() => save(raw => applyPersonCreate(raw, { id: 'mum', name: 'Mum 2', colour: '#000000' }))).fields).toEqual({ id: 'is already the id of a person' })
    expect(refusal(() => save(raw => applyPersonCreate(raw, { id: 'kids', name: 'Small', colour: '#000000' }))).fields).toEqual({ id: expect.stringContaining('already the id of a group') })
  })

  it('refuses a name or alias another person or group has, ignoring case, against the field', () => {
    const { save } = setup()

    expect(refusal(() => save(raw => applyPersonCreate(raw, { id: 'nan', name: 'MUM', aliases: ['Fine', 'children'], colour: '#000000' }))).fields).toEqual({
      name: expect.stringContaining('already a name or alias of person "mum"'),
      'aliases[1]': expect.stringContaining('already a name or alias of group "kids"'),
    })
  })
})

describe('applyPersonUpdate', () => {
  it('saves name and aliases as well as colour and initial, and keeps the keys left out (an initial that was never set follows the name)', () => {
    const { save, store, configEvents } = setup()

    save(raw => applyPersonUpdate(raw, 'mum', { set: { name: 'Sarah', aliases: ['Sazza'] } }))
    save(raw => applyPersonUpdate(raw, 'theo', { set: { colour: '#4F9D96' } }))

    expect(store.config().people[0]).toEqual({ id: 'mum', name: 'Sarah', colour: '#C67139', initial: 'S', aliases: ['Sazza'] })
    expect(store.config().people[1]).toEqual({ id: 'theo', name: 'Theo', colour: '#4F9D96', initial: 'T', aliases: [] })
    expect(configEvents).toEqual([{ sections: ['people'] }, { sections: ['people'] }])
  })

  it('clears the aliases with an empty list', () => {
    const { save, store } = setup()

    save(raw => applyPersonUpdate(raw, 'mum', { set: { aliases: [] } }))

    expect(store.config().people[0]!.aliases).toEqual([])
    expect((store.raw().people as Record<string, unknown>[])[0]).not.toHaveProperty('aliases')
  })

  it('refuses a value the config would refuse, and a key that is not a setting, by field, with the keys of set', () => {
    const { save, configEvents } = setup()

    expect(refusal(() => save(raw => applyPersonUpdate(raw, 'mum', { set: { colour: 'teal', initial: 'MM', aliases: [''], id: 'x' } })))).toEqual({
      fields: { colour: expect.stringContaining('#C67139'), initial: 'must be a single character', 'aliases[0]': 'must not be empty', id: 'is not a setting here' },
      problems: [],
    })
    expect(refusal(() => save(raw => applyPersonUpdate(raw, 'mum', { colour: '#000000' }))).fields).toEqual({ colour: 'is not a setting here' })
    expect(refusal(() => save(raw => applyPersonUpdate(raw, 'mum', {})))).toEqual({ fields: {}, problems: ['set is required'] })
    expect(configEvents).toEqual([])
  })

  it('refuses a name another person has, against name, even when theirs comes later in the config', () => {
    const { save } = setup()

    expect(refusal(() => save(raw => applyPersonUpdate(raw, 'mum', { set: { name: 'isla' } }))).fields).toEqual({ name: expect.stringContaining('already a name or alias of person "isla"') })
    expect(refusal(() => save(raw => applyPersonUpdate(raw, 'isla', { set: { aliases: ['Mummy'] } }))).fields).toEqual({ 'aliases[0]': expect.stringContaining('person "mum"') })
  })

  it('throws UnknownItemError for someone who is not in the config', () => {
    expect(() => applyPersonUpdate(setup().store.raw(), 'nan', { set: { colour: '#000000' } })).toThrow(UnknownItemError)
  })
})

describe('who uses a person or a group', () => {
  it('says what, by name', () => {
    const raw = setup().store.raw()

    expect(whoUsesPerson(raw, 'mum')).toEqual(["the Family calendar's default person"])
    expect(whoUsesPerson(raw, 'theo')).toEqual(['in the Kids group', 'in rule 1 of the Family calendar'])
    expect(whoUsesPerson(raw, 'isla')).toEqual(['in the Kids group'])
    expect(whoUsesGroup(raw, 'kids')).toEqual(['in rule 2 of the Family calendar'])
    expect(whoUsesPerson(raw, 'nobody')).toEqual([])
  })
})

describe('applyPersonRemove', () => {
  it('removes a person nothing uses', () => {
    const { save, store, configEvents } = setup(rawConfig({ people: [{ id: 'mum', name: 'Mum', colour: '#C67139' }, { id: 'nan', name: 'Nan', colour: '#000000' }] }))

    save(raw => applyPersonRemove(raw, 'nan'))

    expect(store.config().people.map(person => person.id)).toEqual(['mum'])
    expect(configEvents).toEqual([{ sections: ['people'] }])
  })

  it('is refused while a calendar, group or rule names them, saying which', () => {
    const { save, configEvents } = setup()

    expect(refusal(() => save(raw => applyPersonRemove(raw, 'mum')))).toEqual({ fields: {}, problems: ["Mum is still the Family calendar's default person"] })
    expect(refusal(() => save(raw => applyPersonRemove(raw, 'theo')))).toEqual({ fields: {}, problems: ['Theo is still in the Kids group', 'Theo is still in rule 1 of the Family calendar'] })
    expect(configEvents).toEqual([])
  })

  it('is refused for the last person', () => {
    const { save } = setup(rawConfig())

    expect(refusal(() => save(raw => applyPersonRemove(raw, 'mum'))).problems).toEqual(['Mum is the last person: there must be at least one'])
  })

  it('leaves the star chart settings and special day links alone: only the people section changes', () => {
    const { save, configEvents } = setup(rawConfig({ people: [{ id: 'mum', name: 'Mum', colour: '#C67139' }, { id: 'nan', name: 'Nan', colour: '#000000' }] }))

    save(raw => applyPersonRemove(raw, 'nan'))

    expect(configEvents).toEqual([{ sections: ['people'] }])
  })

  it('throws UnknownItemError for someone who is not in the config', () => {
    expect(() => applyPersonRemove(setup().store.raw(), 'nan')).toThrow(UnknownItemError)
  })
})

describe('applyGroupCreate', () => {
  it('adds a group at the end', () => {
    const { save, store } = setup()

    save(raw => applyGroupCreate(raw, { id: 'grown-ups', name: 'Grown-ups', people: ['mum'] }))

    expect(store.config().groups.at(-1)).toEqual({ id: 'grown-ups', name: 'Grown-ups', aliases: [], people: ['mum'] })
  })

  it('refuses an id a person or group has, an unknown member, a name that is taken and an empty list, by field', () => {
    const { save } = setup()

    expect(refusal(() => save(raw => applyGroupCreate(raw, { id: 'mum', name: 'Mums', people: ['mum'] }))).fields).toEqual({ id: expect.stringContaining('already the id of a person') })
    expect(refusal(() => save(raw => applyGroupCreate(raw, { id: 'kids', name: 'Others', people: ['mum'] }))).fields).toEqual({ id: 'is already the id of a group' })
    expect(refusal(() => save(raw => applyGroupCreate(raw, { id: 'big', name: 'kids', aliases: ['Theo'], people: ['mum', 'ghost'] }))).fields).toEqual({
      name: expect.stringContaining('group "kids"'),
      'aliases[0]': expect.stringContaining('person "theo"'),
    })
    expect(refusal(() => save(raw => applyGroupCreate(raw, { id: 'big', name: 'Big', people: ['mum', 'ghost'] }))).fields).toEqual({ 'people[1]': expect.stringContaining('unknown person "ghost"') })
    expect(refusal(() => save(raw => applyGroupCreate(raw, { id: 'big', name: 'Big', people: [] }))).fields).toEqual({ people: 'must list at least one person id' })
  })
})

describe('applyGroupUpdate', () => {
  it('replaces the group, keeping its id and place, and drops aliases left out', () => {
    const { save, store } = setup()

    save(raw => applyGroupUpdate(raw, 'kids', { name: 'The kids', people: ['theo'] }))

    expect(store.config().groups).toEqual([{ id: 'kids', name: 'The kids', aliases: [], people: ['theo'] }])
  })

  it('may keep its own name and aliases', () => {
    const { save } = setup()

    expect(() => save(raw => applyGroupUpdate(raw, 'kids', { name: 'Kids', aliases: ['Children'], people: ['theo', 'isla'] }))).not.toThrow()
  })

  it('refuses a body with an id, and an unknown group is unknown', () => {
    const { save } = setup()

    expect(refusal(() => save(raw => applyGroupUpdate(raw, 'kids', { id: 'kids', name: 'Kids', people: ['theo'] }))).fields).toEqual({ id: 'is not a setting here' })
    expect(() => applyGroupUpdate(setup().store.raw(), 'ghosts', { name: 'G', people: ['mum'] })).toThrow(UnknownItemError)
  })
})

describe('applyGroupRemove', () => {
  it('removes a group no rule names, and refuses one a rule names, saying which', () => {
    const { save, store } = setup()
    expect(refusal(() => save(raw => applyGroupRemove(raw, 'kids'))).problems).toEqual(['Kids is still in rule 2 of the Family calendar'])

    save(raw => ({ ...applyGroupUpdate(raw, 'kids', { name: 'Kids', people: ['theo'] }) }))
    save(raw => ({ raw: { ...raw, calendars: [] }, secrets: {} }))
    save(raw => applyGroupRemove(raw, 'kids'))

    expect(store.config().groups).toEqual([])
    expect(() => applyGroupRemove(store.raw(), 'kids')).toThrow(UnknownItemError)
  })
})
