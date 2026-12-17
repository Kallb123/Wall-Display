import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { stringify } from 'yaml'
import { ConfigError } from '../../../server/config/load'
import { createConfigSchema } from '../../../server/config/schema'
import { ConfigRefusedError, openConfigStore, parseRecopy, startConfigStore } from '../../../server/config/store'
import { changedSections, CONFIG_SECTIONS, moveInlineSecrets, secretNamesIn, sectionHashes, sectionsOf, stableJson } from '../../../server/config/stored'
import { configCopy, configSecrets, configSections, preferenceOverrides } from '../../../server/db/schema'
import type { Db } from '../../../server/db/client'
import { createEventBus } from '../../../server/events/bus'
import type { BusEvents } from '../../../server/events/bus'
import { migratedMemoryDb } from '../db/helpers'
import { minimalConfig, writeConfig } from './helpers'
import { storeWith } from './storeHelpers'

const secretsOf = (db: Db) => Object.fromEntries(db.select().from(configSecrets).all().map(row => [row.name, row.value]))
const sectionOf = (db: Db, key: string) => db.select().from(configSections).all().find(row => row.key === key)?.value
const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })
const lines = (mock: ReturnType<typeof vi.fn>) => mock.mock.calls.map(call => String(call[0]))

describe('the config as stored', () => {
  it('names every top-level key of the schema, in order', () => {
    expect([...CONFIG_SECTIONS].sort()).toEqual(Object.keys(createConfigSchema('/').shape).sort())
  })

  it('splits a config into its sections in config order, and refuses a key that is not one', () => {
    expect(Object.keys(sectionsOf({ displays: [], timezone: 'UTC', people: [], photos: undefined }))).toEqual(['timezone', 'people', 'displays'])
    expect(() => sectionsOf({ peeple: [] })).toThrow(/"peeple" is not a part of the config/)
  })

  it('writes the same JSON for the same data whatever order its keys are in', () => {
    expect(stableJson({ b: 1, a: { d: [1, { f: 2, e: 3 }], c: null } })).toBe(stableJson({ a: { c: null, d: [1, { e: 3, f: 2 }] }, b: 1 }))
    expect(sectionHashes({ timezone: 'UTC' }).timezone).toMatch(/^[0-9a-f]{64}$/)
  })

  it('says which sections changed, were added or were removed', () => {
    expect(changedSections({ timezone: 'UTC', people: [1], sync: {} }, { people: [1], sync: { months_back: 2 }, button: {} })).toEqual(['timezone', 'button', 'sync'])
  })

  it('moves each secret written into the config into the secrets, by where it was', () => {
    const raw = {
      ...minimalConfig(),
      calendars: [
        { id: 'family', person: 'mum', source: { type: 'ics', url: 'https://example.com/private.ics' } },
        { id: 'work', person: 'mum', source: { type: 'ics', url: { $secret: 'work_url' } } },
        { id: 'bins', person: 'mum', source: { type: 'homeassistant', entity_id: 'calendar.bins' } },
      ],
      homeassistant: { url: 'http://ha.local:8123', token: 'abc' },
      mqtt: { url: 'mqtt://broker', username: 'wall', password: 'pw' },
      remote: { pin: '1234' },
      photos: { immich: { url: 'http://immich', api_key: 'key' }, unsplash: { access_key: 'ukey' }, google: { client_id: 'x', client_secret: 'gs' } },
    }
    const before = structuredClone(raw)

    const moved = moveInlineSecrets(raw)

    expect(moved.secrets).toEqual({
      homeassistant_token: 'abc',
      mqtt_password: 'pw',
      remote_pin: '1234',
      calendar_family_url: 'https://example.com/private.ics',
      immich_api_key: 'key',
      unsplash_access_key: 'ukey',
      google_client_secret: 'gs',
    })
    expect(moved.raw.homeassistant).toEqual({ url: 'http://ha.local:8123', token: { $secret: 'homeassistant_token' } })
    expect((moved.raw.calendars as { source: unknown }[]).map(calendar => calendar.source)).toEqual([
      { type: 'ics', url: { $secret: 'calendar_family_url' } },
      { type: 'ics', url: { $secret: 'work_url' } },
      { type: 'homeassistant', entity_id: 'calendar.bins' },
    ])
    expect(raw).toEqual(before)
    expect([...secretNamesIn(moved.raw)].sort()).toEqual([...Object.keys(moved.secrets), 'work_url'].sort())
  })

  it('gives a moved secret a name of its own when the config already uses that name', () => {
    const moved = moveInlineSecrets({ remote: { pin: '1234' }, homeassistant: { url: 'http://ha', token: { $secret: 'remote_pin' } } })

    expect(moved.secrets).toEqual({ remote_pin_2: '1234' })
  })
})

describe('the config store', () => {
  it('opens the stored config, with defaults filled in and secrets swapped in', () => {
    const raw = { ...minimalConfig(), homeassistant: { url: 'http://ha.local:8123', token: { $secret: 'ha' } } }
    const { store } = storeWith(raw, { ha: 'from-db' })

    expect(store.config().homeassistant!.token).toBe('from-db')
    expect(store.config().calendars[0]!.source).toMatchObject({ url: 'https://example.com/family.ics' })
    expect(store.config().timezone).toBe('Europe/London')
    expect(Object.isFrozen(store.config())).toBe(true)
    expect(store.raw()).toEqual({ ...raw, calendars: [{ ...raw.calendars[0], source: { type: 'ics', url: { $secret: 'calendar_family_url' } } }] })
    expect(store.secretNames()).toEqual(['calendar_family_url', 'ha'])
    expect(store.copy()).toMatchObject({ sourceFile: '/etc/wallcal/config.yaml', baseDir: '/etc/wallcal' })
  })

  it('lets WALLCAL_SECRET_<NAME> and WALLCAL_TIMEZONE win over what is stored', () => {
    const raw = { ...minimalConfig(), homeassistant: { url: 'http://ha.local:8123', token: { $secret: 'ha' } } }

    const { store } = storeWith(raw, { ha: 'from-db' }, { WALLCAL_SECRET_HA: 'from-env', WALLCAL_TIMEZONE: 'Europe/Paris' })

    expect(store.config().homeassistant!.token).toBe('from-env')
    expect(store.config().timezone).toBe('Europe/Paris')
    expect(store.raw()).not.toHaveProperty('timezone')
  })

  it('reads relative paths from the folder config.yaml was in', () => {
    const { store } = storeWith({ ...minimalConfig(), photos: { local: { path: 'pictures' } } })

    expect(store.config().photos!.local!.path).toBe('/etc/wallcal/pictures')
  })

  it('refuses to open a stored config that is not valid, naming the database and the secret it lacks', () => {
    const handle = migratedMemoryDb()
    const context = storeWith(minimalConfig())
    context.db.update(configSections).set({ value: [{ id: 'hallway', name: 'Hallway', theme: 'purple' }] }).run()

    expect(() => context.open()).toThrow(ConfigError)
    expect(() => context.open()).toThrow(/Invalid config in the database \(copied from \/etc\/wallcal\/config\.yaml/)
    expect(() => openConfigStore({ db: handle.db, bus: createEventBus() })).toThrow(/holds no config yet/)

    const missing = storeWith(minimalConfig())
    missing.db.insert(configSections).values({ key: 'homeassistant', value: { url: 'http://ha', token: { $secret: 'gone' } } }).run()
    expect(() => missing.open()).toThrow(/secret "gone" is not set\. Looked for env var WALLCAL_SECRET_GONE, then a secret "gone" saved in the database/)
  })

  it('writes a change, puts it in force and names the sections it changed', () => {
    const { store, configEvents, db, open } = storeWith(minimalConfig())
    const next = store.raw()
    next.timezone = 'Europe/Dublin'
    next.sync = { months_back: 3 }

    expect(store.write(next)).toEqual(['timezone', 'sync'])

    expect(store.config().timezone).toBe('Europe/Dublin')
    expect(store.config().sync).toEqual({ months_back: 3, months_ahead: 12 })
    expect(configEvents).toEqual([{ sections: ['timezone', 'sync'] }])
    expect(sectionOf(db, 'sync')).toEqual({ months_back: 3 })
    expect(open().config().timezone).toBe('Europe/Dublin')
  })

  it('removes a section that is left out', () => {
    const { store, db } = storeWith({ ...minimalConfig(), sync: { months_back: 3 } })
    const { sync: _sync, ...next } = store.raw()

    expect(store.write(next)).toEqual(['sync'])
    expect(sectionOf(db, 'sync')).toBeUndefined()
    expect(store.config().sync.months_back).toBe(12)
  })

  it('refuses a config that is not valid, naming each problem, and changes nothing', () => {
    const { store, configEvents, db } = storeWith(minimalConfig())
    const next = store.raw()
    next.displays = [{ id: 'hallway', name: 'Hallway', theme: 'purple' }]
    next.sync = { months_back: -1 }

    let error: unknown
    try {
      store.write(next)
    } catch (caught) {
      error = caught
    }

    expect(error).toBeInstanceOf(ConfigRefusedError)
    expect((error as ConfigRefusedError).problems).toEqual([expect.stringMatching(/^displays\[0\]\.theme: /), expect.stringMatching(/^sync\.months_back: /)])
    expect(store.config().displays[0]!.theme).toBe('light')
    expect(sectionOf(db, 'displays')).toEqual(minimalConfig().displays)
    expect(configEvents).toEqual([])
    expect(() => store.write({ ...store.raw(), peeple: [] } as never)).toThrow(ConfigRefusedError)
  })

  it('changes nothing for a write that is the same config', () => {
    const { store, configEvents } = storeWith(minimalConfig())

    expect(store.write(store.raw())).toEqual([])
    expect(configEvents).toEqual([])
  })

  it('moves a secret written straight in into the secrets, and never stores it in a section', () => {
    const { store, db } = storeWith(minimalConfig())

    store.write({ ...store.raw(), homeassistant: { url: 'http://ha.local:8123', token: 'abc' } })

    expect(sectionOf(db, 'homeassistant')).toEqual({ url: 'http://ha.local:8123', token: { $secret: 'homeassistant_token' } })
    expect(secretsOf(db)).toEqual({ calendar_family_url: 'https://example.com/family.ics', homeassistant_token: 'abc' })
    expect(store.config().homeassistant!.token).toBe('abc')
    expect(JSON.stringify(store.raw())).not.toContain('abc')
  })

  it('sets a secret by name, counting the sections that use it as changed, and drops secrets nothing uses', () => {
    const raw = { ...minimalConfig(), homeassistant: { url: 'http://ha', token: { $secret: 'ha' } } }
    const { store, db, configEvents } = storeWith(raw, { ha: 'old', unused: 'x' })

    expect(store.write(store.raw(), { secrets: { ha: 'new' } })).toEqual(['homeassistant'])
    expect(store.config().homeassistant!.token).toBe('new')
    expect(secretsOf(db)).toEqual({ calendar_family_url: 'https://example.com/family.ics', ha: 'new' })
    expect(configEvents).toEqual([{ sections: ['homeassistant'] }])

    expect(() => store.write(store.raw(), { secrets: { ha: null } })).toThrow(/secret "ha" is not set/)
    expect(secretsOf(db)).toEqual({ calendar_family_url: 'https://example.com/family.ics', ha: 'new' })
  })
})

describe('starting the config store', () => {
  async function start(options: { config: Record<string, unknown> | string, secrets?: string, env?: Record<string, string | undefined>, db?: Db, before?: (db: Db) => void }) {
    const { dir, configFile } = await writeConfig({ config: options.config, secrets: options.secrets })
    const db = options.db ?? migratedMemoryDb().db
    options.before?.(db)
    const bus = createEventBus()
    const configEvents: BusEvents['config.updated'][] = []
    bus.on('config.updated', payload => configEvents.push(payload))
    const logged = log()
    const run = (env = options.env ?? {}) => startConfigStore({ db, bus, env, configFile, secretsFile: join(dir, 'secrets.yaml'), log: logged })
    return { dir, configFile, db, bus, configEvents, log: logged, run }
  }

  const withSecrets = () => ({
    ...minimalConfig(),
    calendars: [{ id: 'family', person: 'mum', source: { type: 'ics', url: '!SECRET family_url' } }],
    homeassistant: { url: 'http://ha.local:8123', token: 'inline-token' },
    remote: { pin: '!SECRET pin' },
  })
  // `stringify` quotes a `!secret` tag, so the tag is put in by hand.
  const yamlOf = (config: Record<string, unknown>) => stringify(config).replaceAll(/["']?!SECRET (\w+)["']?/g, '!secret $1')

  it('copies config.yaml in on the first start, with its secrets out of the sections', async () => {
    const context = await start({ config: yamlOf(withSecrets()), secrets: 'family_url: https://example.com/f.ics\npin: "0123"\nnot_used: x\n' })

    const store = context.run()

    expect(store.config().calendars[0]!.source).toMatchObject({ url: 'https://example.com/f.ics' })
    expect(store.config().homeassistant!.token).toBe('inline-token')
    expect(store.config().remote!.pin).toBe('0123')
    expect(secretsOf(context.db)).toEqual({ family_url: 'https://example.com/f.ics', pin: '0123', homeassistant_token: 'inline-token' })
    expect(sectionOf(context.db, 'homeassistant')).toEqual({ url: 'http://ha.local:8123', token: { $secret: 'homeassistant_token' } })
    expect(context.db.select().from(configCopy).get()).toMatchObject({ sourceFile: context.configFile, baseDir: context.dir })
    expect(lines(context.log.info)).toEqual([expect.stringContaining(`copied ${context.configFile} into the database: 5 parts and 3 secrets`)])
    expect(context.configEvents).toEqual([])
  })

  it('leaves a secret that only the environment has in the environment', async () => {
    const context = await start({ config: yamlOf(withSecrets()), secrets: 'family_url: https://example.com/f.ics\n', env: { WALLCAL_SECRET_PIN: '9876' } })

    expect(context.run().config().remote!.pin).toBe('9876')
    expect(secretsOf(context.db)).not.toHaveProperty('pin')
    expect(lines(context.log.info)[0]).toContain('The secrets pin were not copied, as they come from the environment')
  })

  it('stops the first start on a config.yaml that is not valid, as before, and stores nothing', async () => {
    const context = await start({ config: { ...minimalConfig(), displays: [] } })

    expect(() => context.run()).toThrow(/Invalid config in .*config\.yaml[\s\S]*displays: at least one display is required/)
    expect(context.db.select().from(configSections).all()).toEqual([])
    expect(context.db.select().from(configCopy).all()).toEqual([])
  })

  it('needs config.yaml for the first start, and says why', async () => {
    const context = await start({ config: minimalConfig() })
    await rm(context.configFile)

    expect(() => context.run()).toThrow(/config file not found[\s\S]*the database holds no config yet/)
  })

  it('folds the preferences saved before into the copy, leaving out what no longer fits', async () => {
    const context = await start({
      config: { ...minimalConfig(), displays: [{ id: 'hallway', name: 'Hallway', month_style: 'classic' }], photos: { interval_seconds: 30 } },
      before: (db) => {
        db.insert(preferenceOverrides).values({ scope: 'display:hallway', values: { theme: 'dark', night_text: 'next_alarm', styles: { week: 'classic' } } }).run()
        db.insert(preferenceOverrides).values({ scope: 'display:garage', values: { theme: 'dark' } }).run()
        db.insert(preferenceOverrides).values({ scope: 'shared', values: { photo_interval_seconds: 20, off_after_minutes: 4 } }).run()
        db.insert(preferenceOverrides).values({ scope: 'person:theo', values: { colour: '#4F9D96', initial: 'TT' } }).run()
      },
    })

    const store = context.run()

    expect(store.config().displays[0]).toMatchObject({ theme: 'dark', night_text: 'none', styles: { week: 'classic' } })
    expect(sectionOf(context.db, 'displays')).toEqual([{ id: 'hallway', name: 'Hallway', theme: 'dark', styles: { week: 'classic' } }])
    expect(store.config().photos!.interval_seconds).toBe(20)
    expect(store.config().policies.auto_presence.off_after_minutes).toBe(4)
    expect(store.config().people[1]).toMatchObject({ colour: '#4F9D96', initial: 'T' })
    expect(lines(context.log.warn)).toEqual([
      expect.stringContaining('ignoring the saved night_text of display:hallway'),
      expect.stringContaining('ignoring the saved initial of person:theo'),
    ])
    expect(lines(context.log.info)[0]).toContain('with the preferences saved on the settings page')
    // Left for an older version of the app, which would still read them.
    expect(context.db.select().from(preferenceOverrides).all()).toHaveLength(4)
  })

  it('uses the database\'s config after the first start, with or without the file', async () => {
    const context = await start({ config: minimalConfig() })
    const first = context.run()
    const next = first.raw()
    next.timezone = 'Europe/Dublin'
    first.write(next)
    await rm(context.configFile)

    const again = context.run()

    expect(again.config().timezone).toBe('Europe/Dublin')
    expect(context.log.warn).not.toHaveBeenCalled()
  })

  it('says which parts of config.yaml changed since the copy, and how to copy them again, without reading them', async () => {
    const context = await start({ config: minimalConfig() })
    context.run()
    await writeFile(context.configFile, stringify({ ...minimalConfig(), timezone: 'Asia/Tokyo', sync: { months_back: 1 } }))
    await writeFile(join(context.dir, 'secrets.yaml'), 'new: secret\n')

    const store = context.run()

    expect(store.config().timezone).toBe('Europe/London')
    expect(lines(context.log.warn)).toEqual([expect.stringMatching(/config\.yaml has changed since it was copied into the database \(timezone, sync, secrets\)\. .*WALLCAL_CONFIG_RECOPY=timezone,sync,secrets$/)])
  })

  it('does not count a change to the order of keys in the file', async () => {
    const context = await start({ config: minimalConfig() })
    context.run()
    const reordered = Object.fromEntries(Object.entries(minimalConfig()).reverse().map(([key, value]) => [key, Array.isArray(value) ? value.map((item: object) => Object.fromEntries(Object.entries(item).reverse())) : value]))
    await writeFile(context.configFile, stringify(reordered))

    context.run()

    expect(context.log.warn).not.toHaveBeenCalled()
  })

  it('copies the parts WALLCAL_CONFIG_RECOPY names again, once they have changed in the file, and then stops warning', async () => {
    const context = await start({ config: minimalConfig() })
    const first = context.run()
    first.write({ ...first.raw(), sync: { months_ahead: 2 } })
    await writeFile(context.configFile, stringify({ ...minimalConfig(), timezone: 'Asia/Tokyo', calendars: [] }))
    context.configEvents.length = 0

    const store = context.run({ WALLCAL_CONFIG_RECOPY: 'calendars' })

    expect(store.config().calendars).toEqual([])
    expect(store.config().timezone).toBe('Europe/London')
    // What was changed on the settings page and not in the file stays.
    expect(store.config().sync.months_ahead).toBe(2)
    expect(context.configEvents).toEqual([{ sections: ['calendars'] }])
    expect(lines(context.log.info).at(-1)).toContain('copied calendars again from')
    expect(lines(context.log.warn).at(-1)).toMatch(/\(timezone\)/)

    // Left set, it copies nothing more until the file changes again.
    context.log.info.mockClear()
    context.log.warn.mockClear()
    context.run({ WALLCAL_CONFIG_RECOPY: 'calendars,timezone' })
    expect(context.run({ WALLCAL_CONFIG_RECOPY: 'calendars,timezone' }).config().timezone).toBe('Asia/Tokyo')
    context.log.warn.mockClear()
    context.run({ WALLCAL_CONFIG_RECOPY: 'calendars,timezone' })
    expect(context.log.warn).not.toHaveBeenCalled()
  })

  it('copies secrets.yaml again for "secrets", and every part for "all"', async () => {
    const config = { ...minimalConfig(), homeassistant: { url: 'http://ha', token: '!SECRET ha' } }
    const context = await start({ config: yamlOf(config), secrets: 'ha: one\n' })
    context.run()
    await writeFile(join(context.dir, 'secrets.yaml'), 'ha: two\n')

    expect(context.run({ WALLCAL_CONFIG_RECOPY: 'secrets' }).config().homeassistant!.token).toBe('two')

    await writeFile(context.configFile, yamlOf({ ...config, timezone: 'Asia/Tokyo' }))
    await writeFile(join(context.dir, 'secrets.yaml'), 'ha: three\n')
    const store = context.run({ WALLCAL_CONFIG_RECOPY: 'all' })
    expect(store.config()).toMatchObject({ timezone: 'Asia/Tokyo', homeassistant: { token: 'three' } })
  })

  it('keeps the database\'s config when what it is asked to copy again is not valid', async () => {
    const context = await start({ config: minimalConfig() })
    context.run()
    await writeFile(context.configFile, stringify({ ...minimalConfig(), calendars: [{ id: 'x', person: 'nobody', source: { type: 'ics', url: 'https://e.com/a.ics' } }] }))

    const store = context.run({ WALLCAL_CONFIG_RECOPY: 'calendars' })

    expect(store.config().calendars.map(calendar => calendar.id)).toEqual(['family'])
    expect(lines(context.log.error)).toEqual([expect.stringMatching(/calendars could not be copied again from .*config\.yaml, so the database's config is unchanged:\n {2}calendars\[0\]\.person: /)])
  })

  it('reads WALLCAL_CONFIG_RECOPY, naming what it does not know', () => {
    const logged = log()

    expect(parseRecopy(' Calendars, photos ,secrets', logged)).toEqual({ sections: new Set(['calendars', 'photos']), secrets: true })
    expect(parseRecopy('all', logged)).toEqual({ sections: new Set(CONFIG_SECTIONS), secrets: true })
    expect(parseRecopy(undefined, logged)).toEqual({ sections: new Set(), secrets: false })
    expect(parseRecopy('calenders', logged).sections.size).toBe(0)
    expect(lines(logged.warn)).toEqual([expect.stringContaining('"calenders" is not a part of the config')])
  })
})
