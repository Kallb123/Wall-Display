import { z } from 'zod'
import type { GroupSettings, PeopleStatus, PersonPreferences } from '../../shared/settings'
import { groupFields, idField, personFields } from '../config/schema'
import type { AppConfig, Person } from '../config/schema'
import type { RawConfig } from '../config/stored'
import { isRecord, parseSettingsBody, refusalFromProblems, SettingsRefusedError, sharedTerms, UnknownItemError } from './refusal'
import type { SettingsChange, Terms } from './refusal'

// People and groups, as the People tab edits them (issue 207). Pure: nothing
// here reads the environment or the database. The routes hand in the stored
// config as written (`ConfigStore.raw()`) and pass what comes back to
// `ConfigStore.write`, which checks the whole config. Their ids are chosen when
// they are added and never change, as calendars, groups, rules, special days
// and the star chart refer to them.

// Bodies ----------------------------------------------------------------------

/** `POST /api/settings/people`. `initial` left out is the first letter of the name. */
export const personCreateSchema = z.strictObject({
  id: idField,
  name: personFields.name,
  aliases: personFields.aliases.optional(),
  colour: personFields.colour,
  initial: personFields.initial.optional(),
})

/** What `PUT /api/settings/people/:id` can set: every key may be left out. */
export const personSetSchema = z.strictObject({
  name: personFields.name,
  aliases: personFields.aliases,
  colour: personFields.colour,
  initial: personFields.initial,
}).partial()

/** The whole body of `PUT /api/settings/people/:id`, for the schema `GET /api/schemas/person` serves. */
export const personUpdateSchema = z.strictObject({ set: personSetSchema })

/** `PUT /api/settings/groups/:id`: the whole group, without its id. */
export const groupBodySchema = z.strictObject({
  name: groupFields.name,
  aliases: groupFields.aliases.optional(),
  people: groupFields.people,
})

/** `POST /api/settings/groups`. */
export const groupCreateSchema = z.strictObject({ id: idField, ...groupBodySchema.shape })

// Reading ---------------------------------------------------------------------

/** What a person's page shows and edits: name, aliases, colour and initial. */
function personValues(person: Pick<Person, 'name' | 'aliases' | 'colour' | 'initial'>): PersonPreferences {
  return { name: person.name, aliases: [...person.aliases], colour: person.colour, initial: person.initial }
}

/** Everyone and every group, in config order, as the config in force has them. */
export function peopleStatus(config: Pick<AppConfig, 'people' | 'groups'>): PeopleStatus {
  return {
    people: config.people.map(person => ({ id: person.id, name: person.name, values: personValues(person) })),
    groups: config.groups.map((group): GroupSettings => ({ id: group.id, name: group.name, aliases: [...group.aliases], people: [...group.people] })),
  }
}

/** The ids of the people added, removed or changed (in any way the page can edit) between two configs. */
export function changedPersonIds(before: readonly Person[], after: readonly Person[]): string[] {
  const was = new Map(before.map(person => [person.id, JSON.stringify(personValues(person))]))
  const now = new Map(after.map(person => [person.id, JSON.stringify(personValues(person))]))
  const ids = new Set([...was.keys(), ...now.keys()])
  return [...ids].filter(id => was.get(id) !== now.get(id))
}

// Writing ---------------------------------------------------------------------

type Entry = Record<string, unknown>

function listOf(raw: RawConfig, section: 'people' | 'groups' | 'calendars'): Entry[] {
  const list = raw[section]
  return Array.isArray(list) ? list.filter(isRecord) : []
}

const stringsOf = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** The names and aliases every person and group has, but the one with `exceptId` in `section`. */
function termsOfOthers(raw: RawConfig, exceptSection: 'people' | 'groups', exceptId: string | undefined): Terms[] {
  const terms: Terms[] = []
  for (const [section, kind] of [['people', 'person'], ['groups', 'group']] as const) {
    for (const item of listOf(raw, section)) {
      if (section === exceptSection && item.id === exceptId) continue
      terms.push({ owner: `${kind} "${String(item.id)}"`, terms: [...(typeof item.name === 'string' ? [item.name] : []), ...stringsOf(item.aliases)] })
    }
  }
  return terms
}

const idTaken = (raw: RawConfig, id: string): 'person' | 'group' | undefined =>
  listOf(raw, 'people').some(item => item.id === id) ? 'person' : listOf(raw, 'groups').some(item => item.id === id) ? 'group' : undefined

/** A new person's or group's id must be unused by both: a rule can list either. */
function checkNewId(raw: RawConfig, id: string, kind: 'person' | 'group'): Record<string, string> {
  const taken = idTaken(raw, id)
  if (taken === undefined) return {}
  return { id: taken === kind ? `is already the id of a ${kind}` : `is already the id of a ${taken} (person and group ids must differ, as a rule can list either)` }
}

function refuse(fields: Record<string, string>): void {
  if (Object.keys(fields).length > 0) throw new SettingsRefusedError({ fields, problems: [] })
}

function omitUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T
}

/** Adds a person at the end of the list. */
export function applyPersonCreate(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(personCreateSchema, input)
  refuse({
    ...checkNewId(raw, body.id, 'person'),
    ...sharedTerms({ name: body.name, aliases: body.aliases ?? [] }, termsOfOthers(raw, 'people', undefined)),
  })
  const people = listOf(raw, 'people')
  const entry = omitUndefined({ id: body.id, name: body.name, aliases: body.aliases?.length ? body.aliases : undefined, colour: body.colour, initial: body.initial })
  return { raw: { ...raw, people: [...people, entry] }, secrets: {}, refusal: problems => refusalFromProblems(problems, `people[${people.length}]`) }
}

/** Saves the keys of `set`. Keys left out keep their values. Throws `UnknownItemError` for a person who is not in the config. */
export function applyPersonUpdate(raw: RawConfig, id: string, input: unknown): SettingsChange {
  const people = listOf(raw, 'people')
  const index = people.findIndex(person => person.id === id)
  if (index === -1) throw new UnknownItemError('person', id)

  const { set } = parseSettingsBody(personUpdateSchema, input, { strip: 'set' })
  const current = people[index]!
  const next: Entry = { ...current, ...omitUndefined(set as Entry) }
  if (Array.isArray(next.aliases) && next.aliases.length === 0) Reflect.deleteProperty(next, 'aliases')
  refuse(sharedTerms({ name: String(next.name), aliases: stringsOf(next.aliases) }, termsOfOthers(raw, 'people', id)))
  return {
    raw: { ...raw, people: people.map((person, i) => i === index ? next : person) },
    secrets: {},
    refusal: problems => refusalFromProblems(problems, `people[${index}]`),
  }
}

/** What still names a person, in words that read after "is still": the calendars' default person, the groups and the calendars' rules. */
export function whoUsesPerson(raw: RawConfig, id: string): string[] {
  const uses: string[] = []
  for (const calendar of listOf(raw, 'calendars')) {
    if (calendar.person === id) uses.push(`the ${calendarName(calendar)} calendar's default person`)
  }
  for (const group of listOf(raw, 'groups')) {
    if (stringsOf(group.people).includes(id)) uses.push(`in the ${nameOf(group)} group`)
  }
  uses.push(...ruleUses(raw, id))
  return uses
}

/** What still names a group, in the same words: the calendars' rules. */
export function whoUsesGroup(raw: RawConfig, id: string): string[] {
  return ruleUses(raw, id)
}

const nameOf = (item: Entry): string => typeof item.name === 'string' ? item.name : String(item.id)
const calendarName = nameOf

function ruleUses(raw: RawConfig, id: string): string[] {
  const uses: string[] = []
  for (const calendar of listOf(raw, 'calendars')) {
    const rules = Array.isArray(calendar.rules) ? calendar.rules : []
    rules.forEach((rule, index) => {
      if (isRecord(rule) && stringsOf(rule.people).includes(id)) uses.push(`in rule ${index + 1} of the ${calendarName(calendar)} calendar`)
    })
  }
  return uses
}

/** Removes a person, unless something still names them or they are the last. Their star chart settings and special day links are left, and come back if the id is added again. */
export function applyPersonRemove(raw: RawConfig, id: string): SettingsChange {
  const people = listOf(raw, 'people')
  const person = people.find(item => item.id === id)
  if (!person) throw new UnknownItemError('person', id)

  const name = nameOf(person)
  const problems = whoUsesPerson(raw, id).map(use => `${name} is still ${use}`)
  if (people.length === 1) problems.push(`${name} is the last person: there must be at least one`)
  if (problems.length > 0) throw new SettingsRefusedError({ fields: {}, problems })
  return { raw: { ...raw, people: people.filter(item => item !== person) }, secrets: {} }
}

/** Adds a group at the end of the list. */
export function applyGroupCreate(raw: RawConfig, input: unknown): SettingsChange {
  const body = parseSettingsBody(groupCreateSchema, input)
  refuse({
    ...checkNewId(raw, body.id, 'group'),
    ...sharedTerms({ name: body.name, aliases: body.aliases ?? [] }, termsOfOthers(raw, 'groups', undefined)),
  })
  const groups = listOf(raw, 'groups')
  const entry = omitUndefined({ id: body.id, name: body.name, aliases: body.aliases?.length ? body.aliases : undefined, people: body.people })
  return { raw: { ...raw, groups: [...groups, entry] }, secrets: {}, refusal: problems => refusalFromProblems(problems, `groups[${groups.length}]`) }
}

/** Replaces a group (its id stays). Throws `UnknownItemError` for a group who is not in the config. */
export function applyGroupUpdate(raw: RawConfig, id: string, input: unknown): SettingsChange {
  const groups = listOf(raw, 'groups')
  const index = groups.findIndex(group => group.id === id)
  if (index === -1) throw new UnknownItemError('group', id)

  const body = parseSettingsBody(groupBodySchema, input)
  refuse(sharedTerms({ name: body.name, aliases: body.aliases ?? [] }, termsOfOthers(raw, 'groups', id)))
  const entry = omitUndefined({ id, name: body.name, aliases: body.aliases?.length ? body.aliases : undefined, people: body.people })
  return {
    raw: { ...raw, groups: groups.map((group, i) => i === index ? entry : group) },
    secrets: {},
    refusal: problems => refusalFromProblems(problems, `groups[${index}]`),
  }
}

/** Removes a group, unless a calendar rule still names it. */
export function applyGroupRemove(raw: RawConfig, id: string): SettingsChange {
  const groups = listOf(raw, 'groups')
  const group = groups.find(item => item.id === id)
  if (!group) throw new UnknownItemError('group', id)

  const problems = whoUsesGroup(raw, id).map(use => `${nameOf(group)} is still ${use}`)
  if (problems.length > 0) throw new SettingsRefusedError({ fields: {}, problems })
  return { raw: { ...raw, groups: groups.filter(item => item !== group) }, secrets: {} }
}
