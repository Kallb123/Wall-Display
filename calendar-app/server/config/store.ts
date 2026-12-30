import { dirname } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import type { Db } from '../db/client'
import { configCopy, configSecrets, configSections, preferenceOverrides } from '../db/schema'
import type { EventBus } from '../events/bus'
import { writeOverrides } from '../settings/preferences'
import { readSavedPreferences } from '../settings/legacy'
import { ConfigError, readConfigFile, readSecretsFile, resolveConfig, secretsFileLookup } from './load'
import type { ConfigFile, SecretLookup, SecretsFile } from './load'
import type { Env } from './paths'
import type { AppConfig } from './schema'
import { changedSections, CONFIG_SECTIONS, hashText, isConfigSection, moveInlineSecrets, sameValue, secretNamesIn, sectionHashes, sectionsOf } from './stored'
import type { ConfigSection, RawConfig } from './stored'

// The config, kept in the database (issue 207). config.yaml is copied in once,
// on the first start with this version, with its secrets and the preferences
// saved on the settings page before; from then on the database is the config
// and the file is not read, except to say in the log that it has changed, and
// to copy parts of it again when WALLCAL_CONFIG_RECOPY asks for them.
//
// The store holds the config in force in memory. A write is checked as a whole
// config, as the YAML was, and only then saved, in one transaction, so a write
// that is refused changes nothing. Each write that changes something is
// announced on the bus as `config.updated`, with the sections it changed.

/** A write the config's rules refuse. Nothing was saved. `problems` has one entry per problem, each starting with where it is (`displays[0].theme: ...`). */
export class ConfigRefusedError extends Error {
  readonly problems: string[]

  constructor(problems: string[]) {
    super(`Config not saved: ${problems.join('; ')}`)
    this.name = 'ConfigRefusedError'
    this.problems = problems
  }
}

/** Where the stored config came from. */
export interface ConfigCopyInfo {
  sourceFile: string
  /** The folder relative paths in the config are read from: the one config.yaml was in. */
  baseDir: string
  copiedAt: Date
}

export interface ConfigStore {
  /** The config in force: checked, with its defaults filled in, secrets resolved, and frozen. A new object after each write that changed something, so call this where it is needed rather than holding on to it. */
  config: () => AppConfig
  /** The config as written, with `{ "$secret": name }` for each secret: a fresh copy, to change and hand to `write`. */
  raw: () => RawConfig
  /** The names of the secrets saved in the database. Never their values. */
  secretNames: () => string[]
  /** Where the config was copied from. */
  copy: () => ConfigCopyInfo
  /**
   * Saves `next` as the whole config, as written. A secret written straight
   * into a place that holds one (a token, a password, a key) is moved into the
   * secrets and replaced by a reference to it. `secrets` sets secrets by
   * name, or removes one with null. Secrets no section refers to any more are
   * removed. Throws `ConfigRefusedError` when the result is not a valid
   * config. Returns the sections that changed, in config order (a section
   * whose secret changed counts as changed).
   */
  write: (next: RawConfig, options?: { secrets?: Record<string, string | null> }) => ConfigSection[]
}

export interface ConfigStoreOptions {
  db: Db
  bus: Pick<EventBus, 'emit'>
  /** Defaults to `process.env`. `WALLCAL_SECRET_<NAME>` overrides a saved secret, and `WALLCAL_TIMEZONE` the time zone, as with the YAML. */
  env?: Env
}

function secretLookup(secrets: ReadonlyMap<string, string>): SecretLookup {
  return (name) => {
    const value = secrets.get(name)
    return value !== undefined && value !== '' ? { value } : { missing: `a secret "${name}" saved in the database (there is none)` }
  }
}

/** Opens the config the database holds. Throws `Error` when it holds none yet (see `startConfigStore`), and `ConfigError` when what it holds is not a valid config. */
export function openConfigStore({ db, bus, env = process.env }: ConfigStoreOptions): ConfigStore {
  const copyRow = db.select().from(configCopy).where(eq(configCopy.id, 1)).get()
  if (!copyRow) throw new Error('The database holds no config yet')
  const copy: ConfigCopyInfo = { sourceFile: copyRow.sourceFile, baseDir: copyRow.baseDir, copiedAt: copyRow.copiedAt }

  let raw: RawConfig = {}
  for (const row of db.select().from(configSections).all()) {
    // A section this version doesn't know (from a newer one) is kept, for the schema to name.
    (raw as Record<string, unknown>)[row.key] = row.value
  }
  raw = Object.fromEntries([...CONFIG_SECTIONS.filter(key => key in raw), ...Object.keys(raw).filter(key => !isConfigSection(key))].map(key => [key, (raw as Record<string, unknown>)[key]])) as RawConfig
  let secrets = new Map(db.select().from(configSecrets).all().map(row => [row.name, row.value]))

  const resolve = (next: RawConfig, nextSecrets: ReadonlyMap<string, string>, header: string) =>
    resolveConfig(next, { baseDir: copy.baseDir, lookup: secretLookup(nextSecrets), env, header })

  let config = resolve(raw, secrets, `Invalid config in the database (copied from ${copy.sourceFile} on ${copy.copiedAt.toISOString()})`)

  return {
    config: () => config,
    raw: () => structuredClone(raw),
    secretNames: () => [...secrets.keys()].sort(),
    copy: () => ({ ...copy }),

    write(next, options = {}) {
      let sections: RawConfig
      try {
        sections = sectionsOf(next as Record<string, unknown>)
      } catch (error) {
        throw new ConfigRefusedError([error instanceof Error ? error.message : String(error)])
      }
      const moved = moveInlineSecrets(sections)

      const nextSecrets = new Map(secrets)
      for (const [name, value] of Object.entries(moved.secrets)) nextSecrets.set(name, value)
      for (const [name, value] of Object.entries(options.secrets ?? {})) {
        if (value === null) nextSecrets.delete(name)
        else nextSecrets.set(name, value)
      }
      const used = secretNamesIn(moved.raw)
      for (const name of nextSecrets.keys()) {
        if (!used.has(name)) nextSecrets.delete(name)
      }

      let nextConfig: AppConfig
      try {
        nextConfig = resolve(moved.raw, nextSecrets, 'The config was not saved')
      } catch (error) {
        if (error instanceof ConfigError) throw new ConfigRefusedError(error.problems)
        throw error
      }

      const changedSecrets = new Set([...new Set([...secrets.keys(), ...nextSecrets.keys()])].filter(name => secrets.get(name) !== nextSecrets.get(name)))
      const changed = CONFIG_SECTIONS.filter(key =>
        !sameValue(raw[key], moved.raw[key])
        || [...secretNamesIn(moved.raw[key])].some(name => changedSecrets.has(name)))
      const rewrite = changedSections(raw, moved.raw)
      if (changed.length === 0 && changedSecrets.size === 0) return []

      const now = new Date()
      db.transaction((tx) => {
        for (const key of rewrite) {
          const value = moved.raw[key]
          if (value === undefined) {
            tx.delete(configSections).where(eq(configSections.key, key)).run()
          } else {
            tx.insert(configSections).values({ key, value, updatedAt: now })
              .onConflictDoUpdate({ target: configSections.key, set: { value, updatedAt: now } }).run()
          }
        }
        const gone = [...changedSecrets].filter(name => !nextSecrets.has(name))
        if (gone.length > 0) tx.delete(configSecrets).where(inArray(configSecrets.name, gone)).run()
        for (const name of changedSecrets) {
          const value = nextSecrets.get(name)
          if (value === undefined) continue
          tx.insert(configSecrets).values({ name, value, updatedAt: now })
            .onConflictDoUpdate({ target: configSecrets.name, set: { value, updatedAt: now } }).run()
        }
      })

      raw = moved.raw
      secrets = nextSecrets
      config = nextConfig
      if (changed.length > 0) bus.emit('config.updated', { sections: changed })
      return changed
    },
  }
}

// Starting up -----------------------------------------------------------------

export interface StartConfigStoreOptions extends ConfigStoreOptions {
  /** config.yaml: copied in on the first start, and looked at for changes after that. */
  configFile: string
  secretsFile: string
  log?: Pick<Console, 'info' | 'warn' | 'error'>
}

/** The sections named in `WALLCAL_CONFIG_RECOPY` (a comma-separated list, or `all`), and whether secrets.yaml is asked for too. */
export function parseRecopy(value: string | undefined, log: Pick<Console, 'warn'> = console): { sections: Set<ConfigSection>, secrets: boolean } {
  const sections = new Set<ConfigSection>()
  let secrets = false
  for (const word of (value ?? '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean)) {
    if (word === 'all') {
      CONFIG_SECTIONS.forEach(key => sections.add(key))
      secrets = true
    } else if (word === 'secrets') {
      secrets = true
    } else if (isConfigSection(word)) {
      sections.add(word)
    } else {
      log.warn(`[config] WALLCAL_CONFIG_RECOPY: "${word}" is not a part of the config (the parts are ${CONFIG_SECTIONS.join(', ')}, secrets and all)`)
    }
  }
  return { sections, secrets }
}

/**
 * Opens the config store at boot. On the first start (the database holds no
 * config yet) config.yaml and its secrets are checked as before, and copied
 * in, with the preferences saved on the settings page folded in. After that
 * the database's config is used. If config.yaml has changed since it was
 * copied, the log says which parts, and those named in
 * `WALLCAL_CONFIG_RECOPY` are copied again. Throws `ConfigError` when there
 * is no valid config to start with.
 */
export function startConfigStore(options: StartConfigStoreOptions): ConfigStore {
  const { db, env = process.env, log = console } = options
  const hasCopy = db.select({ id: configCopy.id }).from(configCopy).where(eq(configCopy.id, 1)).get() !== undefined
  if (!hasCopy) {
    copyFromYaml(options)
    return openConfigStore(options)
  }
  const store = openConfigStore(options)
  followYaml(store, options, parseRecopy(env.WALLCAL_CONFIG_RECOPY, log))
  return store
}

/** The secrets `raw` refers to, from secrets.yaml. A secret that is only in the environment is left there. */
function secretsFrom(raw: RawConfig, file: SecretsFile): Record<string, string> {
  const found: Record<string, string> = {}
  for (const name of secretNamesIn(raw)) {
    const value = file.secrets?.[name]
    if (value !== undefined && value !== '') found[name] = value
  }
  return found
}

function copyFromYaml({ db, env = process.env, configFile, secretsFile, log = console }: StartConfigStoreOptions): void {
  let yaml: ConfigFile
  try {
    yaml = readConfigFile(configFile)
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new ConfigError(error.message.split('\n')[0]!, [...error.problems, 'the database holds no config yet, so config.yaml is needed for the first start: it is copied into the database then, and edited from the settings page after'])
    }
    throw error
  }
  const secrets = readSecretsFile(secretsFile)
  const baseDir = dirname(yaml.file)
  // Checked as it always was, so a broken file stops the first start with the same messages.
  const yamlConfig = resolveConfig(yaml.raw, { baseDir, lookup: secretsFileLookup(secrets), env, header: `Invalid config in ${yaml.file}`, problems: secrets.problems })

  const written = sectionsOf(yaml.raw)
  let raw = written
  const saved = db.select().from(preferenceOverrides).all()
  if (saved.length > 0) {
    const folded = structuredClone(written) as Record<string, unknown>
    writeOverrides(folded, readSavedPreferences(saved, yamlConfig, log))
    try {
      resolveConfig(folded, { baseDir, lookup: secretsFileLookup(secrets), env, header: 'The saved preferences do not fit the config' })
      raw = folded as RawConfig
    } catch (error) {
      log.warn(`[config] the preferences saved on the settings page were left out of the copy, as they don't fit config.yaml: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const moved = moveInlineSecrets(raw)
  const storedSecrets = { ...secretsFrom(moved.raw, secrets), ...moved.secrets }
  const now = new Date()
  db.transaction((tx) => {
    for (const [key, value] of Object.entries(moved.raw)) {
      tx.insert(configSections).values({ key, value, updatedAt: now }).run()
    }
    for (const [name, value] of Object.entries(storedSecrets)) {
      tx.insert(configSecrets).values({ name, value, updatedAt: now }).run()
    }
    tx.insert(configCopy).values({
      id: 1,
      sourceFile: yaml.file,
      baseDir,
      sectionHashes: sectionHashes(written),
      secretsHash: secrets.text === undefined ? null : hashText(secrets.text),
      copiedAt: now,
      updatedAt: now,
    }).run()
  })
  const fromEnv = [...secretNamesIn(moved.raw)].filter(name => !(name in storedSecrets))
  log.info(`[config] copied ${yaml.file} into the database: ${Object.keys(moved.raw).length} parts and ${Object.keys(storedSecrets).length} secrets${saved.length > 0 ? ', with the preferences saved on the settings page' : ''}. From now on the config is the database's, and the file is not read.${fromEnv.length > 0 ? ` The secrets ${fromEnv.join(', ')} were not copied, as they come from the environment: keep setting them there.` : ''}`)
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** config.yaml as it is now, or null, with a line in the log, when it can't be read. */
function readChangedYaml(configFile: string, log: Pick<Console, 'warn'>): { file: string, written: RawConfig } | null {
  let file = configFile
  try {
    const yaml = readConfigFile(configFile)
    file = yaml.file
    return { file, written: sectionsOf(yaml.raw) }
  } catch (error) {
    // No file is fine: the database has the config. A broken one is worth a line, as someone may be editing it.
    const isMissing = error instanceof ConfigError && error.message.startsWith('Cannot load config')
    if (!isMissing) log.warn(`[config] ${file} was not read: ${errorText(error)}`)
    return null
  }
}

/** `into` with the sections `keys` as `from` has them: replaced, or removed when it has none. */
function withSections<T>(into: Record<string, T>, from: Record<string, T>, keys: readonly ConfigSection[]): Record<string, T> {
  const next = { ...into }
  for (const key of keys) {
    const value = from[key]
    if (value === undefined) Reflect.deleteProperty(next, key)
    else next[key] = value
  }
  return next
}

/** Compares config.yaml with what was copied from it, and copies again the parts `recopy` names. */
function followYaml(store: ConfigStore, { db, configFile, secretsFile, log = console }: StartConfigStoreOptions, recopy: { sections: Set<ConfigSection>, secrets: boolean }): void {
  const yaml = readChangedYaml(configFile, log)
  if (!yaml) return
  const { file, written } = yaml

  const copyRow = db.select().from(configCopy).where(eq(configCopy.id, 1)).get()!
  const hashes = sectionHashes(written)
  const secretsNow = readSecretsFile(secretsFile)
  const secretsHash = secretsNow.text === undefined ? null : hashText(secretsNow.text)

  const changed: (ConfigSection | 'secrets')[] = CONFIG_SECTIONS.filter(key => hashes[key] !== copyRow.sectionHashes[key])
  if (secretsHash !== copyRow.secretsHash) changed.push('secrets')
  const isAskedFor = (part: ConfigSection | 'secrets') => part === 'secrets' ? recopy.secrets : recopy.sections.has(part)
  const toCopy = changed.filter(isAskedFor)
  const notCopied = changed.filter(part => !isAskedFor(part))

  if (notCopied.length > 0) {
    log.warn(`[config] ${file} has changed since it was copied into the database (${notCopied.join(', ')}). The config in use is the database's, and the file is not read. To copy ${notCopied.length === 1 ? 'that part' : 'those parts'} of it again, replacing what the database has, start the app with WALLCAL_CONFIG_RECOPY=${notCopied.join(',')}`)
  }
  if (toCopy.length === 0) return

  const sections = toCopy.filter(part => part !== 'secrets')
  const copySecrets = toCopy.includes('secrets')
  const next = withSections<unknown>(store.raw(), written, sections) as RawConfig
  // The secrets of the parts copied, or of the whole config when secrets.yaml is copied too.
  const secrets = secretsFrom(copySecrets ? next : withSections<unknown>({}, written, sections) as RawConfig, secretsNow)
  try {
    store.write(next, { secrets })
  } catch (error) {
    const problems = error instanceof ConfigRefusedError ? error.problems : [errorText(error)]
    log.error(`[config] ${toCopy.join(', ')} could not be copied again from ${file}, so the database's config is unchanged:\n${problems.map(problem => `  ${problem}`).join('\n')}`)
    return
  }
  db.update(configCopy).set({
    sectionHashes: withSections(copyRow.sectionHashes, hashes, sections),
    ...(copySecrets ? { secretsHash } : {}),
    updatedAt: new Date(),
  }).where(eq(configCopy.id, 1)).run()
  log.info(`[config] copied ${toCopy.join(', ')} again from ${file}, replacing what the database had (WALLCAL_CONFIG_RECOPY)`)
}
