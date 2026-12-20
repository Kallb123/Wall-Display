import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Ajv2020 from 'ajv/dist/2020'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import { CONFIG_KINDS } from '../../shared/config-kinds'
import type { ConfigKindEntry } from '../../shared/config-kinds'
import { builtApp } from '../helpers/builtApp'

// What the settings page can edit as code, for an LLM agent or a script
// (issue 202): the list of kinds with their routes, and each one's JSON Schema,
// which says what the route takes.

describe('GET /api/schemas', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dataDir, { recursive: true, force: true }))

  await setup({
    ...builtApp,
    env: {
      WALLCAL_CONFIG_FILE: fileURLToPath(new URL('../../config.dev.yaml', import.meta.url)),
      WALLCAL_DATA_DIR: dataDir,
    },
  })

  const ajv = new Ajv2020({ strict: false, allErrors: true })

  it('lists every kind with what it is, its routes and where its schema is', async () => {
    const kinds = await $fetch<ConfigKindEntry[]>('/api/schemas')
    expect(kinds.map(entry => entry.kind)).toEqual([...CONFIG_KINDS])
    const tile = kinds.find(entry => entry.kind === 'tile')!
    expect(tile).toMatchObject({ read: 'GET /api/tiles', create: 'POST /api/tiles', update: 'PUT /api/tiles/{id}', schema: '/api/schemas/tile' })
    expect(tile.description).toContain('Home Assistant')
  })

  it('serves a JSON Schema for every kind', async () => {
    for (const kind of CONFIG_KINDS) {
      const schema = await $fetch<Record<string, unknown>>(`/api/schemas/${kind}`)
      expect(schema.$schema, kind).toBe('https://json-schema.org/draft/2020-12/schema')
      expect(schema.type, kind).toBe('object')
      expect(typeof schema.description, kind).toBe('string')
      expect(() => ajv.compile(schema), kind).not.toThrow()
    }
  })

  it('describes what the routes take: a body that fits the schema is saved, one that doesn\'t is refused by both', async () => {
    const validate = ajv.compile(await $fetch<Record<string, unknown>>('/api/schemas/tile'))
    const body = { label: 'Washer', entity_id: 'sensor.washer', icon: 'washing-machine', states: { on: 'Running' }, conditions: [{ type: 'state', is: ['on'] }] }
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true)
    expect((await fetch('/api/tiles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status).toBe(201)

    const wrong = { ...body, colour: 'red', size: 'big' }
    expect(validate(wrong)).toBe(false)
    expect((await fetch('/api/tiles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(wrong) })).status).toBe(400)
  })

  it('knows a preference\'s values, which only the server can check', async () => {
    const validate = ajv.compile(await $fetch<Record<string, unknown>>('/api/schemas/display_preferences'))
    expect(validate({ theme: 'dark', week_start: 'sunday' })).toBe(true)
    expect(validate({ theme: 'purple' })).toBe(false)
    expect(validate({ wallpaper: 'yes' })).toBe(false)
  })

  it('describes the people, group and calendar bodies, and the routes check the same', async () => {
    const calendar = ajv.compile(await $fetch<Record<string, unknown>>('/api/schemas/calendar'))
    expect(calendar({ person: 'mum', rules: [{ match: 'swim', people: ['theo'] }], source: { type: 'ics', url: 'https://example.com/a.ics' } }), JSON.stringify(calendar.errors)).toBe(true)
    expect(calendar({ person: 'mum', source: { type: 'homeassistant', entity_id: 'calendar.bins' } })).toBe(true)
    expect(calendar({ person: 'mum', source: { type: 'caldav' } })).toBe(false)
    expect(calendar({ person: 'mum', colour: 'red', source: { type: 'ics' } })).toBe(false)

    const group = ajv.compile(await $fetch<Record<string, unknown>>('/api/schemas/group'))
    expect(group({ name: 'Kids', people: ['isla'] })).toBe(true)
    expect(group({ name: 'Kids', people: [] })).toBe(false)

    const person = ajv.compile(await $fetch<Record<string, unknown>>('/api/schemas/person'))
    expect(person({ set: { name: 'Mummy', aliases: ['Mum'], colour: '#C67139' } })).toBe(true)
    expect(person({ set: { colour: 'teal' } })).toBe(false)
    expect(person({ colour: '#C67139' })).toBe(false)

    const display = ajv.compile(await $fetch<Record<string, unknown>>('/api/schemas/display'))
    expect(display({ name: 'Kitchen' }), JSON.stringify(display.errors)).toBe(true)
    expect(display({ name: 'Kitchen', initial_state: { view: 'week', photo_source: 'shared' }, monitor: { entity_id: 'media_player.tv', wall_source: 'HDMI 1' } }), JSON.stringify(display.errors)).toBe(true)
    expect(display({ name: 'Kitchen', initial_state: null, monitor: null })).toBe(true)
    expect(display({ name: 'Kitchen', initial_state: { view: 'custom' } })).toBe(false)
    expect(display({ name: 'Kitchen', theme: 'dark' })).toBe(false)
    expect(display({ initial_state: {} })).toBe(false)

    const kinds = await $fetch<ConfigKindEntry[]>('/api/schemas')
    expect(kinds.find(entry => entry.kind === 'calendar')).toMatchObject({ read: 'GET /api/settings/calendar-settings', create: 'POST /api/settings/calendars', update: 'PUT /api/settings/calendars/{id}' })
    expect(kinds.find(entry => entry.kind === 'display')).toMatchObject({ read: 'GET /api/settings/display-settings', create: 'POST /api/settings/displays', update: 'PUT /api/settings/displays/{id}' })
    expect(JSON.stringify(kinds)).not.toContain('secret-')
  })

  it('has no schema for a kind it doesn\'t know', async () => {
    const response = await fetch('/api/schemas/secrets')
    expect(response.status).toBe(404)
  })
})
