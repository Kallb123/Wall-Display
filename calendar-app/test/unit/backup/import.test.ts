import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import type { BackupManifest, ImportMode } from '../../../shared/backup'
import { customLayoutInputSchema } from '../../../shared/layouts'
import { packBackup, readBackup } from '../../../server/backup/export'
import { applyImport, ImportRefusedError, listArtFiles, mergeConfig, planImport, readImportFile, readSettingsState, savedSecrets } from '../../../server/backup/import'
import type { IncomingFile } from '../../../server/backup/import'
import { ConfigRefusedError } from '../../../server/config/store'
import { displayState } from '../../../server/db/schema'
import { createLayout, listLayouts } from '../../../server/layouts/store'
import { adjustStars } from '../../../server/stars/store'
import { storeWith } from '../config/storeHelpers'
import { rawConfig } from '../settings/helpers'
import { BACKUP_CONFIG, FULL_ART, NOW, seedSettings, TILE_ART } from './fixtures'

// The import: reading the file, the preview, and applying it in one go.

const LAYOUT = { rows: [{ size: 1, panes: [{ component: 'week', size: 1 }] }] }

/** An install with every setting, and the backup zip it exports. */
function source(options = { secrets: false, star_counts: false }) {
  const context = storeWith(rawConfig(BACKUP_CONFIG))
  const { artDir } = seedSettings(context.db)
  const manifest = readBackup(context.db, context.store.raw(), options, NOW)
  return { ...context, artDir, manifest, zip: packBackup(manifest, artDir).zip }
}

/** A fresh install with its own config and nothing in its library. */
function target(extra: Record<string, unknown> = {}, secrets: Record<string, string> = {}) {
  const context = storeWith({ people: [{ id: 'dad', name: 'Dad', colour: '#3366AA' }], displays: [{ id: 'study', name: 'Study' }], ...extra }, secrets)
  const artDir = mkdtempSync(join(tmpdir(), 'wallcal-import-art-'))
  return { ...context, artDir }
}

type Target = ReturnType<typeof target>

function plan(into: Target, file: IncomingFile, mode: ImportMode = 'replace', given: Record<string, string> = {}) {
  const current = readSettingsState(into.db, into.store.raw())
  const saved = savedSecrets(into.db)
  return {
    current,
    plan: planImport(current, file, { mode, given, saved: name => saved.get(name), artOnDisk: listArtFiles(into.artDir), baseDir: '/etc/wallcal', env: {} }),
  }
}

function importInto(into: Target, file: IncomingFile, mode: ImportMode = 'replace', given: Record<string, string> = {}) {
  const { current, plan: made } = plan(into, file, mode, given)
  return { plan: made, result: applyImport(into.db, into.store, current, made, into.artDir, NOW) }
}

/** The zip with manifest.json changed by `change`. */
function editManifest(zip: Uint8Array, change: (manifest: BackupManifest) => unknown): Uint8Array {
  const files = unzipSync(zip)
  files['manifest.json'] = strToU8(JSON.stringify(change(JSON.parse(strFromU8(files['manifest.json']!)) as BackupManifest)))
  return zipSync(files)
}

const refusal = (run: () => unknown): string[] => {
  try {
    run()
  } catch (error) {
    if (error instanceof ImportRefusedError) return error.problems
    throw error
  }
  throw new Error('It was not refused')
}

describe('readImportFile', () => {
  it('reads a backup from the export, with its art', () => {
    const { zip, manifest } = source()
    const file = readImportFile(zip)
    expect(file.source).toBe('backup')
    if (file.source !== 'backup') return
    expect(file.manifest).toEqual(manifest)
    expect([...file.art.keys()].sort()).toEqual([TILE_ART, FULL_ART].sort())
  })

  it('reads a config.yaml, alone or zipped with its secrets.yaml', () => {
    const yaml = 'people:\n  - id: gran\n    name: Gran\n    colour: "#AA3366"\ndisplays:\n  - id: den\n    name: Den\nhomeassistant:\n  url: http://ha.local:8123\n  token: !secret ha_token\n'
    expect(readImportFile(strToU8(yaml))).toMatchObject({ source: 'config', secrets: {}, config: { people: [{ id: 'gran' }], homeassistant: { token: { $secret: 'ha_token' } } } })
    const zip = zipSync({ 'wallcal/config.yaml': strToU8(yaml), 'wallcal/secrets.yaml': strToU8('ha_token: GRAN-TOKEN\n'), 'wallcal/notes.txt': strToU8('ignored') })
    expect(readImportFile(zip)).toMatchObject({ source: 'config', secrets: { ha_token: 'GRAN-TOKEN' } })
  })

  it('names what is wrong with a file it can\'t use', () => {
    const { zip } = source()
    expect(refusal(() => readImportFile(new Uint8Array()))).toEqual(['The file is empty'])
    expect(refusal(() => readImportFile(strToU8('people: [unclosed')))[0]).toContain('config.yaml')
    expect(refusal(() => readImportFile(zipSync({ 'notes.txt': strToU8('hi') })))).toEqual(['The zip holds neither a backup (manifest.json) nor a config.yaml'])
    expect(refusal(() => readImportFile(editManifest(zip, manifest => ({ ...manifest, version: 2 })))))
      .toEqual(['The backup is version 2, from a newer version of the app: update this install first'])
    expect(refusal(() => readImportFile(editManifest(zip, manifest => ({ ...manifest, layouts: 'none' }))))[0]).toMatch(/^manifest\.json layouts: /)

    const files = Object.fromEntries(Object.entries(unzipSync(zip)).filter(([path]) => path !== `art/${FULL_ART}`))
    files[`art/${TILE_ART}`] = strToU8('other bytes')
    expect(refusal(() => readImportFile(zipSync(files))).sort()).toEqual([
      `art/${FULL_ART} is listed in manifest.json but not in the zip`,
      `art/${TILE_ART} is not the file its name says (the zip may be damaged)`,
    ].sort())
  })
})

describe('mergeConfig', () => {
  it('merges lists of things with ids by id, photo feeds too, and replaces any other section', () => {
    const merged = mergeConfig(
      { people: [{ id: 'mum', name: 'Mum' }, { id: 'dad', name: 'Dad', colour: '#3366AA' }], photos: { interval_seconds: 30, feeds: [{ id: 'a', name: 'A', local: { path: '/a' } }] }, weather: { latitude: 1, longitude: 2 } },
      { people: [{ id: 'dad', name: 'Father' }, { id: 'gran', name: 'Gran' }], photos: { interval_seconds: 60, feeds: [{ id: 'b', name: 'B', local: { path: '/b' } }] }, weather: { latitude: 3, longitude: 4 } },
    )
    expect(merged).toEqual({
      people: [{ id: 'mum', name: 'Mum' }, { id: 'dad', name: 'Father' }, { id: 'gran', name: 'Gran' }],
      photos: { interval_seconds: 60, feeds: [{ id: 'a', name: 'A', local: { path: '/a' } }, { id: 'b', name: 'B', local: { path: '/b' } }] },
      weather: { latitude: 3, longitude: 4 },
    })
  })
})

describe('planImport and applyImport', () => {
  it('replaces everything with a backup, and lists what it adds and takes away', () => {
    const from = source({ secrets: true, star_counts: true })
    const into = target()
    createLayout(into.db, customLayoutInputSchema.parse({ name: 'Study', landscape: LAYOUT, portrait: LAYOUT }), NOW)

    const { plan: made } = importInto(into, readImportFile(from.zip))

    expect(made.preview).toMatchObject({ source: 'backup', mode: 'replace', exported_at: NOW.toISOString(), missing_secrets: [], problems: [] })
    expect(made.preview.changes.layouts).toEqual({ added: ['Kitchen'], changed: [], removed: ['Study'] })
    expect(made.preview.changes.config.changed).toEqual(expect.arrayContaining(['people', 'displays']))
    expect(made.preview.changes.config.added).toEqual(expect.arrayContaining(['photos', 'homeassistant']))
    expect(made.preview.changes.art.added).toEqual([TILE_ART, FULL_ART].sort())

    const after = readSettingsState(into.db, into.store.raw())
    const before = readSettingsState(from.db, from.store.raw())
    expect(after.raw).toEqual(before.raw)
    expect(into.store.config().homeassistant?.token).toBe('HA-TOKEN')
    expect(after.layouts.map(layout => [layout.id, layout.name, layout.created_at])).toEqual(before.layouts.map(layout => [layout.id, layout.name, layout.created_at]))
    expect(after.schedules.map(({ id, name, entries }) => ({ id, name, entries }))).toEqual(before.schedules.map(({ id, name, entries }) => ({ id, name, entries })))
    expect(after.tiles).toEqual(before.tiles)
    expect(after.photo_pools).toEqual(before.photo_pools)
    expect(after.special_day_scenes).toEqual(before.special_day_scenes)
    expect(after.special_days).toEqual(before.special_days)
    expect(after.star_settings).toEqual(before.star_settings)
    expect(after.star_counts).toEqual(before.star_counts)
    expect([...listArtFiles(into.artDir)].sort()).toEqual([TILE_ART, FULL_ART].sort())
    expect(into.configEvents.at(-1)?.sections).toEqual(expect.arrayContaining(['people', 'displays', 'photos']))
  })

  it('asks for the secrets a backup made without them needs, unless this install has them', () => {
    const from = source()
    const file = readImportFile(from.zip)

    const bare = target()
    const { plan: asked } = plan(bare, file)
    expect(asked.preview.missing_secrets).toEqual(['homeassistant_token'])
    expect(asked.preview.problems).toEqual([])
    expect(refusal(() => importInto(bare, file))).toEqual(['The secret "homeassistant_token" needs a value'])
    expect(listLayouts(bare.db)).toEqual([])

    importInto(bare, file, 'replace', { homeassistant_token: 'TYPED' })
    expect(bare.store.config().homeassistant?.token).toBe('TYPED')

    const known = target({ homeassistant: { url: 'http://old.local:8123', token: { $secret: 'homeassistant_token' } } }, { homeassistant_token: 'KEPT' })
    expect(plan(known, file).plan.preview.missing_secrets).toEqual([])
    importInto(known, file)
    expect(known.store.config().homeassistant).toMatchObject({ url: 'http://ha.local:8123', token: 'KEPT' })
  })

  it('merges by id, keeping what the file doesn\'t have', () => {
    const from = source({ secrets: true, star_counts: false })
    const into = target({}, {})
    createLayout(into.db, customLayoutInputSchema.parse({ name: 'Study', landscape: LAYOUT, portrait: LAYOUT }), NOW)

    const { plan: made } = importInto(into, readImportFile(from.zip), 'merge')

    expect(made.preview.changes.layouts).toEqual({ added: ['Kitchen'], changed: [], removed: [] })
    expect(listLayouts(into.db).map(layout => layout.name).sort()).toEqual(['Kitchen', 'Study'])
    expect(into.store.raw().people).toEqual([{ id: 'dad', name: 'Dad', colour: '#3366AA' }, { id: 'mum', name: 'Mum', colour: '#C67139' }])
    expect((into.store.raw().displays as { id: string }[]).map(display => display.id)).toEqual(['study', 'hallway', 'kitchen'])
  })

  it('names a merge that would give two layouts one name', () => {
    const from = source()
    const into = target()
    createLayout(into.db, customLayoutInputSchema.parse({ name: 'kitchen', landscape: LAYOUT, portrait: LAYOUT }), NOW)
    // Another install's layout of that name has another id.
    const zip = editManifest(from.zip, manifest => ({ ...manifest, layouts: manifest.layouts.map(layout => ({ ...layout, id: 'kitchen-elsewhere' })) }))
    const { plan: made } = plan(into, readImportFile(zip), 'merge', { homeassistant_token: 'T' })
    expect(made.preview.problems).toEqual([expect.stringContaining('Two layouts would be called "Kitchen"')])
  })

  it('names settings that would point at what there would not be', () => {
    const from = source()
    const zip = editManifest(from.zip, manifest => ({
      ...manifest,
      config: { ...manifest.config, people: [{ id: 'dad', name: 'Dad', colour: '#3366AA' }], photos: undefined, policies: { auto_brightness: { night_layout: 'bedtime' } } },
    }))
    const { plan: made } = plan(target(), readImportFile(zip), 'replace', { homeassistant_token: 'T' })
    expect(made.preview.problems).toEqual(expect.arrayContaining([
      expect.stringContaining('The layout Kitchen: '),
      expect.stringContaining('The special day Mum\'s birthday is for the person "mum"'),
      expect.stringContaining('The star chart settings are for the person "mum"'),
      'The layout for a dark room is "bedtime", which there would not be',
    ]))
    const into = target()
    expect(refusal(() => applyImport(into.db, into.store, readSettingsState(into.db, into.store.raw()), made, into.artDir, NOW))).toEqual(made.preview.problems)
  })

  it('names what is wrong with the config, but not a secret it lists as missing', () => {
    const into = target()
    const { plan: made } = plan(into, { source: 'config', config: { people: [{ id: 'gran' }], displays: [], homeassistant: { url: 'http://ha', token: { $secret: 'ha' } } }, secrets: {} })
    expect(made.preview.missing_secrets).toEqual(['ha'])
    expect(made.preview.problems.length).toBeGreaterThan(0)
    expect(made.preview.problems.join(' ')).not.toContain('secret "ha"')
  })

  it('imports a config.yaml with its secrets, leaving the library alone', () => {
    const into = target()
    createLayout(into.db, customLayoutInputSchema.parse({ name: 'Study', landscape: LAYOUT, portrait: LAYOUT }), NOW)
    const zip = zipSync({
      'config.yaml': strToU8('people:\n  - id: gran\n    name: Gran\n    colour: "#AA3366"\ndisplays:\n  - id: study\n    name: Study\nhomeassistant:\n  url: http://ha.local:8123\n  token: !secret ha_token\n'),
      'secrets.yaml': strToU8('ha_token: GRAN-TOKEN\nunused: x\n'),
    })
    const { plan: made } = importInto(into, readImportFile(zip))
    expect(made.preview.source).toBe('config')
    expect(made.preview.changes.layouts).toEqual({ added: [], changed: [], removed: [] })
    expect(listLayouts(into.db).map(layout => layout.name)).toEqual(['Study'])
    expect(into.store.config().people.map(person => person.id)).toEqual(['gran'])
    expect(into.store.config().homeassistant?.token).toBe('GRAN-TOKEN')
    expect(into.store.secretNames()).toEqual(['ha_token'])
  })

  it('deletes art nothing names any more, and the state of a display it removes', () => {
    const into = target()
    const { artDir } = seedSettings(into.db)
    into.store.write({ ...into.store.raw(), ...structuredClone(rawConfig(BACKUP_CONFIG)) })
    into.db.insert(displayState).values({ displayId: 'hallway', state: { view: 'week' } }).run()
    const empty = editManifest(source().zip, manifest => ({ ...manifest, special_days: [], special_day_scenes: [], art: [], config: { ...manifest.config, displays: [{ id: 'kitchen', name: 'Kitchen' }] } }))
    const current = readSettingsState(into.db, into.store.raw())
    const saved = savedSecrets(into.db)
    const made = planImport(current, readImportFile(empty), { mode: 'replace', given: {}, saved: name => saved.get(name), artOnDisk: listArtFiles(artDir), baseDir: '/etc/wallcal', env: {} })

    expect(made.preview.problems).toEqual([])
    expect(made.preview.changes.art.removed).toEqual([TILE_ART, FULL_ART].sort())
    const result = applyImport(into.db, into.store, current, made, artDir, NOW)
    expect(result.removedDisplays).toEqual(['hallway'])
    expect(existsSync(join(artDir, TILE_ART))).toBe(false)
    expect(into.db.select().from(displayState).all()).toEqual([])
  })

  it('saves nothing when the config store refuses, and takes back the art it wrote', () => {
    const from = source({ secrets: true, star_counts: false })
    const into = target()
    const { current, plan: made } = plan(into, readImportFile(from.zip))
    const refusing = { raw: into.store.raw, write: () => {
      throw new ConfigRefusedError(['no'])
    } }
    expect(refusal(() => applyImport(into.db, refusing, current, made, into.artDir, NOW))).toEqual(['no'])
    expect(listLayouts(into.db)).toEqual([])
    expect(listArtFiles(into.artDir).size).toBe(0)
  })

  it('keeps the stars here when the backup has none', () => {
    const from = source({ secrets: true, star_counts: false })
    const into = target({ people: [{ id: 'mum', name: 'Mum', colour: '#C67139' }] })
    adjustStars(into.db, 'mum', '2026-12-01', 2, NOW)
    writeFileSync(join(into.artDir, 'notes.txt'), 'not art')
    const { plan: made } = importInto(into, readImportFile(from.zip))
    expect(made.preview.changes.star_counts).toEqual({ added: [], changed: [], removed: [] })
    expect(readSettingsState(into.db, into.store.raw()).star_counts).toEqual([{ person_id: 'mum', date: '2026-12-01', count: 2 }])
    expect([...listArtFiles(into.artDir)].sort()).toEqual([TILE_ART, FULL_ART].sort())
  })

  it('plans the Pi agents\' settings in a backup for the displays the new config has', () => {
    const { zip } = source()
    const withPi = editManifest(zip, manifest => ({ ...manifest, pi_settings: { hallway: { 'presence.hold_ms': 750, 'fallback.enabled': false }, gone: { 'presence.hold_ms': 1 } } }))
    const { plan: made } = plan(target(), readImportFile(withPi))

    expect(made.pi).toEqual([{ display_id: 'hallway', overrides: { 'presence.hold_ms': 750, 'fallback.enabled': false } }])
    expect(made.preview.pi_settings).toEqual([{ display_id: 'hallway', count: 2, outcome: null, message: null }])
    expect(plan(target(), readImportFile(zip)).plan.preview.pi_settings).toEqual([])
  })
})
