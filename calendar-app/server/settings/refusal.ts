import type { z } from 'zod'
import type { SettingsRefusal } from '../../shared/settings'
import type { ConfigChange } from './connections'

// What the people, groups and calendars writes share (issue 207): reading a
// body with zod and naming each problem by its path in the body
// (`aliases[1]`, `rules[2].match`), and sorting the config's own problems
// (`calendars[1].rules[0].people[0]: ...`) into the body's paths. Pure.

/** The body is wrong, or the change is not allowed, so nothing was saved. The routes answer it as a 400 with `refusal` as the data. */
export class SettingsRefusedError extends Error {
  readonly refusal: SettingsRefusal

  constructor(refusal: SettingsRefusal) {
    super([...Object.entries(refusal.fields).map(([field, problem]) => `${field} ${problem}`), ...refusal.problems].join('; ') || 'Not saved')
    this.name = 'SettingsRefusedError'
    this.refusal = refusal
  }
}

/** The person, group or calendar the route names is not in the config. The routes answer it as a 404. */
export class UnknownItemError extends Error {
  constructor(kind: 'person' | 'group' | 'calendar' | 'display' | 'camera' | 'trigger' | 'photo feed', id: string) {
    super(`Unknown ${kind} "${id}"`)
    this.name = 'UnknownItemError'
  }
}

/** A change to the stored config, and how to read the config's problems with it back into the body that made it. */
export interface SettingsChange extends ConfigChange {
  /** Sorts the config's problems into a refusal. Left out, every problem is kept whole. */
  refusal?: (problems: readonly string[]) => SettingsRefusal
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `['rules', 2, 'match']` as `rules[2].match`. */
export function fieldPath(path: readonly PropertyKey[]): string {
  return path.map((part, index) => typeof part === 'number' ? `[${part}]` : index === 0 ? String(part) : `.${String(part)}`).join('')
}

/** What the config says for a value that is missing, so the messages are the YAML's. */
function friendlyMessage(issue: { code?: string, input?: unknown }): string | undefined {
  if (issue.code === 'invalid_type' && issue.input === undefined) return 'is required'
  return undefined
}

/** Reads `body` with `schema`. Throws `SettingsRefusedError` with a message per field, by its path in the body. */
export function parseSettingsBody<T extends z.ZodType>(schema: T, body: unknown, options: { strip?: string } = {}): z.output<T> {
  const result = schema.safeParse(body, { error: friendlyMessage })
  if (result.success) return result.data
  const fields: Record<string, string> = {}
  const problems: string[] = []
  const nameOf = (path: readonly PropertyKey[]) => {
    const name = fieldPath(path)
    return options.strip && name.startsWith(`${options.strip}.`) ? name.slice(options.strip.length + 1) : name
  }
  for (const issue of result.error.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) fields[nameOf([...issue.path, key])] ??= 'is not a setting here'
    } else if (issue.path.length > 0 && nameOf(issue.path) !== options.strip) {
      fields[nameOf(issue.path)] ??= issue.message
    } else {
      problems.push(isRecord(body) ? `${fieldPath(issue.path) || 'the body'} ${issue.message}`.trim() : 'The body must be a JSON object')
    }
  }
  throw new SettingsRefusedError({ fields, problems })
}

/**
 * Sorts the config's problems for the item at `prefix` (`calendars[1]`) into a
 * refusal: a problem about the item or something inside it is that body field's
 * (`calendars[1].rules[0].people[0]: ...` is `rules[0].people[0]`), and
 * `rename` may give a field another name. Every other problem is kept whole,
 * including the ones about other items.
 */
export function refusalFromProblems(problems: readonly string[], prefix: string, rename: Record<string, string> = {}): SettingsRefusal {
  const fields: Record<string, string> = {}
  const rest: string[] = []
  for (const problem of problems) {
    const split = problem.indexOf(': ')
    const path = split === -1 ? '' : problem.slice(0, split)
    if (path.startsWith(`${prefix}.`) && !path.includes(' ')) {
      const field = path.slice(prefix.length + 1)
      fields[rename[field] ?? field] ??= problem.slice(split + 2)
    } else {
      rest.push(problem)
    }
  }
  return { fields, problems: rest }
}

/** A name or alias for the check that none is shared, ignoring case. */
export interface Terms {
  /** `person "mum"`, as the config words it. */
  owner: string
  terms: string[]
}

/**
 * The names and aliases of `item` that another person or group already has,
 * by body path. Detection could not tell two of them apart. The config checks
 * this too, but reports it against whichever comes later in the file, so the
 * check is made here to report it against the item being written.
 */
export function sharedTerms(item: { name: string, aliases: readonly string[] }, others: readonly Terms[]): Record<string, string> {
  const owners = new Map<string, string>()
  for (const other of others) {
    for (const term of other.terms) owners.set(term.toLowerCase(), other.owner)
  }
  const fields: Record<string, string> = {}
  const check = (term: string, field: string) => {
    const owner = owners.get(term.toLowerCase())
    if (owner !== undefined) fields[field] = `"${term}" is already a name or alias of ${owner} (names and aliases must be unique, ignoring case, so events can be matched to one person or group)`
  }
  check(item.name, 'name')
  item.aliases.forEach((alias, index) => check(alias, `aliases[${index}]`))
  return fields
}
