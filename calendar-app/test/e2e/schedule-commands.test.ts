import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, setup } from '@nuxt/test-utils/e2e'
import type { DisplayState } from '../../shared/display'
import type { Schedule } from '../../shared/schedules'
import type { PreferencesStatus } from '../../shared/settings'
import { PIN_HEADER } from '../../shared/remote'
import { builtApp } from '../helpers/builtApp'

// A display's library schedule through the commands API: choosing it, pausing
// and resuming it, moving it on a step, and the state that shows the run. The
// tests build on each other, in order. The schedule is in force at any time of
// the day (two entries that meet at noon), with steps of six hours so that a
// step changing during the test is out of the question.
describe('schedule commands', async () => {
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
  const headers = { [PIN_HEADER]: '2468' }
  const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
  const steps = [{ view: 'week', seconds: 21_600 }, { view: 'agenda', seconds: 21_600 }]
  const allDay = {
    name: 'All day',
    entries: [
      { days: ALL, from: '00:00', to: '12:00', action: { type: 'playlist', steps } },
      { days: ALL, from: '12:00', to: '00:00', action: { type: 'playlist', steps } },
    ],
  }

  const command = (body: unknown) => $fetch<DisplayState>('/api/displays/hallway/commands', { method: 'POST', body: body as Record<string, unknown>, headers })
  const getState = () => $fetch<DisplayState>('/api/displays/hallway/state')
  const preference = async () => (await $fetch<PreferencesStatus>('/api/settings/preferences')).displays[0]!.values.schedule

  /** The state once `ready` is true of it: the runner ticks just after a change of preference. */
  async function stateWhen(ready: (state: DisplayState) => boolean): Promise<DisplayState> {
    const deadline = Date.now() + 10_000
    for (;;) {
      const state = await getState()
      if (ready(state)) return state
      if (Date.now() > deadline) throw new Error(`the state never got there: ${JSON.stringify(state.schedule)}`)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }

  let id = ''

  it('starts with no schedule: the state has none, and neither does the display\'s preference', async () => {
    expect((await getState()).schedule).toBeNull()
    expect(await preference()).toBeNull()
  })

  it('refuses the schedule commands without the PIN', async () => {
    await expect($fetch('/api/displays/hallway/commands', { method: 'POST', body: { type: 'resume_schedule' } })).rejects.toMatchObject({ statusCode: 401 })
  })

  it('POST set_schedule answers 404 for a schedule that is not in the library, and saves nothing', async () => {
    await expect(command({ type: 'set_schedule', schedule: 'nope' })).rejects.toMatchObject(reason(404, 'Unknown schedule "nope"'))

    expect(await preference()).toBeNull()
  })

  it('POST set_schedule refuses the older shape with an on key, and one without a schedule', async () => {
    await expect(command({ type: 'set_schedule', schedule: 'all-day', on: true })).rejects.toMatchObject({ statusCode: 400 })
    await expect(command({ type: 'set_schedule' })).rejects.toMatchObject({ statusCode: 400 })
  })

  it('POST set_schedule for a schedule made through the API saves it as the display\'s preference, and the state shows the run', async () => {
    const created = await $fetch<Schedule>('/api/schedules', { method: 'POST', body: allDay, headers })
    id = created.id

    const answer = await command({ type: 'set_schedule', schedule: id })
    // The command changes no state itself: the runner's tick does.
    expect(answer.schedule?.id ?? null).toBeNull()
    expect(await preference()).toBe(id)

    const state = await stateWhen(current => current.schedule?.id === id)
    expect(state.schedule).toMatchObject({ id, kind: 'playlist', paused_by: null, paused_until: null, anchor: null, screen_off: false })
    expect(state.schedule?.entry).not.toBeNull()
    expect(state.view).toBe(steps[state.schedule!.step!]!.view)
  })

  it('POST next_step moves the playlist on to the other step, now', async () => {
    const before = await getState()
    const step = before.schedule!.step!

    const answer = await command({ type: 'next_step' })
    expect(answer.schedule?.anchor).not.toBeNull()

    const after = await stateWhen(current => current.schedule?.step === (step + 1) % 2)
    expect(after.view).toBe(steps[(step + 1) % 2]!.view)
    expect(after.schedule).toMatchObject({ paused_by: null, paused_until: null })
  })

  it('POST pause_schedule pauses it, leaving the wall as it is', async () => {
    const before = await getState()

    const answer = await command({ type: 'pause_schedule', minutes: 30 })

    expect(answer.schedule?.paused_by).toBe('manual')
    // A pause never outlasts the entry it pauses: in the half hour before noon
    // or midnight, the end of the entry comes first.
    const paused = Date.parse(answer.schedule!.paused_until!)
    const due = Math.min(Date.now() + 30 * 60_000, Date.parse(answer.schedule!.entry_ends_at!))
    expect(due - paused).toBeGreaterThanOrEqual(0)
    expect(due - paused).toBeLessThan(60_000)
    expect(answer.view).toBe(before.view)
    expect((await getState()).schedule).toMatchObject({ paused_by: 'manual' })
  })

  it('a view chosen by hand while paused stays up, even though the runner ticks', async () => {
    const other = (await getState()).view === 'photo' ? 'month' : 'photo'

    await command({ type: 'set_view', view: other })
    await new Promise(resolve => setTimeout(resolve, 500))

    expect(await getState()).toMatchObject({ view: other, schedule: { paused_by: 'manual' } })
  })

  it('POST pause_schedule with no minutes pauses until the end of the entry', async () => {
    const answer = await command({ type: 'pause_schedule' })

    expect(answer.schedule).toMatchObject({ paused_by: 'manual' })
    expect(answer.schedule?.paused_until).toBe(answer.schedule?.entry_ends_at)
  })

  it('POST pause_schedule refuses minutes out of range', async () => {
    await expect(command({ type: 'pause_schedule', minutes: 0 })).rejects.toMatchObject({ statusCode: 400 })
    await expect(command({ type: 'pause_schedule', minutes: 1441 })).rejects.toMatchObject({ statusCode: 400 })
  })

  it('POST resume_schedule ends the pause, and the runner shows the step due', async () => {
    const answer = await command({ type: 'resume_schedule' })
    expect(answer.schedule).toMatchObject({ paused_by: null, paused_until: null })

    const state = await stateWhen(current => current.view === steps[current.schedule!.step!]!.view)
    expect(state.schedule).toMatchObject({ id, paused_by: null })
  })

  it('POST resume_schedule is harmless when it is not paused', async () => {
    const before = await getState()

    const answer = await command({ type: 'resume_schedule' })

    expect(answer.schedule).toEqual(before.schedule)
  })

  it('POST set_schedule with null runs none, leaving the wall as it is', async () => {
    const before = await getState()

    await command({ type: 'set_schedule', schedule: null })

    expect(await preference()).toBeNull()
    const state = await stateWhen(current => current.schedule === null)
    expect(state.view).toBe(before.view)
  })

  it('pause_schedule, resume_schedule and next_step do nothing with no schedule', async () => {
    for (const body of [{ type: 'pause_schedule', minutes: 10 }, { type: 'resume_schedule' }, { type: 'next_step' }]) {
      expect((await command(body)).schedule).toBeNull()
    }
  })

  it('POST set_schedule with until runs that schedule until then, and leaves the display\'s own choice alone', async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString()

    const answer = await command({ type: 'set_schedule', schedule: id, until })

    expect(answer.schedule_until).toEqual({ schedule: id, until })
    expect(await preference()).toBeNull()
    const state = await stateWhen(current => current.schedule?.id === id)
    expect(state.schedule_until).toEqual({ schedule: id, until })
  })

  it('POST set_schedule without until ends the until and chooses as before', async () => {
    await command({ type: 'set_schedule', schedule: null })

    expect((await getState()).schedule_until).toBeNull()
    expect(await preference()).toBeNull()
    await stateWhen(current => current.schedule === null)
  })

  it('POST set_schedule refuses an until in the past, more than 30 days ahead, not a time, or with no schedule', async () => {
    await expect(command({ type: 'set_schedule', schedule: id, until: new Date(Date.now() - 1000).toISOString() })).rejects.toMatchObject(reason(400, 'until must be in the future'))
    await expect(command({ type: 'set_schedule', schedule: id, until: new Date(Date.now() + 31 * 86_400_000).toISOString() })).rejects.toMatchObject(reason(400, 'at most 30 days ahead'))
    await expect(command({ type: 'set_schedule', schedule: id, until: 'tomorrow' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(command({ type: 'set_schedule', schedule: null, until: new Date(Date.now() + 1000).toISOString() })).rejects.toMatchObject({ statusCode: 400 })
    await expect(command({ type: 'set_schedule', schedule: 'nope', until: new Date(Date.now() + 1000).toISOString() })).rejects.toMatchObject(reason(404, 'Unknown schedule "nope"'))
    expect((await getState()).schedule_until).toBeNull()
  })

  it('an until ends by itself, and the display goes back to its own schedule', async () => {
    const until = new Date(Date.now() + 1500).toISOString()
    await command({ type: 'set_schedule', schedule: id, until })
    await stateWhen(current => current.schedule?.id === id)

    const state = await stateWhen(current => current.schedule_until === null)

    expect(state.schedule).toBeNull()
  })

  it('a schedule deleted from the library while chosen is run no more', async () => {
    await command({ type: 'set_schedule', schedule: id })
    await stateWhen(current => current.schedule?.id === id)

    await $fetch(`/api/schedules/${id}`, { method: 'DELETE', headers })

    await stateWhen(current => current.schedule === null)
  })
})
