import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup, url } from '@nuxt/test-utils/e2e'
import type { ServerMessage } from '../../shared/display'
import type { CustomLayout } from '../../shared/layouts'
import type { Schedule } from '../../shared/schedules'
import type { PreferencesStatus } from '../../shared/settings'
import { PIN_HEADER } from '../../shared/remote'
import { builtApp } from '../helpers/builtApp'

// The schedules API, on the dev config with `remote.pin` set: the writes need
// the PIN, and the tests send it. The tests build on each other, in order.
describe('schedules', async () => {
  const appDir = fileURLToPath(new URL('../..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const configFile = join(dir, 'config.yaml')
  const dev = readFileSync(join(appDir, 'config.dev.yaml'), 'utf8').replaceAll('file:./', `file:${appDir}/`)
  writeFileSync(configFile, `${dev}\nremote:\n  pin: "2468"\n`)

  await setup({
    ...builtApp,
    env: {
      WALLCAL_CONFIG_FILE: configFile,
      WALLCAL_DATA_DIR: join(dir, 'data'),
    },
  })

  const reason = (statusCode: number, message: string) => ({ statusCode, data: { message: expect.stringContaining(message) } })
  const right = { [PIN_HEADER]: '2468' }
  const wrong = { [PIN_HEADER]: '1357' }

  const morning = { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '07:00', to: '09:00', action: { type: 'playlist', steps: [{ view: 'week', seconds: 60 }, { view: 'agenda', seconds: 30 }] } }
  const weekdays = { name: 'Weekdays', entries: [morning] }

  const send = <T>(method: string, path: string, body?: unknown, headers: Record<string, string> = right) =>
    $fetch<T>(path, { method: method as 'POST', body: body as Record<string, unknown>, headers })
  const raw = (method: string, path: string, headers: Record<string, string> = right) => fetch(path, { method, headers })
  const create = (body: unknown, headers?: Record<string, string>) => send<Schedule>('POST', '/api/schedules', body, headers)
  const update = (id: string, body: unknown, headers?: Record<string, string>) => send<Schedule>('PUT', `/api/schedules/${id}`, body, headers)

  /** A socket that collects what the server sends. */
  function connect(query: string) {
    const socket = new WebSocket(url(`/_ws?${query}`).replace(/^http/, 'ws'))
    const messages: ServerMessage[] = []
    const waiting: (() => void)[] = []
    socket.addEventListener('message', (event) => {
      messages.push(JSON.parse(String(event.data)) as ServerMessage)
      for (const wake of waiting.splice(0)) wake()
    })
    const opened = new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error('the socket did not open')))
    })
    /** Resolves with the first message from index `from` on that passes `match`. */
    async function next(match: (message: ServerMessage) => boolean, from = 0): Promise<ServerMessage> {
      const deadline = Date.now() + 10_000
      for (;;) {
        const found = messages.slice(from).find(match)
        if (found) return found
        if (Date.now() > deadline) throw new Error(`no matching message, got ${JSON.stringify(messages)}`)
        await new Promise<void>((resolve) => {
          waiting.push(resolve)
          setTimeout(resolve, 200)
        })
      }
    }
    return { socket, messages, opened, next }
  }

  const isSchedules = (message: ServerMessage): message is Extract<ServerMessage, { type: 'schedules.updated' }> => message.type === 'schedules.updated'

  it('GET /api/schedules is empty to begin with, and open without the PIN', async () => {
    expect(await $fetch('/api/schedules')).toEqual([])
  })

  it('needs the PIN for every write', async () => {
    await expect(create(weekdays, {})).rejects.toMatchObject({ statusCode: 401 })
    await expect(create(weekdays, wrong)).rejects.toMatchObject({ statusCode: 401 })
    expect((await raw('PUT', '/api/schedules/weekdays', {})).status).toBe(401)
    expect((await raw('DELETE', '/api/schedules/weekdays', {})).status).toBe(401)
    expect((await raw('POST', '/api/schedules/weekdays/duplicate', {})).status).toBe(401)
    expect(await $fetch('/api/schedules')).toEqual([])
  })

  it('POST /api/schedules answers 201 with the new schedule, id included', async () => {
    const response = await fetch('/api/schedules', { method: 'POST', body: JSON.stringify(weekdays), headers: { ...right, 'content-type': 'application/json' } })
    const created = await response.json() as Schedule

    expect(response.status).toBe(201)
    expect(created).toEqual({ id: 'weekdays', ...weekdays, overrides: [] })
    expect(await $fetch('/api/schedules')).toEqual([created])
  })

  it('answers a bad body with a 400 that names the field', async () => {
    await expect(create({ ...weekdays, name: '' })).rejects.toMatchObject(reason(400, 'name must not be empty'))
    await expect(create({ ...weekdays, name: undefined })).rejects.toMatchObject(reason(400, 'name'))
    await expect(create({ ...weekdays, entries: [{ ...morning, from: '7am' }] })).rejects.toMatchObject(reason(400, 'entries.0.from must be a 24-hour time'))
    await expect(create({ ...weekdays, id: 'other' })).rejects.toMatchObject(reason(400, 'id is not a field of a schedule'))
    await expect(create(null)).rejects.toMatchObject({ statusCode: 400 })
    await expect(update('weekdays', { ...weekdays, name: 'x'.repeat(61) })).rejects.toMatchObject(reason(400, 'name must be at most 60 characters'))
    expect(await $fetch<Schedule[]>('/api/schedules')).toHaveLength(1)
  })

  it('refuses two entries that overlap, on POST and on PUT', async () => {
    const overlapping = { name: 'Clash', entries: [morning, { ...morning, from: '08:00', to: '10:00' }] }

    await expect(create(overlapping)).rejects.toMatchObject(reason(400, 'entries.1'))
    await expect(update('weekdays', overlapping)).rejects.toMatchObject(reason(400, 'entries.1'))
    expect(await $fetch<Schedule[]>('/api/schedules')).toHaveLength(1)
  })

  it('refuses a step that names a layout that does not exist', async () => {
    const custom = { ...morning, action: { type: 'playlist', steps: [{ view: 'custom', layout: 'hall', seconds: 60 }] } }

    await expect(create({ name: 'Custom', entries: [custom] })).rejects.toMatchObject(reason(400, 'entries.0.action.steps.0.layout "hall" is not a layout'))
    await expect(update('weekdays', { ...weekdays, entries: [custom] })).rejects.toMatchObject(reason(400, 'is not a layout'))

    const layout = { name: 'Hall', landscape: { rows: [{ size: 1, panes: [{ component: 'week', size: 1 }] }] }, portrait: { rows: [{ size: 1, panes: [{ component: 'week', size: 1 }] }] } }
    await send('POST', '/api/layouts', layout)
    expect(await create({ name: 'Custom', entries: [custom] })).toMatchObject({ id: 'custom' })
    expect((await raw('DELETE', '/api/schedules/custom')).status).toBe(204)
    await send('DELETE', '/api/layouts/hall')
  })

  it('keeps a photo feed that is set up, and refuses one that is not with the ones that are', async () => {
    // The dev config sets up a local folder, whose feed is called `local`.
    const photo = (feed: string) => ({ name: 'Photos', entries: [{ ...morning, action: { type: 'playlist', steps: [{ view: 'photo', photo_feed: feed, seconds: 60 }] } }] })

    const made = await create(photo('local'))
    expect(made.entries[0]!.action).toMatchObject({ steps: [{ photo_feed: 'local' }] })
    await expect(create({ ...photo('mountains'), name: 'Nope' })).rejects.toMatchObject(reason(400, 'use local'))
    await expect(update(made.id, photo('mountains'))).rejects.toMatchObject(reason(400, 'photo_feed "mountains"'))
    expect((await raw('DELETE', `/api/schedules/${made.id}`)).status).toBe(204)
  })

  it('answers 404 for an unknown schedule', async () => {
    await expect(update('nothing', weekdays)).rejects.toMatchObject(reason(404, 'Unknown schedule "nothing"'))
    expect((await raw('DELETE', '/api/schedules/nothing')).status).toBe(404)
    expect((await raw('POST', '/api/schedules/nothing/duplicate')).status).toBe(404)
  })

  it('answers 409 for a name another schedule has, ignoring case', async () => {
    await expect(create({ ...weekdays, name: 'WEEKDAYS' })).rejects.toMatchObject(reason(409, 'There is already a schedule called "WEEKDAYS"'))
    const hall = await create({ name: 'Hall', entries: [] })
    await expect(update(hall.id, { name: 'weekdays', entries: [] })).rejects.toMatchObject(reason(409, 'There is already a schedule called "weekdays"'))
    expect(await update(hall.id, { name: 'Hall', entries: [] })).toMatchObject({ id: 'hall', name: 'Hall' })
  })

  it('PUT /api/schedules/:id replaces the schedule and keeps its id', async () => {
    const edited = { name: 'Week days', entries: [{ ...morning, from: '06:30' }] }

    expect(await update('weekdays', edited)).toEqual({ id: 'weekdays', ...edited, overrides: [] })
  })

  it('POST /api/schedules/:id/duplicate answers 201 with a copy', async () => {
    const response = await fetch('/api/schedules/weekdays/duplicate', { method: 'POST', headers: right })
    const copy = await response.json() as Schedule

    expect(response.status).toBe(201)
    expect(copy).toMatchObject({ id: 'copy-of-week-days', name: 'Copy of Week days' })
    expect(copy.entries).toEqual([{ ...morning, from: '06:30' }])
  })

  it('lists by name', async () => {
    const names = (await $fetch<Schedule[]>('/api/schedules')).map(schedule => schedule.name)

    expect(names).toEqual(['Copy of Week days', 'Hall', 'Week days'])
  })

  it('sends the library as schedules.updated to a socket that connects, so the wall can run it offline', async () => {
    const hallway = connect('display=hallway&role=display')
    await hallway.opened

    const sent = await hallway.next(isSchedules) as { schedules: Schedule[] }

    expect(sent.schedules.map(schedule => schedule.name)).toEqual(['Copy of Week days', 'Hall', 'Week days'])
    expect(sent.schedules).toEqual(await $fetch<Schedule[]>('/api/schedules'))
    // The state comes first, as it always did.
    expect(hallway.messages[0]).toMatchObject({ type: 'state.updated' })
    hallway.socket.close()
  })

  it('sends schedules.updated to every socket after a change', async () => {
    const hallway = connect('display=hallway&role=display')
    const remote = connect('display=hallway&role=remote')
    await Promise.all([hallway.opened, remote.opened])
    const seen = [hallway.messages.length, remote.messages.length] as const

    await update('hall', { name: 'Hall way', entries: [] })

    for (const [socket, from] of [[hallway, seen[0]], [remote, seen[1]]] as const) {
      const pushed = await socket.next(message => isSchedules(message) && message.schedules.some(schedule => schedule.name === 'Hall way'), from)
      expect((pushed as { schedules: Schedule[] }).schedules.map(schedule => schedule.name)).toEqual(['Copy of Week days', 'Hall way', 'Week days'])
    }
    hallway.socket.close()
    remote.socket.close()
  })

  it('DELETE /api/schedules/:id answers 204 and the schedule is gone', async () => {
    const response = await raw('DELETE', '/api/schedules/copy-of-week-days')

    expect(response.status).toBe(204)
    expect((await $fetch<Schedule[]>('/api/schedules')).map(schedule => schedule.id)).toEqual(['hall', 'weekdays'])
    expect((await raw('DELETE', '/api/schedules/copy-of-week-days')).status).toBe(404)
  })

  const prefer = (set: unknown) => send<PreferencesStatus>('PUT', '/api/settings/preferences/displays/hallway', { set })
  const savedSchedule = async () => (await $fetch<PreferencesStatus>('/api/settings/preferences')).displays[0]!.values.schedule

  it('PUT /api/settings/preferences/displays/:id refuses a schedule that is not in the library, with a 400 naming the field', async () => {
    await expect(prefer({ schedule: 'nothing' })).rejects.toMatchObject({ statusCode: 400, data: { data: { fields: { schedule: expect.stringContaining('"nothing"') } } } })
    await expect(prefer({ schedule: 'Bad Id' })).rejects.toMatchObject({ statusCode: 400, data: { data: { fields: { schedule: expect.any(String) } } } })
    await expect(prefer({ resume_after_minutes: 0 })).rejects.toMatchObject({ statusCode: 400, data: { data: { fields: { resume_after_minutes: expect.any(String) } } } })
    expect(await savedSchedule()).toBeNull()
  })

  it('saves a schedule that exists, puts it in force, and takes it off again with null', async () => {
    const status = await prefer({ schedule: 'weekdays', resume_after_minutes: 45 })

    expect(status.displays[0]).toMatchObject({ values: { schedule: 'weekdays', resume_after_minutes: 45 }, config: { schedule: null, resume_after_minutes: 30 }, changed: expect.arrayContaining(['schedule', 'resume_after_minutes']) })
    expect(await savedSchedule()).toBe('weekdays')

    const cleared = await prefer({ schedule: null })
    expect(cleared.displays[0]!.values.schedule).toBeNull()
    expect(await savedSchedule()).toBeNull()
    await send('PUT', '/api/settings/preferences/displays/hallway', { reset: ['resume_after_minutes'] })
  })

  it('DELETE /api/schedules/:id sets the saved schedule of every display running it to null', async () => {
    await prefer({ schedule: 'hall' })
    expect(await savedSchedule()).toBe('hall')

    expect((await raw('DELETE', '/api/schedules/hall')).status).toBe(204)

    expect(await savedSchedule()).toBeNull()
    expect((await $fetch<PreferencesStatus>('/api/settings/preferences')).displays[0]!.values.schedule).toBeNull()
  })

  it('DELETE /api/layouts/:id is a 409 naming the library schedule with a custom step that shows it', async () => {
    const layout = await send<CustomLayout>('POST', '/api/layouts', {
      name: 'Study',
      landscape: { rows: [{ size: 1, panes: [{ component: 'photo', size: 2 }, { component: 'week', size: 3 }] }] },
      portrait: { rows: [{ size: 2, panes: [{ component: 'photo', size: 1 }] }, { size: 3, panes: [{ component: 'week', size: 1 }] }] },
      options: {},
    })
    const using = await create({ name: 'Study time', entries: [{ ...morning, action: { type: 'playlist', steps: [{ view: 'custom', layout: layout.id, seconds: 60 }] } }] })

    await expect(send('DELETE', `/api/layouts/${layout.id}`)).rejects.toMatchObject(reason(409, `is used by schedule "Study time"`))
    expect((await $fetch<CustomLayout[]>('/api/layouts')).map(item => item.id)).toContain(layout.id)

    expect((await raw('DELETE', `/api/schedules/${using.id}`)).status).toBe(204)
    expect((await raw('DELETE', `/api/layouts/${layout.id}`)).status).toBe(204)
  })

  describe('date overrides', () => {
    const allDayOff = { from: '00:00', to: '00:00', action: { type: 'screen_off', wake_on_presence: false } }
    const override = (id: string, dates: unknown, over: Record<string, unknown> = {}) => ({ id, name: `Override ${id}`, dates, mode: 'replace_day', entries: [allDayOff], ...over })
    const withOverrides = (name: string, ...overrides: unknown[]) => ({ name, entries: [], overrides })

    it('stores overrides, and gives them back as they were sent', async () => {
      const dates = [{ type: 'date', date: '2026-12-25' }, { type: 'range', from: '2027-07-20', to: '2027-08-03' }, { type: 'yearly', month: 2, day: 29 }]
      const created = await create(withOverrides('Dated', ...dates.map((one, index) => override(`d${index}`, one))))

      expect(created.overrides.map(item => item.dates)).toEqual(dates)
      expect((await $fetch<Schedule[]>('/api/schedules')).find(item => item.id === created.id)!.overrides).toEqual(created.overrides)
      expect((await raw('DELETE', `/api/schedules/${created.id}`)).status).toBe(204)
    })

    it('answers a bad override with a 400 that names the field', async () => {
      await expect(create(withOverrides('Bad', override('a', { type: 'date', date: '2026-02-30' })))).rejects.toMatchObject(reason(400, 'overrides.0.dates.date'))
      await expect(create(withOverrides('Bad', override('a', { type: 'special_day' })))).rejects.toMatchObject(reason(400, 'overrides.0.dates'))
      await expect(create(withOverrides('Bad', override('a', { type: 'date', date: '2026-12-25' }), override('a', { type: 'date', date: '2026-12-26' })))).rejects.toMatchObject(reason(400, 'overrides.1.id'))
      await expect(create(withOverrides('Bad', override('a', { type: 'date', date: '2026-12-25' }, { entries: [{ ...allDayOff, from: '07:00', to: '09:00' }, { ...allDayOff, from: '08:00', to: '10:00' }] })))).rejects.toMatchObject(reason(400, 'overrides.0.entries.1'))
    })

    it('refuses a special-day override that names a special day or scene that does not exist', async () => {
      await expect(create(withOverrides('Ghost', override('a', { type: 'special_day', special_day: 'no-such-day' })))).rejects.toMatchObject(reason(400, 'overrides.0.dates.special_day "no-such-day" is not a special day'))
      await expect(create(withOverrides('Ghost', override('a', { type: 'date', date: '2026-12-25' }), override('b', { type: 'special_day', scene: 'no-such-scene' })))).rejects.toMatchObject(reason(400, 'overrides.1.dates.scene "no-such-scene" is not a special day scene'))
    })

    it('checks the steps of an override like the week\'s, with the path into the override', async () => {
      const playlist = (steps: unknown[]) => override('a', { type: 'date', date: '2026-12-25' }, { entries: [{ from: '07:00', to: '08:00', action: { type: 'playlist', steps } }] })

      await expect(create(withOverrides('Steps', playlist([{ view: 'week', seconds: 60 }, { view: 'custom', layout: 'nope', seconds: 60 }])))).rejects.toMatchObject(reason(400, 'overrides.0.entries.0.action.steps.1.layout "nope" is not a layout'))
      await expect(create(withOverrides('Steps', playlist([{ view: 'photo', photo_feed: 'nope', seconds: 60 }])))).rejects.toMatchObject(reason(400, 'overrides.0.entries.0.action.steps.0.photo_feed "nope"'))
      expect((await $fetch<Schedule[]>('/api/schedules')).some(item => item.name === 'Steps')).toBe(false)
    })

    // These three build on each other: a special day and a scene, a schedule that follows them, then deleting them.
    let dayId = ''
    let sceneId = ''
    let followerId = ''

    it('sends override_days with the library on connect, and again when a special day moves', async () => {
      sceneId = (await send<{ id: string }>('POST', '/api/special-day-scenes', { name: 'Override scene', lead: 'week', takeover: true, palette: 'sage' })).id
      dayId = (await send<{ id: string }>('POST', '/api/special-days', { name: 'Override day', month: 12, day: 25, repeat: 'yearly', scene_id: null })).id
      const created = await create(withOverrides('Follower', override('day', { type: 'special_day', special_day: dayId }), override('scene', { type: 'special_day', scene: sceneId }), override('plain', { type: 'yearly', month: 1, day: 1 })))
      followerId = created.id

      const hallway = connect('display=hallway&role=display')
      await hallway.opened
      const first = await hallway.next(message => isSchedules(message) && message.schedules.some(item => item.id === created.id)) as { override_days?: Record<string, Record<string, string[]>> }

      const days = first.override_days![created.id]!
      expect(days.day!.length).toBeGreaterThanOrEqual(1)
      for (const date of days.day!) expect(date).toMatch(/^\d{4}-12-25$/)
      // No special day uses the scene yet, and the other kinds of dates need nothing.
      expect(days).toEqual({ day: days.day, scene: [] })

      const seen = hallway.messages.length
      await send('PUT', `/api/special-days/${dayId}`, { name: 'Override day', month: 1, day: 6, repeat: 'yearly', scene_id: null })
      const moved = await hallway.next(message => isSchedules(message) && message.override_days?.[created.id]?.day?.every(date => date.endsWith('-01-06')) === true, seen) as { override_days: Record<string, Record<string, string[]>> }
      expect(moved.override_days[created.id]!.day!.length).toBeGreaterThanOrEqual(1)
      hallway.socket.close()
    })

    it('DELETE of a special day or a scene an override follows is a 409 naming the schedule and the override', async () => {
      await expect(send('DELETE', `/api/special-days/${dayId}`)).rejects.toMatchObject(reason(409, 'schedule "Follower"'))
      await expect(send('DELETE', `/api/special-day-scenes/${sceneId}`)).rejects.toMatchObject(reason(409, 'schedule "Follower"'))
      await expect(send('DELETE', `/api/special-day-scenes/${sceneId}?detach=true`)).rejects.toMatchObject(reason(409, 'schedule "Follower"'))
    })

    it('lets them go once the schedule no longer follows them', async () => {
      expect((await raw('DELETE', `/api/schedules/${followerId}`)).status).toBe(204)
      expect((await raw('DELETE', `/api/special-days/${dayId}`)).status).toBe(204)
      expect((await raw('DELETE', `/api/special-day-scenes/${sceneId}`)).status).toBe(204)
    })
  })

  describe('scene steps', () => {
    const playlist = (steps: unknown[]) => ({ days: ['sat'], from: '10:00', to: '11:00', action: { type: 'playlist', steps } })
    const sceneStep = (scene: string) => ({ view: 'scene', scene, seconds: 60 })
    let sceneId = ''
    let scheduleId = ''

    it('stores a schedule whose step shows a scene, in the week and in an override', async () => {
      sceneId = (await send<{ id: string }>('POST', '/api/special-day-scenes', { name: 'Scene step scene', lead: 'week', takeover: true, palette: 'sage' })).id
      const created = await create({
        name: 'Scene shower',
        entries: [playlist([{ view: 'week', seconds: 60 }, sceneStep(sceneId)])],
        overrides: [{ id: 'xmas', name: 'Christmas', dates: { type: 'date', date: '2026-12-25' }, mode: 'replace_day', entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist', steps: [sceneStep(sceneId)] } }] }],
      })
      scheduleId = created.id

      expect(created.entries[0]!.action).toMatchObject({ steps: [{ view: 'week' }, { view: 'scene', scene: sceneId, seconds: 60 }] })
      expect((await $fetch<Schedule[]>('/api/schedules')).find(item => item.id === scheduleId)!.overrides[0]!.entries[0]!.action).toMatchObject({ steps: [{ view: 'scene', scene: sceneId }] })
    })

    it('sends scene_looks with the library', async () => {
      const hallway = connect('display=hallway&role=display')
      await hallway.opened
      const first = await hallway.next(message => isSchedules(message) && message.schedules.some(item => item.id === scheduleId)) as { scene_looks?: Record<string, { name: string, special_days: unknown }> }

      expect(first.scene_looks![sceneId]).toMatchObject({ name: 'Scene step scene' })
      expect(first.scene_looks![sceneId]!.special_days).not.toBeNull()
      hallway.socket.close()
    })

    it('answers a scene that does not exist, a missing scene or a photo feed on a scene step with a 400 that names the field', async () => {
      await expect(create({ name: 'Ghost scene', entries: [playlist([{ view: 'week', seconds: 60 }, sceneStep('no-such-scene')])], overrides: [] })).rejects.toMatchObject(reason(400, 'entries.0.action.steps.1.scene "no-such-scene" is not a special day scene'))
      await expect(create({ name: 'No scene', entries: [playlist([{ view: 'scene', seconds: 60 }])], overrides: [] })).rejects.toMatchObject(reason(400, 'entries.0.action.steps.0.scene'))
      await expect(create({ name: 'Feed', entries: [playlist([{ ...sceneStep(sceneId), photo_feed: 'local' }])], overrides: [] })).rejects.toMatchObject(reason(400, 'entries.0.action.steps.0.photo_feed'))
      await expect(create({ name: 'Stray', entries: [playlist([{ view: 'week', scene: sceneId, seconds: 60 }])], overrides: [] })).rejects.toMatchObject(reason(400, 'entries.0.action.steps.0.scene'))
      expect((await $fetch<Schedule[]>('/api/schedules')).some(item => ['Ghost scene', 'No scene', 'Feed', 'Stray'].includes(item.name))).toBe(false)
    })

    it('refuses to delete a scene a step shows, naming the schedule, until the schedule is gone', async () => {
      await expect(send('DELETE', `/api/special-day-scenes/${sceneId}`)).rejects.toMatchObject(reason(409, 'schedule "Scene shower"'))
      await expect(send('DELETE', `/api/special-day-scenes/${sceneId}?detach=true`)).rejects.toMatchObject(reason(409, 'schedule "Scene shower"'))

      expect((await raw('DELETE', `/api/schedules/${scheduleId}`)).status).toBe(204)
      expect((await raw('DELETE', `/api/special-day-scenes/${sceneId}`)).status).toBe(204)
    })
  })
})
