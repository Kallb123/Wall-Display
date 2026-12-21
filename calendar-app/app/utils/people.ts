import type { GroupBody, GroupCreate, GroupSettings, PersonCreate } from '../../shared/settings'
import { firstFreeColour, isOneCharacter, normaliseHex } from './personColour'

// The logic behind the People tab's People and groups card (issue 207): what the
// add and edit forms hold, the bodies they send, the checks that can be made
// before sending, and reading the server's refusals back onto the fields.
// Pure: no Nuxt or Vue imports.

/** An id for a person or a group: lowercase letters, digits and hyphens, starting with a letter or digit. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/

export const isSlug = (text: string) => SLUG_PATTERN.test(text)

/** An id to suggest for a name: "Grandma Jo" is `grandma-jo`, "Zoë" is `zoe`. Empty when the name has no letters or digits. */
export function slugFromName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036F]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** The first letter (or emoji) of a name, in capitals, or an empty string. */
export function initialFromName(name: string): string {
  const first = [...name.trim()][0]
  return first ? first.toUpperCase() : ''
}

// Aliases ------------------------------------------------------------------------

/** What two aliases are compared as: names are unique ignoring case. */
export const aliasKey = (alias: string) => alias.trim().toLowerCase()

/** `aliases` with `text` added: trimmed, and left out when blank or already there (ignoring case). */
export function addAlias(aliases: readonly string[], text: string): string[] {
  const alias = text.trim()
  if (alias === '' || aliases.some(existing => aliasKey(existing) === aliasKey(alias))) return [...aliases]
  return [...aliases, alias]
}

/** Several aliases typed or pasted with commas: each added in turn. */
export function addAliases(aliases: readonly string[], text: string): string[] {
  return text.split(',').reduce((list, part) => addAlias(list, part), [...aliases])
}

// Refusals -----------------------------------------------------------------------

/** The problem with a field, wherever the server keyed it: by its body path, or under `set.` for a person's update. */
export function fieldError(fields: Readonly<Record<string, string>>, path: string): string | undefined {
  return fields[path] ?? fields[`set.${path}`]
}

/** The problem with each alias, by its position in the list: `aliases[1]` is 1. */
export function aliasErrors(fields: Readonly<Record<string, string>>): Record<number, string> {
  const errors: Record<number, string> = {}
  for (const [key, text] of Object.entries(fields)) {
    const match = /^(?:set\.)?aliases\[(\d+)\]$/.exec(key)
    if (match) errors[Number(match[1])] = text
  }
  return errors
}

/** The problem with each member of a group, by position: `people[0]` is 0. */
export function memberErrors(fields: Readonly<Record<string, string>>): Record<number, string> {
  const errors: Record<number, string> = {}
  for (const [key, text] of Object.entries(fields)) {
    const match = /^people\[(\d+)\]$/.exec(key)
    if (match) errors[Number(match[1])] = text
  }
  return errors
}

// A new person ---------------------------------------------------------------------

export interface PersonForm {
  id: string
  /** The id was typed: it no longer follows the name. */
  idEdited: boolean
  name: string
  aliases: string[]
  colour: string
  /** Empty means the name's first letter. */
  initial: string
}

/** A blank form for a new person, with the first palette colour nobody has. */
export function newPersonForm(people: readonly { colour: string }[]): PersonForm {
  return { id: '', idEdited: false, name: '', aliases: [], colour: firstFreeColour(people), initial: '' }
}

/** `form` after its name was typed: the id follows the name until it has been typed itself. */
export function withName(form: PersonForm, name: string): PersonForm {
  return { ...form, name, id: form.idEdited ? form.id : slugFromName(name) }
}

/** The letter the new person's circle will have: the one typed, else the name's first. */
export const shownInitial = (form: Pick<PersonForm, 'name' | 'initial'>) => form.initial.trim() === '' ? initialFromName(form.name) : form.initial.trim()

/** The body of `POST /api/settings/people`. */
export function personCreateBody(form: PersonForm): PersonCreate {
  const body: PersonCreate = { id: form.id.trim(), name: form.name.trim(), colour: normaliseHex(form.colour) ?? form.colour, aliases: [...form.aliases] }
  if (form.initial.trim() !== '') body.initial = form.initial.trim()
  return body
}

/** What is wrong with the form before it is sent, by field, in the server's words. Empty when it can be sent. */
export function personFormProblems(form: PersonForm): Record<string, string> {
  const problems: Record<string, string> = {}
  if (form.name.trim() === '') problems.name = 'is needed'
  if (form.id.trim() === '') problems.id = 'is needed'
  else if (!isSlug(form.id.trim())) problems.id = 'can only have lowercase letters, digits and hyphens, and must start with a letter or digit'
  if (normaliseHex(form.colour) === null) problems.colour = 'must be a colour like #C67139'
  if (form.initial.trim() !== '' && !isOneCharacter(form.initial.trim())) problems.initial = 'must be one character'
  return problems
}

// Groups -----------------------------------------------------------------------------

export interface GroupDraft {
  name: string
  aliases: string[]
  /** Person ids. */
  people: string[]
}

export const groupDraftFrom = (group: Pick<GroupSettings, 'name' | 'aliases' | 'people'>): GroupDraft => ({ name: group.name, aliases: [...group.aliases], people: [...group.people] })

export const blankGroupDraft = (): GroupDraft => ({ name: '', aliases: [], people: [] })

/**
 * `ids` with `id` ticked or unticked, kept in the order of `everyone` (the
 * config's people order), so a group lists its members the same way each time.
 */
export function toggleMember(ids: readonly string[], id: string, everyone: readonly string[]): string[] {
  const next = new Set(ids)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return everyone.filter(candidate => next.has(candidate))
}

/** The body of `PUT /api/settings/groups/:id` (the id is never in it). */
export function groupBody(draft: GroupDraft): GroupBody {
  return { name: draft.name.trim(), aliases: [...draft.aliases], people: [...draft.people] }
}

export function groupCreateBody(id: string, draft: GroupDraft): GroupCreate {
  return { id: id.trim(), ...groupBody(draft) }
}

/** Whether the draft differs from the group as saved. */
export function groupDirty(saved: Pick<GroupSettings, 'name' | 'aliases' | 'people'>, draft: GroupDraft): boolean {
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, index) => item === b[index])
  return draft.name.trim() !== saved.name || !same(draft.aliases, saved.aliases) || !same(draft.people, saved.people)
}

/** What is wrong with a group before it is sent, by field. `id` is checked only for a new group (pass null for an edit). */
export function groupProblems(draft: GroupDraft, id: string | null): Record<string, string> {
  const problems: Record<string, string> = {}
  if (draft.name.trim() === '') problems.name = 'is needed'
  if (id !== null) {
    if (id.trim() === '') problems.id = 'is needed'
    else if (!isSlug(id.trim())) problems.id = 'can only have lowercase letters, digits and hyphens, and must start with a letter or digit'
  }
  if (draft.people.length === 0) problems.people = 'needs at least one person'
  return problems
}
