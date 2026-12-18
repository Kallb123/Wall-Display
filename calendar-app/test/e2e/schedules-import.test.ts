import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, setup } from '@nuxt/test-utils/e2e'
import type { Schedule } from '../../shared/schedules'
import type { PreferencesStatus } from '../../shared/settings'
import { builtApp } from '../helpers/builtApp'

// A display whose config.yaml has `schedules:` gets them copied into the
// library when the app starts, and runs the copy. The key is then removed from
// the config the database holds.
describe('the YAML schedules imported at boot', async () => {
  const appDir = fileURLToPath(new URL('../..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const configFile = join(dir, 'config.yaml')
  const yaml = [
    '    theme: light',
    '    schedules:',
    '      - id: day',
    '        rules:',
    '          - { view: week, from: "07:00", to: "09:00", days: [mon, tue] }',
    '          - { view: night, from: "22:00", to: "06:00" }',
    '          - { view: agenda, from: "08:00", to: "10:00", days: [tue] }',
    '',
  ].join('\n')
  const dev = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8').replaceAll('file:./', `file:${appDir}/`).replace('    theme: light\n', yaml)
  writeFileSync(configFile, dev)

  await setup({
    ...builtApp,
    env: {
      WALLCAL_CONFIG_FILE: configFile,
      WALLCAL_DATA_DIR: join(dir, 'data'),
    },
  })

  it('lists the copy in the library, with a step lasting each window and the clashing rule left out', async () => {
    const schedules = await $fetch<Schedule[]>('/api/schedules')

    expect(schedules).toEqual([{
      id: 'hallway-from-config',
      name: 'Hallway (from config)',
      entries: [
        { days: ['mon', 'tue'], from: '07:00', to: '09:00', action: { type: 'playlist', steps: [{ view: 'week', seconds: 7200 }] } },
        { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '22:00', to: '06:00', action: { type: 'playlist', steps: [{ view: 'night', seconds: 28800 }] } },
      ],
      overrides: [],
    }])
  })

  it('makes it the schedule the display runs', async () => {
    const [hallway] = (await $fetch<PreferencesStatus>('/api/settings/preferences')).displays

    expect(hallway).toMatchObject({ id: 'hallway', values: { schedule: 'hallway-from-config' } })
  })

  it('removes the schedules key from the displays of the stored config', () => {
    const db = new Database(join(dir, 'data', 'wallcal.db'), { readonly: true })
    try {
      const row = db.prepare('select value from config_sections where key = ?').get('displays') as { value: string }
      const displays = JSON.parse(row.value) as Record<string, unknown>[]

      expect(displays.length).toBeGreaterThan(0)
      expect(displays.every(entry => !('schedules' in entry))).toBe(true)
      expect(displays[0]).toMatchObject({ id: 'hallway', theme: 'light' })
    } finally {
      db.close()
    }
  })
})
