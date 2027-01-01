import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import type { BinSettings, CalendarSettingsStatus, EventStyleSettings, PeopleStatus } from '../../shared/settings'
import type { EventsResponse } from '../../shared/types/events'
import { builtApp } from '../helpers/builtApp'
import { calendar, vevent } from '../unit/sources/helpers'

// Issue 207: people, groups and calendars are edited while the app runs. A
// save adds a calendar and its events appear, changes a rule or a person's
// alias and the stored events are re-resolved, moves a calendar to another
// feed and the old feed's events go, and removes it and its events go, all
// with no restart and no refresh asked for.
const appDir = fileURLToPath(new URL('../..', import.meta.url))
const DEADLINE_MS = 20_000

/** Polls `read` until it gives something other than undefined, or the deadline passes. */
async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + DEADLINE_MS
  for (;;) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}


describe('people, groups and calendars follow a save', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallcal-e2e-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const feed = (...events: [string, string, string][]) => calendar(events.map(([uid, start, summary]) => vevent(uid, `DTSTART;TZID=Europe/London:${start}`, `DTEND;TZID=Europe/London:${start.replace(/T\d{4}/, match => `T${String(Number(match.slice(1, 3)) + 1).padStart(2, '0')}${match.slice(3)}`)}`, `SUMMARY:${summary}`)))
  const clubA = join(dir, 'club-a.ics')
  const clubB = join(dir, 'club-b.ics')
  writeFileSync(clubA, feed(['piano', '20261028T170000', 'Piano'], ['cubs', '20261029T180000', 'Tay: Cubs']))
  writeFileSync(clubB, feed(['chess', '20261030T170000', 'Chess']))

  const configFile = join(dir, 'config.yaml')
  writeFileSync(configFile, `${readFileSync(join(appDir, 'config.dev.yaml'), 'utf8').replaceAll('file:./', `file:${appDir}/`)}\nsync:\n  months_back: 60\n  months_ahead: 60\n`)

  await setup({ ...builtApp, env: { WALLCAL_CONFIG_FILE: configFile, WALLCAL_DATA_DIR: join(dir, 'data') } })

  const clubEvents = async () => (await $fetch<EventsResponse>('/api/events?from=2026-10-01&to=2026-11-01')).events.filter(event => event.calendar_id === 'club')
  const peopleOf = async (title: string) => (await clubEvents()).find(event => event.title === title)?.people.map(person => person.id)

  it('POST /api/settings/calendars adds a calendar, and its events show with no restart, and no address comes back', async () => {
    expect(await clubEvents()).toEqual([])

    const answer = await $fetch<CalendarSettingsStatus>('/api/settings/calendars', { method: 'POST', body: { id: 'club', name: 'Club', person: 'home', source: { type: 'ics', url: `file:${clubA}` } } })

    expect(answer.calendars.map(item => item.id)).toEqual(['family', 'dad-work', 'club'])
    expect(answer.calendars[2]).toMatchObject({ id: 'club', source: { type: 'ics', url: 'saved', host: null } })
    expect(JSON.stringify(answer)).not.toContain(clubA)
    expect(await until('the new calendar\'s events', async () => (await clubEvents()).length === 2 || undefined)).toBe(true)
    expect(await peopleOf('Piano')).toEqual(['home'])
    const status = await $fetch<{ id: string, sync: { last_success_at: string | null } }[]>('/api/settings/calendars')
    expect(status.find(item => item.id === 'club')).toBeDefined()
  })

  it('PUT /api/settings/calendars/:id with a new rule re-resolves the stored events at once', async () => {
    const answer = await $fetch<CalendarSettingsStatus>('/api/settings/calendars/club', { method: 'PUT', body: { name: 'Club', person: 'home', rules: [{ match: 'piano', people: ['theo'] }], source: { type: 'ics' } } })

    expect(answer.calendars[2]!.rules).toEqual([{ match: 'piano', people: ['theo'] }])
    expect(await until('Piano for Theo', async () => (await peopleOf('Piano'))?.join() === 'theo' || undefined)).toBe(true)
    expect(await peopleOf('Tay: Cubs')).toEqual(['home'])
  })

  it('PUT /api/settings/event-styles restyles matching events on every calendar, and an empty list puts them back', async () => {
    const find = async (title: string) => (await clubEvents()).find(event => event.title === title)!
    const styles = [{ match: 'piano', match_in: ['title'], colour: '#6BA368', icon: '🎹' }]

    expect(await $fetch<EventStyleSettings>('/api/settings/event-styles')).toEqual({ styles: [] })
    expect(await $fetch<EventStyleSettings>('/api/settings/event-styles', { method: 'PUT', body: { styles: [{ match: 'piano', colour: '#6BA368', icon: '🎹' }] } })).toEqual({ styles })
    expect(await $fetch<EventStyleSettings>('/api/settings/event-styles')).toEqual({ styles })
    expect(await find('Piano')).toMatchObject({ style_colour: '#6BA368', icon: '🎹' })
    expect(await find('Tay: Cubs')).not.toHaveProperty('style_colour')

    const refused = await fetch('/api/settings/event-styles', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ styles: [{ match: '(' , icon: '🎹' }, { match: 'a' }] }) })
    expect(refused.status).toBe(400)
    expect(Object.keys((await refused.json()).data.fields)).toEqual(['styles[0].match', 'styles[1]'])
    expect(await $fetch<EventStyleSettings>('/api/settings/event-styles')).toEqual({ styles })

    await $fetch('/api/settings/event-styles', { method: 'PUT', body: { styles: [] } })
    expect((await find('Piano')).icon).toBeNull()
  })

  it('PUT /api/settings/bins marks matching events as bin days, and an empty list puts them back', async () => {
    const find = async (title: string) => (await clubEvents()).find(event => event.title === title)!
    const put = (body: unknown) => fetch('/api/settings/bins', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const saved = { remind_from: '19:00', types: [{ name: 'Blue', match: 'piano', match_in: ['title'], colour: '#2F6FBF', initial: 'B' }] }

    expect(await $fetch<BinSettings>('/api/settings/bins')).toEqual({ remind_from: '18:00', types: [] })
    expect(await (await put({ remind_from: '19:00', types: [{ name: 'Blue', match: 'piano', colour: '#2F6FBF', initial: 'B' }] })).json()).toEqual(saved)
    expect(await $fetch<BinSettings>('/api/settings/bins')).toEqual(saved)
    expect((await find('Piano')).bins).toEqual({ types: [{ name: 'Blue', colour: '#2F6FBF', initial: 'B' }], remind_from: '19:00' })
    expect(await find('Tay: Cubs')).not.toHaveProperty('bins')

    const refused = await put({ remind_from: '7pm', types: [{ name: '', match: '(', colour: 'transparent', initial: 'BB' }] })
    expect(refused.status).toBe(400)
    expect(Object.keys((await refused.json()).data.fields).sort()).toEqual(['remind_from', 'types[0].colour', 'types[0].initial', 'types[0].match', 'types[0].name'])

    await put({ remind_from: null, types: [] })
    expect(await find('Piano')).not.toHaveProperty('bins')
  })

  it('PUT /api/settings/calendars/:id with a background gives it to the calendar\'s events, and without one takes it away', async () => {
    const put = (extra: Record<string, unknown>) => $fetch<CalendarSettingsStatus>('/api/settings/calendars/club', { method: 'PUT', body: { name: 'Club', person: 'home', rules: [{ match: 'piano', people: ['theo'] }], source: { type: 'ics' }, ...extra } })

    expect((await put({ colour: 'transparent' })).calendars[2]!.colour).toBe('transparent')
    expect((await clubEvents()).map(event => event.style_colour)).toEqual(['transparent', 'transparent'])
    await put({})
    expect((await clubEvents()).map(event => event.style_colour)).toEqual([undefined, undefined])
  })

  it('writes titles in the casing of a style, else of the calendar', async () => {
    const put = (extra: Record<string, unknown>) => $fetch<CalendarSettingsStatus>('/api/settings/calendars/club', { method: 'PUT', body: { name: 'Club', person: 'home', rules: [{ match: 'piano', people: ['theo'] }], source: { type: 'ics' }, ...extra } })
    const shown = async () => (await clubEvents()).map(event => [event.title, event.display_title])

    expect((await put({ casing: 'uppercase' })).calendars[2]!.casing).toBe('uppercase')
    await $fetch('/api/settings/event-styles', { method: 'PUT', body: { styles: [{ match: 'piano', casing: 'lowercase' }] } })
    expect(await shown()).toEqual(expect.arrayContaining([['Piano', 'piano'], ['Tay: Cubs', 'TAY: CUBS']]))

    await $fetch('/api/settings/event-styles', { method: 'PUT', body: { styles: [] } })
    await put({})
    expect(await shown()).toEqual(expect.arrayContaining([['Piano', 'Piano'], ['Tay: Cubs', 'Tay: Cubs']]))
  })

  it('PUT /api/settings/people/:id with a new alias makes the events that name it theirs', async () => {
    const answer = await $fetch<PeopleStatus>('/api/settings/people/theo', { method: 'PUT', body: { set: { aliases: ['Tay'] } } })

    expect(answer.people.find(person => person.id === 'theo')!.values.aliases).toEqual(['Tay'])
    await until('Cubs for Theo', async () => (await peopleOf('Tay: Cubs'))?.join() === 'theo' || undefined)
  })

  it('PUT /api/settings/calendars/:id with another feed drops the old feed\'s events and reads the new', async () => {
    await $fetch('/api/settings/calendars/club', { method: 'PUT', body: { name: 'Club', person: 'home', source: { type: 'ics', url: `file:${clubB}` } } })

    await until('the new feed', async () => (await clubEvents()).map(event => event.title).join() === 'Chess' || undefined)
  })

  it('refuses what is wrong with a 400 that says which field, and saves nothing', async () => {
    await expect($fetch('/api/settings/calendars/club', { method: 'PUT', body: { person: 'ghost', source: { type: 'ics' } } })).rejects.toMatchObject({
      statusCode: 400,
      data: { data: { fields: { person: expect.stringContaining('unknown person') }, problems: [] } },
    })
    await expect($fetch('/api/settings/people/nobody', { method: 'PUT', body: { set: { colour: '#000000' } } })).rejects.toMatchObject({ statusCode: 404 })
    await expect($fetch('/api/settings/calendars/nope', { method: 'DELETE' })).rejects.toMatchObject({ statusCode: 404 })
    await expect($fetch('/api/settings/people/home', { method: 'DELETE' })).rejects.toMatchObject({ statusCode: 400, data: { data: { fields: {}, problems: expect.arrayContaining([expect.stringContaining('Household is still')]) } } })
    expect((await $fetch<CalendarSettingsStatus>('/api/settings/calendar-settings')).calendars.map(item => item.id)).toContain('club')
  })

  it('DELETE /api/settings/calendars/:id removes the calendar and its events from the walls', async () => {
    await $fetch('/api/settings/calendars/club', { method: 'DELETE' })

    expect(await clubEvents()).toEqual([])
    expect((await $fetch<CalendarSettingsStatus>('/api/settings/calendar-settings')).calendars.map(item => item.id)).toEqual(['family', 'dad-work'])
    const status = await $fetch<{ id: string }[]>('/api/settings/calendars')
    expect(status.map(item => item.id)).toEqual(['family', 'dad-work'])
    // And nothing brings it back: a poll's worth of waiting, and a refresh.
    await $fetch('/api/refresh', { method: 'POST' })
    expect(await clubEvents()).toEqual([])
  })

  it('adds a person and a group, and removes them again', async () => {
    const added = await $fetch<PeopleStatus>('/api/settings/people', { method: 'POST', body: { id: 'nan', name: 'Nan', colour: '#4F9D96' } })
    expect(added.people.at(-1)).toEqual({ id: 'nan', name: 'Nan', values: { name: 'Nan', aliases: [], colour: '#4F9D96', initial: 'N' } })

    const grouped = await $fetch<PeopleStatus>('/api/settings/groups', { method: 'POST', body: { id: 'oldies', name: 'Oldies', people: ['nan'] } })
    expect(grouped.groups.at(-1)).toEqual({ id: 'oldies', name: 'Oldies', aliases: [], people: ['nan'] })

    await expect($fetch('/api/settings/people/nan', { method: 'DELETE' })).rejects.toMatchObject({ statusCode: 400, data: { data: { problems: ['Nan is still in the Oldies group'] } } })
    await $fetch('/api/settings/groups/oldies', { method: 'DELETE' })
    const removed = await $fetch<PeopleStatus>('/api/settings/people/nan', { method: 'DELETE' })

    expect(removed.people.map(person => person.id)).not.toContain('nan')
    expect(removed.groups.map(group => group.id)).toEqual(['kids'])
  })

  it('a refusal is a 400 with SettingsRefusal as the data', async () => {
    const response = await fetch('/api/settings/groups', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'dad', name: 'Kids', people: ['dad'] }) })

    expect(response.status).toBe(400)
    const body = await response.json() as { data: { fields: Record<string, string>, problems: string[] } }
    expect(Object.keys(body.data.fields).sort()).toEqual(['id', 'name'])
    expect(body.data.problems).toEqual([])
  })
})
