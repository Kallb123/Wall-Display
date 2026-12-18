import { describe, expect, it } from 'vitest'
import {
  addAlias,
  addAliases,
  aliasErrors,
  blankGroupDraft,
  fieldError,
  groupBody,
  groupCreateBody,
  groupDirty,
  groupDraftFrom,
  groupProblems,
  initialFromName,
  isSlug,
  memberErrors,
  newPersonForm,
  personCreateBody,
  personFormProblems,
  shownInitial,
  slugFromName,
  toggleMember,
  withName,
} from '../../../app/utils/people'

describe('slugFromName', () => {
  it('makes a slug of a name', () => {
    expect(slugFromName('Grandma Jo')).toBe('grandma-jo')
    expect(slugFromName('  Zoë  ')).toBe('zoe')
    expect(slugFromName('Mary-Ann O\'Neil')).toBe('mary-ann-o-neil')
    expect(slugFromName('3rd cousin')).toBe('3rd-cousin')
  })

  it('is empty when there is nothing to make it from, and always a valid id otherwise', () => {
    expect(slugFromName('')).toBe('')
    expect(slugFromName('🦊')).toBe('')
    for (const name of ['Mum', 'Dad & Mum', '  --x--', 'Ünï Cödé']) expect(isSlug(slugFromName(name))).toBe(true)
  })
})

describe('isSlug', () => {
  it('follows the config\'s pattern', () => {
    expect(isSlug('mum')).toBe(true)
    expect(isSlug('kid-2')).toBe(true)
    expect(isSlug('-mum')).toBe(false)
    expect(isSlug('Mum')).toBe(false)
    expect(isSlug('a b')).toBe(false)
    expect(isSlug('')).toBe(false)
  })
})

describe('aliases', () => {
  it('adds one trimmed, and not twice ignoring case', () => {
    expect(addAlias(['Mummy'], '  Mama ')).toEqual(['Mummy', 'Mama'])
    expect(addAlias(['Mummy'], 'mummy')).toEqual(['Mummy'])
    expect(addAlias(['Mummy'], '   ')).toEqual(['Mummy'])
  })

  it('splits commas, keeping the order and dropping repeats', () => {
    expect(addAliases(['A'], 'b, c,,B , d')).toEqual(['A', 'b', 'c', 'd'])
  })

  it('does not change the list it is given', () => {
    const list = ['A']
    addAlias(list, 'B')
    expect(list).toEqual(['A'])
  })
})

describe('reading a refusal', () => {
  const fields = { 'name': 'is already used', 'aliases[1]': 'is already used by Theo', 'set.aliases[0]': 'is blank', 'people[2]': 'is not a person' }

  it('finds a field by its body path, or under set', () => {
    expect(fieldError(fields, 'name')).toBe('is already used')
    expect(fieldError({ 'set.colour': 'bad' }, 'colour')).toBe('bad')
    expect(fieldError(fields, 'colour')).toBeUndefined()
  })

  it('keys alias and member problems by position', () => {
    expect(aliasErrors(fields)).toEqual({ 0: 'is blank', 1: 'is already used by Theo' })
    expect(memberErrors(fields)).toEqual({ 2: 'is not a person' })
  })
})

describe('a new person', () => {
  const people = [{ colour: '#C67139' }, { colour: '#7A8A5E' }]

  it('starts with the first colour nobody has, and no id', () => {
    expect(newPersonForm(people)).toEqual({ id: '', idEdited: false, name: '', aliases: [], colour: '#D27FA0', initial: '' })
  })

  it('suggests the id from the name until the id is typed', () => {
    let form = withName(newPersonForm([]), 'Grandma Jo')
    expect(form.id).toBe('grandma-jo')
    form = { ...form, id: 'gran', idEdited: true }
    expect(withName(form, 'Grandma Josephine').id).toBe('gran')
  })

  it('shows the typed letter, else the name\'s first', () => {
    expect(initialFromName(' mum')).toBe('M')
    expect(initialFromName('')).toBe('')
    expect(shownInitial({ name: 'mum', initial: '' })).toBe('M')
    expect(shownInitial({ name: 'mum', initial: 'x' })).toBe('x')
  })

  it('sends the id, name, aliases and colour, and the letter only when typed', () => {
    const form = { ...withName(newPersonForm([]), ' Mum '), aliases: ['Mummy'], colour: '#c67139' }
    expect(personCreateBody(form)).toEqual({ id: 'mum', name: 'Mum', aliases: ['Mummy'], colour: '#C67139' })
    expect(personCreateBody({ ...form, initial: 'M ' })).toEqual({ id: 'mum', name: 'Mum', aliases: ['Mummy'], colour: '#C67139', initial: 'M' })
  })

  it('has nothing to say about a complete form, and names what is missing or wrong', () => {
    expect(personFormProblems(withName(newPersonForm([]), 'Mum'))).toEqual({})
    expect(personFormProblems(newPersonForm([]))).toEqual({ name: 'is needed', id: 'is needed' })
    const bad = { ...withName(newPersonForm([]), 'Mum'), id: 'Mum!', idEdited: true, colour: 'red', initial: 'MM' }
    expect(Object.keys(personFormProblems(bad)).sort()).toEqual(['colour', 'id', 'initial'])
  })
})

describe('groups', () => {
  const saved = { name: 'Kids', aliases: ['Children'], people: ['theo', 'isla'] }

  it('copies a group into a draft that can change without changing it', () => {
    const draft = groupDraftFrom(saved)
    draft.people.push('mum')
    expect(saved.people).toEqual(['theo', 'isla'])
  })

  it('is dirty only when something differs', () => {
    expect(groupDirty(saved, groupDraftFrom(saved))).toBe(false)
    expect(groupDirty(saved, { ...groupDraftFrom(saved), name: 'Kids ' })).toBe(false)
    expect(groupDirty(saved, { ...groupDraftFrom(saved), name: 'Children' })).toBe(true)
    expect(groupDirty(saved, { ...groupDraftFrom(saved), aliases: [] })).toBe(true)
    expect(groupDirty(saved, { ...groupDraftFrom(saved), people: ['theo'] })).toBe(true)
  })

  it('sends the whole group without an id, and a new one with its id', () => {
    const draft = { name: ' Kids ', aliases: ['Children'], people: ['theo'] }
    expect(groupBody(draft)).toEqual({ name: 'Kids', aliases: ['Children'], people: ['theo'] })
    expect(groupCreateBody(' kids ', draft)).toEqual({ id: 'kids', name: 'Kids', aliases: ['Children'], people: ['theo'] })
  })

  it('ticks and unticks members in the order of the people', () => {
    const everyone = ['mum', 'theo', 'isla']
    expect(toggleMember(['isla'], 'mum', everyone)).toEqual(['mum', 'isla'])
    expect(toggleMember(['mum', 'isla'], 'isla', everyone)).toEqual(['mum'])
  })

  it('needs a name and a member, and an id when new', () => {
    expect(groupProblems(blankGroupDraft(), null)).toEqual({ name: 'is needed', people: 'needs at least one person' })
    expect(groupProblems(groupDraftFrom(saved), null)).toEqual({})
    expect(groupProblems(groupDraftFrom(saved), '')).toEqual({ id: 'is needed' })
    expect(groupProblems(groupDraftFrom(saved), 'Kids')).toHaveProperty('id')
    expect(groupProblems(groupDraftFrom(saved), 'kids')).toEqual({})
  })
})
