import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseDocument } from 'yaml'
import type { ScalarTag } from 'yaml'
import type { $ZodIssue } from 'zod/v4/core'
import { createConfigSchema } from './schema'
import type { AppConfig } from './schema'
import type { Env } from './paths'

export interface LoadConfigOptions {
  /** The config file to read. */
  configFile: string
  /** Defaults to `secrets.yaml` next to the config file. */
  secretsFile?: string
  /** Defaults to `process.env`. Pass an object in tests. */
  env?: Env
}

/** Thrown for any problem with the config. `problems` has one entry per line of the message. */
export class ConfigError extends Error {
  declare readonly problems: string[]

  constructor(header: string, problems: string[]) {
    super([header, ...problems.map(problem => `  ${problem}`)].join('\n'))
    this.name = 'ConfigError'
    // Not enumerable, so a crash prints the message once instead of dumping the array too.
    Object.defineProperty(this, 'problems', { value: problems })
    // The stack frames point into the bundle and tell the reader nothing.
    this.stack = `${this.name}: ${this.message}`
  }
}

/** What `!secret name` becomes while the YAML is parsed, before `toRefs` makes it a plain `SecretRef`. */
class SecretTag {
  constructor(readonly name: string) {}
}

const secretTag: ScalarTag = {
  tag: '!secret',
  resolve(name, onError) {
    if (name.trim() === '') onError('!secret needs a secret name, for example: !secret family_ics_url')
    return new SecretTag(name.trim())
  },
}

export function secretEnvName(name: string): string {
  return `WALLCAL_SECRET_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
}

/**
 * In a config read from the YAML or kept in the database, where a secret goes:
 * `{ "$secret": "<name>" }` stands for the secret of that name (`!secret name`
 * in the YAML). Only an object with this one key is a reference.
 */
export const SECRET_KEY = '$secret'
export interface SecretRef { [SECRET_KEY]: string }

export function isSecretRef(value: unknown): value is SecretRef {
  return isRecord(value) && Object.keys(value).length === 1 && typeof value[SECRET_KEY] === 'string'
}

export const secretRef = (name: string): SecretRef => ({ [SECRET_KEY]: name })

/** Where a secret's value comes from, once its environment variable is not set: its value, or why there is none. */
export type SecretLookup = (name: string) => { value: string } | { missing: string }

/** What `readConfigFile` gives back: the YAML as plain data, with each `!secret` as a `SecretRef`, and the file's text. */
export interface ConfigFile {
  file: string
  raw: Record<string, unknown>
  text: string
}

/** Reads and parses config.yaml, without checking it against the schema. Throws `ConfigError` for a file that can't be read or isn't valid YAML. */
export function readConfigFile(configFile: string): ConfigFile {
  const file = resolve(configFile)
  const text = readText(file)
  if (text.error) {
    throw new ConfigError('Cannot load config', [
      text.missing
        ? `config file not found: ${file} (set WALLCAL_CONFIG_FILE to the file, or WALLCAL_CONFIG_DIR to the folder holding config.yaml)`
        : `cannot read config file ${file}: ${text.error}`,
    ])
  }

  return { file, raw: parseConfigText(text.content, file), text: text.content }
}

/** Parses the text of a config.yaml, without checking it against the schema: the YAML as plain data, with each `!secret` as a `SecretRef`. `file` names it in the problems. Throws `ConfigError`. */
export function parseConfigText(content: string, file: string): Record<string, unknown> {
  const document = parseDocument(content, { customTags: [secretTag] })
  const yamlProblems = [...document.errors, ...document.warnings]
  if (yamlProblems.length > 0) {
    throw new ConfigError(`Invalid config in ${file}`, yamlProblems.map(problem => describeYamlProblem(file, problem)))
  }
  const raw: unknown = document.toJS()
  if (raw === null || raw === undefined) throw new ConfigError(`Invalid config in ${file}`, ['config: the file is empty (it needs at least "people:" and "displays:")'])
  if (!isRecord(raw)) throw new ConfigError(`Invalid config in ${file}`, ['config: must be a mapping of settings, such as "people:" and "displays:"'])
  return toRefs(raw) as Record<string, unknown>
}

/** What `readSecretsFile` gives back. `secrets` is undefined when there is no file. */
export interface SecretsFile {
  file: string
  secrets: Record<string, string> | undefined
  /** The file's text, or undefined when there is none. */
  text: string | undefined
  /** Problems with the file itself: it can't be read, isn't YAML, or holds something other than names and text. */
  problems: string[]
}

/** Reads secrets.yaml. A missing file is not a problem here: only a secret that is needed and can't be found is. */
export function readSecretsFile(secretsFile: string): SecretsFile {
  const file = resolve(secretsFile)
  const problems: string[] = []
  const text = readText(file)
  if (text.error) {
    if (!text.missing) problems.push(`${file}: cannot read secrets file (${text.error})`)
    return { file, secrets: undefined, text: undefined, problems }
  }
  return { file, ...parseSecretsText(text.content, file), text: text.content }
}

/** Parses the text of a secrets.yaml: names to values, and the problems with it (`secrets` is undefined when it can't be read as such). */
export function parseSecretsText(content: string, file: string): { secrets: Record<string, string> | undefined, problems: string[] } {
  const problems: string[] = []
  // "failsafe" keeps every value as text, so a PIN like 0123 stays 0123.
  const document = parseDocument(content, { schema: 'failsafe' })
  const yamlProblems = [...document.errors, ...document.warnings]
  if (yamlProblems.length > 0) {
    for (const problem of yamlProblems) problems.push(describeYamlProblem(file, problem))
    return { secrets: undefined, problems }
  }
  const data: unknown = document.toJS()
  const secrets: Record<string, string> = {}
  if (data === null || data === undefined) return { secrets, problems }
  if (!isRecord(data)) {
    problems.push(`${file}: must be a mapping of secret names to values`)
    return { secrets: undefined, problems }
  }
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'string') secrets[key] = value
    else problems.push(`${file}: "${key}" must be a single text value`)
  }
  return { secrets, problems }
}

/** Looks a secret up in secrets.yaml, as read by `readSecretsFile`, saying why when it isn't there. */
export function secretsFileLookup(secrets: SecretsFile): SecretLookup {
  return (name) => {
    const value = secrets.secrets?.[name]
    if (value !== undefined && value !== '') return { value }
    const reason = secrets.text === undefined && secrets.problems.length === 0 ? 'file not found' : value === '' ? 'key is empty' : 'no such key'
    return { missing: `key "${name}" in ${secrets.file} (${reason})` }
  }
}

export interface ResolveConfigOptions {
  /** The folder relative paths in the config (a local photo folder, a `file:` calendar) are read from. */
  baseDir: string
  /** Where a secret is found when its environment variable is not set. */
  lookup: SecretLookup
  /** Defaults to `process.env`. Pass an object in tests. */
  env?: Env
  /** The first line of the error: what was being loaded. */
  header: string
  /** Problems found before this point (a broken secrets file), reported with the rest. */
  problems?: string[]
}

/**
 * Turns a config as written (the YAML's data, or the sections kept in the
 * database) into the config the app runs with: each `SecretRef` swapped for
 * its secret (`WALLCAL_SECRET_<NAME>` first, then `lookup`),
 * `WALLCAL_TIMEZONE` applied, checked against the schema with its defaults
 * filled in, and frozen. `raw` is not changed. Throws `ConfigError`, naming a
 * secret rather than showing its value.
 */
export function resolveConfig(raw: unknown, options: ResolveConfigOptions): AppConfig {
  const env = options.env ?? process.env
  const problems = [...options.problems ?? []]
  // Where a value came from, by config path, so errors can name a secret instead of showing it.
  const origins = new Map<string, string>()
  const secretValues = new Set<string>()
  const unresolved = new Set<string>()

  const data = mapRefs(raw, [], (ref, path) => {
    const where = formatPath(path)
    const name = ref[SECRET_KEY].trim()
    if (name === '') {
      problems.push(`${where}: !secret needs a secret name, for example: !secret family_ics_url`)
      unresolved.add(where)
      return undefined
    }
    const envName = secretEnvName(name)
    const fromEnv = env[envName]
    const found = set(fromEnv) ? { value: fromEnv } : options.lookup(name)
    if ('missing' in found) {
      problems.push(`${where}: secret "${name}" is not set. Looked for env var ${envName}, then ${found.missing}`)
      unresolved.add(where)
      return undefined
    }
    origins.set(where, `secret "${name}"`)
    secretValues.add(found.value)
    return found.value
  })

  // WALLCAL_TIMEZONE overrides `timezone`.
  if (set(env.WALLCAL_TIMEZONE) && isRecord(data)) {
    data.timezone = env.WALLCAL_TIMEZONE
    origins.set('timezone', 'env WALLCAL_TIMEZONE')
  }

  const result = createConfigSchema(options.baseDir).safeParse(data, { error: friendlyMessage })
  if (!result.success) {
    for (const issue of result.error.issues) {
      for (const problem of describeIssue(issue, origins, unresolved)) problems.push(problem)
    }
  }

  if (!result.success || problems.length > 0) {
    throw new ConfigError(options.header, problems.map(problem => scrub(problem, secretValues)))
  }
  return deepFreeze(result.data)
}

/** Loads config.yaml and its secrets.yaml, validates and freezes the config. Throws `ConfigError` if anything is wrong. */
export function loadConfig(options: LoadConfigOptions): AppConfig {
  const config = readConfigFile(options.configFile)
  const secrets = readSecretsFile(options.secretsFile ?? resolve(dirname(config.file), 'secrets.yaml'))
  return resolveConfig(config.raw, {
    baseDir: dirname(config.file),
    lookup: secretsFileLookup(secrets),
    env: options.env,
    header: `Invalid config in ${config.file}`,
    problems: secrets.problems,
  })
}

function set(value: string | undefined): value is string {
  return value !== undefined && value !== ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readText(file: string): { content: string, error?: undefined, missing?: undefined } | { content: string, error: string, missing: boolean } {
  try {
    return { content: readFileSync(file, 'utf8') }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown error'
    return { content: '', error: code, missing: code === 'ENOENT' }
  }
}

/** Only the first line of a YAML error: the rest is a snippet of the file, which could hold secrets. */
function describeYamlProblem(file: string, problem: { message: string, linePos?: [{ line: number, col: number }, ...unknown[]] }): string {
  const position = problem.linePos?.[0]
  const summary = problem.message.split('\n')[0]!.replace(/ at line \d+, column \d+:?$/, '')
  return `${file}${position ? `:${position.line}:${position.col}` : ''}: ${summary}`
}

/** A copy of the YAML's data with each `SecretTag` made a plain `SecretRef`, so it can be stored as JSON. */
function toRefs(node: unknown): unknown {
  if (node instanceof SecretTag) return secretRef(node.name)
  if (Array.isArray(node)) return node.map(toRefs)
  if (isRecord(node)) return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, toRefs(item)]))
  return node
}

/** A copy of `node` with each `SecretRef` replaced by whatever `resolve` returns (a value left undefined is dropped from an object, as a missing key). */
function mapRefs(node: unknown, path: (string | number)[], resolve: (ref: SecretRef, path: (string | number)[]) => string | undefined): unknown {
  if (isSecretRef(node)) return resolve(node, path)
  if (Array.isArray(node)) return node.map((item, index) => mapRefs(item, [...path, index], resolve))
  if (isRecord(node)) return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, mapRefs(item, [...path, key], resolve)]))
  return node
}

function formatPath(path: PropertyKey[]): string {
  if (path.length === 0) return 'config'
  return path.map((part, index) => typeof part === 'number' ? `[${part}]` : index === 0 ? String(part) : `.${String(part)}`).join('')
}

function friendlyMessage(issue: { code?: string, input?: unknown }): string | undefined {
  if (issue.code === 'invalid_type' && issue.input === undefined) return 'is required'
  return undefined
}

function describeIssue(issue: $ZodIssue, origins: Map<string, string>, unresolved: Set<string>): string[] {
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map(key => `${formatPath([...issue.path, key])}: unknown setting, check the spelling`)
  }
  const path = formatPath(issue.path)
  // The secret is already reported as missing; skip the follow-on errors.
  if ([...unresolved].some(item => isSameOrInside(path, item))) return []
  const origin = [...origins].find(([item]) => isSameOrInside(path, item))?.[1]
  return [`${path}: ${issue.message}${origin ? ` (value comes from ${origin})` : ''}`]
}

function isSameOrInside(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}.`) || path.startsWith(`${parent}[`)
}

/** Last line of defence: no secret value may appear in an error. */
function scrub(message: string, secretValues: Set<string>): string {
  let result = message
  for (const value of secretValues) {
    if (value.length >= 4) result = result.split(value).join('***')
  }
  return result
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const item of Object.values(value)) deepFreeze(item)
  }
  return value
}
