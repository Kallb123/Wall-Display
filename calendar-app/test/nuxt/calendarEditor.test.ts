import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CalendarsPage from '~/pages/settings/calendars.vue'
import { PIN_ERRORS, PIN_HEADER } from '../../shared/remote'
import type { CalendarBody, CalendarCreate, CalendarSettings, CalendarSettingsStatus, CalendarStatus, PeopleStatus } from '../../shared/settings'

// The Calendars tab's editor (issue 207) against a pretend server that answers
// the calendar routes as shared/settings.ts says. The ICS address is never in
// anything it answers.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

const PIN_KEY = 'wallcal.remote.pin'

const family = (): CalendarSettings => ({
  id: 'family',
  name: 'Family',
  person: 'mum',
  icon: '🏠',
  detect_people: true,
  detect_in: ['title', 'description'],
  strip_names: false,
  rules: [
    { match: 'swim', people: ['kids'], icon: '🏊' },
    { from: '22:00', to: '06:00', icon: '🌙' },
  ],
  source: { type: 'ics', url: 'saved', host: 'calendar.google.com', poll_seconds: 120 },
})

const peopleStatus = (): PeopleStatus => ({
  people: [
    { id: 'mum', name: 'Mum', values: { name: 'Mum', aliases: [], colour: '#C67139', initial: 'M' } },
    { id: 'theo', name: 'Theo', values: { name: 'Theo', aliases: [], colour: '#5F94C4', initial: 'T' } },
  ],
  groups: [{ id: 'kids', name: 'Kids', aliases: [], people: ['theo'] }],
})

let stored: CalendarSettings[]
let homeassistant: boolean
let requests: { method: string, url: string, body: unknown, pin: string | null }[]
let refuse: (() => never) | null
let serverPin: string | null

function failure(code: number, message: string, data?: unknown) {
  return Object.assign(new Error(`${code}`), { statusCode: code, data: { statusCode: code, message, data } })
}

const status = (): CalendarSettingsStatus => ({ calendars: structuredClone(stored), homeassistant })

const cardOf = (calendar: CalendarSettings): CalendarStatus => ({
  id: calendar.id,
  name: calendar.name ?? calendar.id,
  person: { id: calendar.person, name: calendar.person, initial: 'M', colour: '#C67139' },
  icon: calendar.icon ?? null,
  detect_people: calendar.detect_people,
  detect_in: calendar.detect_in,
  source_type: calendar.source.type,
  poll_seconds: calendar.source.poll_seconds,
  syncing: true,
  last_attempt_at: null,
  last_success_at: null,
  last_error: null,
  event_count: 0,
  fallbacks: [],
})

/** What a saved calendar looks like for a body: an ICS address typed now is saved (as a secret), else the old one stays. */
function saveBody(id: string, body: CalendarBody): CalendarSettings {
  const was = stored.find(calendar => calendar.id === id)
  const { source } = body
  return {
    id,
    ...(body.name !== undefined && { name: body.name }),
    person: body.person,
    ...(body.icon !== undefined && { icon: body.icon }),
    detect_people: body.detect_people ?? true,
    detect_in: body.detect_in ?? ['title', 'description'],
    strip_names: body.strip_names ?? false,
    rules: body.rules ?? [],
    source: source.type === 'ics'
      ? { type: 'ics', url: source.url !== undefined ? 'saved' : was?.source.type === 'ics' ? was.source.url : 'not_set', host: source.url ? new URL(source.url).host : was?.source.type === 'ics' ? was.source.host : null, poll_seconds: source.poll_seconds ?? 120 }
      : { type: 'homeassistant', entity_id: source.entity_id, poll_seconds: source.poll_seconds ?? 300 },
  }
}

function server(url: string, options: { method?: string, body?: unknown, headers?: Record<string, string> } = {}) {
  const method = options.method ?? 'GET'
  const sentPin = options.headers?.[PIN_HEADER] ?? null
  requests.push({ method, url, body: options.body, pin: sentPin })
  if (method === 'GET') {
    if (url === '/api/settings/calendar-settings') return status()
    if (url === '/api/settings/people') return peopleStatus()
    if (url === '/api/settings/calendars') return stored.map(cardOf)
    if (url === '/api/remote') return { pin_required: serverPin !== null }
    throw failure(404, `Not found: ${url}`)
  }
  if (url === '/api/remote/pin') {
    if (sentPin !== serverPin) throw failure(401, PIN_ERRORS.wrong)
    return undefined
  }
  if (serverPin !== null && sentPin === null) throw failure(401, PIN_ERRORS.missing)
  if (serverPin !== null && sentPin !== serverPin) throw failure(401, PIN_ERRORS.wrong)
  if (refuse) refuse()
  if (method === 'POST' && url === '/api/settings/calendars') {
    const body = options.body as CalendarCreate
    const { id, ...rest } = body
    stored.push(saveBody(id, rest))
  } else if (url.startsWith('/api/settings/calendars/')) {
    const id = decodeURIComponent(url.slice('/api/settings/calendars/'.length))
    const index = stored.findIndex(calendar => calendar.id === id)
    if (index < 0) throw failure(404, `No calendar ${id}`)
    if (method === 'DELETE') stored.splice(index, 1)
    else stored[index] = saveBody(id, options.body as CalendarBody)
  } else {
    throw failure(404, `Not found: ${url}`)
  }
  return status()
}

const mounted: { unmount: () => void }[] = []

async function mountPage() {
  const wrapper = await mountSuspended(CalendarsPage, { route: '/settings/calendars' })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

const writes = () => requests.filter(request => request.method !== 'GET' && request.url !== '/api/remote/pin')
const lastWrite = () => writes().at(-1)

type Wrapper = Awaited<ReturnType<typeof mountPage>>
const click = async (wrapper: Wrapper, testid: string) => { await wrapper.find(`[data-testid="${testid}"]`).trigger('click') }
/** Picks a radio. */
const pick = async (wrapper: Wrapper, testid: string) => { await wrapper.find(`[data-testid="${testid}"]`).setValue(true) }
const type = async (wrapper: Wrapper, testid: string, value: string) => { await wrapper.find(`[data-testid="${testid}"]`).setValue(value) }
const text = (wrapper: Wrapper, testid: string) => wrapper.find(`[data-testid="${testid}"]`).text()
const exists = (wrapper: Wrapper, testid: string) => wrapper.find(`[data-testid="${testid}"]`).exists()
const input = (wrapper: Wrapper, testid: string) => wrapper.find(`[data-testid="${testid}"]`).element as HTMLInputElement

async function openEditor(wrapper: Wrapper) {
  await click(wrapper, 'calendar-edit')
  await flushPromises()
}

async function save(wrapper: Wrapper) {
  await wrapper.find('[data-testid="calendar-editor"] [data-testid="save"]').trigger('click')
  await flushPromises()
}

beforeEach(() => {
  fetchMock.mockImplementation(async (url: string, options?: object) => server(url, options))
  stored = [family()]
  homeassistant = true
  requests = []
  refuse = null
  serverPin = null
  localStorage.clear()
  clearNuxtState('settings-editor-mode')
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.restoreAllMocks()
})

describe('adding a calendar', () => {
  it('opens an editor from the toolbar, suggests the id from the name, and posts an ICS calendar', async () => {
    const wrapper = await mountPage()
    await click(wrapper, 'add-calendar')
    await flushPromises()

    expect(text(wrapper, 'editor-title')).toBe('New calendar')
    await type(wrapper, 'cal-name', 'School term')
    expect(input(wrapper, 'cal-id').value).toBe('school-term')
    await type(wrapper, 'cal-icon', '🎒')
    await click(wrapper, 'colour-transparent')
    expect(text(wrapper, 'cal-colour-note')).toContain('no background')
    await wrapper.find('[data-testid="cal-casing"] [data-testid="casing-title"]').setValue()
    await type(wrapper, 'cal-person', 'theo')
    await type(wrapper, 'cal-url-input', 'https://example.com/private/school.ics')
    await save(wrapper)

    expect(lastWrite()).toMatchObject({
      method: 'POST',
      url: '/api/settings/calendars',
      body: {
        id: 'school-term',
        name: 'School term',
        icon: '🎒',
        colour: 'transparent',
        casing: 'title',
        person: 'theo',
        detect_people: true,
        detect_in: ['title', 'description'],
        strip_names: false,
        rules: [],
        source: { type: 'ics', url: 'https://example.com/private/school.ics', poll_seconds: 120 },
      },
    })
    // The editor closes, says so, and the status cards are read again.
    expect(exists(wrapper, 'calendar-editor')).toBe(false)
    expect(text(wrapper, 'calendars-note')).toContain('School term')
    expect(wrapper.findAll('[data-testid="calendar-card"]')).toHaveLength(2)
  })

  it('stops the id following the name once it is typed, and never offers to change a saved calendar\'s', async () => {
    const wrapper = await mountPage()
    await click(wrapper, 'add-calendar')
    await flushPromises()
    await type(wrapper, 'cal-id', 'term')
    await type(wrapper, 'cal-name', 'School term')
    expect(input(wrapper, 'cal-id').value).toBe('term')
    await click(wrapper, 'editor-cancel')

    await openEditor(wrapper)
    expect(input(wrapper, 'cal-id').readOnly).toBe(true)
  })

  it('checks the form before asking the server: an address, an id in use, a short interval', async () => {
    const wrapper = await mountPage()
    await click(wrapper, 'add-calendar')
    await flushPromises()
    await type(wrapper, 'cal-id', 'family')
    await type(wrapper, 'cal-poll', '10')
    await type(wrapper, 'cal-poll-unit', 'seconds')
    await save(wrapper)

    expect(writes()).toHaveLength(0)
    expect(text(wrapper, 'field-error-id')).toContain('already used')
    expect(text(wrapper, 'secret-cal-url')).toContain('ICS address is needed')
    expect(text(wrapper, 'field-error-poll')).toContain('at least 30')
  })

  it('lets minutes be typed for the interval', async () => {
    const wrapper = await mountPage()
    await click(wrapper, 'add-calendar')
    await flushPromises()
    await type(wrapper, 'cal-id', 'slow')
    await type(wrapper, 'cal-url-input', 'https://x.test/a.ics')
    await type(wrapper, 'cal-poll', '15')
    await save(wrapper)

    expect((lastWrite()!.body as CalendarCreate).source).toEqual({ type: 'ics', url: 'https://x.test/a.ics', poll_seconds: 900 })
  })
})

describe('editing a calendar', () => {
  it('loads the calendar and the people, shows the host and never an address, and saves the whole calendar without one', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)

    expect(requests.some(request => request.url === '/api/settings/calendar-settings')).toBe(true)
    expect(requests.some(request => request.url === '/api/settings/people')).toBe(true)
    expect(input(wrapper, 'cal-name').value).toBe('Family')
    expect(text(wrapper, 'cal-url-state')).toBe('Set')
    expect(text(wrapper, 'cal-host')).toContain('calendar.google.com')
    expect(wrapper.findAll('input[type="password"]')).toHaveLength(0)
    expect(wrapper.find('[data-testid="calendar-editor"] [data-testid="save"]').attributes('disabled')).toBeDefined()

    await type(wrapper, 'cal-name', 'The family')
    expect(wrapper.find('[data-testid="calendar-editor"] [data-testid="unsaved"]').exists()).toBe(true)
    await save(wrapper)

    const write = lastWrite()!
    expect(write).toMatchObject({ method: 'PUT', url: '/api/settings/calendars/family' })
    expect(write.body).toEqual({
      name: 'The family',
      person: 'mum',
      icon: '🏠',
      detect_people: true,
      detect_in: ['title', 'description'],
      strip_names: false,
      rules: [{ match: 'swim', people: ['kids'], icon: '🏊' }, { from: '22:00', to: '06:00', icon: '🌙' }],
      source: { type: 'ics', poll_seconds: 120 },
    })
    expect(text(wrapper, 'calendars-note')).toBe('Saved The family. The calendar syncs again now.')
    expect(wrapper.find('[data-testid="calendar-name"]').text()).toContain('The family')
  })

  it('sends a new ICS address only once Replace has been pressed and one typed', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)

    await click(wrapper, 'cal-url-replace')
    await type(wrapper, 'cal-url-input', 'https://new.example.org/a.ics')
    await save(wrapper)

    expect((lastWrite()!.body as CalendarBody).source).toEqual({ type: 'ics', url: 'https://new.example.org/a.ics', poll_seconds: 120 })
    expect(JSON.stringify(wrapper.html())).not.toContain('new.example.org')
  })

  it('shows names for what detection does, and hides the options while it is off', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)

    expect(exists(wrapper, 'cal-strip')).toBe(true)
    await pick(wrapper, 'cal-detect-anywhere')
    await wrapper.find('[data-testid="cal-in-description"]').setValue(false)
    await click(wrapper, 'cal-strip')
    await save(wrapper)
    expect(lastWrite()!.body).toMatchObject({ detect_people: 'anywhere', detect_in: ['title'], strip_names: true })

    await openEditor(wrapper)
    await pick(wrapper, 'cal-detect-off')
    expect(exists(wrapper, 'cal-strip')).toBe(false)
    await save(wrapper)
    expect(lastWrite()!.body).toMatchObject({ detect_people: false })
  })

  it('switches to Home Assistant, and back needs an address again', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)

    await pick(wrapper, 'cal-source-homeassistant')
    expect(exists(wrapper, 'cal-entity')).toBe(true)
    expect(exists(wrapper, 'secret-cal-url')).toBe(false)
    await save(wrapper)
    expect(writes()).toHaveLength(0)
    expect(text(wrapper, 'field-error-entity')).toContain('calendar entity')

    await type(wrapper, 'cal-entity', 'calendar.family')
    await type(wrapper, 'cal-poll-unit', 'minutes')
    await save(wrapper)
    expect((lastWrite()!.body as CalendarBody).source).toEqual({ type: 'homeassistant', entity_id: 'calendar.family', poll_seconds: 300 })

    await openEditor(wrapper)
    expect(input(wrapper, 'cal-entity').value).toBe('calendar.family')
    await pick(wrapper, 'cal-source-ics')
    // Nothing is saved for it any more, so the box is open and the address needed.
    expect(exists(wrapper, 'cal-url-input')).toBe(true)
    await save(wrapper)
    expect(text(wrapper, 'secret-cal-url')).toContain('is needed')
  })

  it('turns Home Assistant off with a note when it is not set up', async () => {
    homeassistant = false
    const wrapper = await mountPage()
    await openEditor(wrapper)

    expect(wrapper.find('[data-testid="cal-source-homeassistant"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'cal-no-ha')).toContain('isn\'t set up')
  })
})

describe('rules', () => {
  it('are listed in order and can be added, edited, moved and removed', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)

    expect(wrapper.findAll('[data-testid="rule"]')).toHaveLength(2)
    expect(wrapper.findAll('[data-testid="rule-summary"]').map(summary => summary.text())).toEqual(['"swim"', '22:00 to 06:00'])
    expect(wrapper.find('[data-testid="rule-window-note"]').text()).toContain('The time an event starts')

    await click(wrapper, 'add-rule')
    const rules = () => wrapper.findAll('[data-testid="rule"]')
    expect(rules()).toHaveLength(3)
    await rules()[2]!.find('[data-testid="rule-match"]').setValue('choir')
    await rules()[2]!.find('[data-testid="rule-day-wed"]').setValue(true)
    await rules()[2]!.find('[data-testid="rule-day-mon"]').setValue(true)
    await rules()[2]!.find('[data-testid="rule-person-theo"]').setValue(true)
    await rules()[2]!.find('[data-testid="rule-person-kids"]').setValue(true)
    await rules()[2]!.find('[data-testid="rule-icon"]').setValue('🎵')

    await rules()[2]!.find('[data-testid="rule-up"]').trigger('click')
    await rules()[0]!.find('[data-testid="rule-remove"]').trigger('click')
    expect(rules()).toHaveLength(2)
    expect(rules()[0]!.find('[data-testid="rule-up"]').attributes('disabled')).toBeDefined()
    expect(rules()[1]!.find('[data-testid="rule-down"]').attributes('disabled')).toBeDefined()
    await save(wrapper)

    expect((lastWrite()!.body as CalendarBody).rules).toEqual([
      { match: 'choir', people: ['theo', 'kids'], icon: '🎵', days: ['mon', 'wed'] },
      { from: '22:00', to: '06:00', icon: '🌙' },
    ])
  })

  it('marks groups, and says a time window runs past midnight', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)

    const first = wrapper.findAll('[data-testid="rule"]')[0]!
    expect(first.find('[data-testid="rule-person-kids"]').element.closest('label')!.textContent).toContain('group')
    const second = wrapper.findAll('[data-testid="rule"]')[1]!
    expect(second.find('[data-testid="rule-window-note"]').text()).toContain('runs past midnight')
  })

  it('show the browser\'s own error for a pattern as it is typed', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)

    await wrapper.findAll('[data-testid="rule-match"]')[0]!.setValue('swim(')
    expect(wrapper.find('[data-testid="rule-error-match"]').text()).toMatch(/valid regular expression: .+/)
    await wrapper.findAll('[data-testid="rule-match"]')[0]!.setValue('swim|run')
    expect(wrapper.find('[data-testid="rule-error-match"]').exists()).toBe(false)
  })

  it('are checked before saving: they need people or an icon, and something to match on', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)

    await click(wrapper, 'add-rule')
    await save(wrapper)

    expect(writes()).toHaveLength(0)
    const messages = wrapper.findAll('[data-testid="rule"]')[2]!.findAll('[data-testid="rule-error-general"]').map(message => message.text())
    expect(messages).toHaveLength(2)
    expect(messages[0]).toContain('needs people, an icon or a casing')
    expect(messages[1]).toContain('something to match on')

    await wrapper.findAll('[data-testid="rule-from"]')[2]!.setValue('09:00')
    await save(wrapper)
    expect(wrapper.findAll('[data-testid="rule"]')[2]!.find('[data-testid="rule-error-to"]').text()).toContain('needed too')
  })
})

describe('removing a calendar', () => {
  it('asks first, then deletes it and says its events leave the wall', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)

    await click(wrapper, 'cal-remove')
    expect(writes()).toHaveLength(0)
    expect(wrapper.text()).toContain('its events leave the wall')
    await wrapper.find('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'DELETE', url: '/api/settings/calendars/family' })
    expect(exists(wrapper, 'calendar-editor')).toBe(false)
    expect(text(wrapper, 'calendars-note')).toContain('Removed Family')
    expect(wrapper.findAll('[data-testid="calendar-card"]')).toHaveLength(0)
  })

  it('does nothing when it is cancelled', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)
    await click(wrapper, 'cal-remove')
    await wrapper.find('[data-testid="confirm-cancel"]').trigger('click')

    expect(writes()).toHaveLength(0)
    expect(exists(wrapper, 'calendar-editor')).toBe(true)
  })
})

describe('a refused save', () => {
  it('puts each problem by its field and its rule, and the rest in notices', async () => {
    refuse = () => {
      throw failure(400, 'The calendar can\'t be saved', {
        fields: {
          'name': 'is already used by another calendar',
          'source.poll_seconds': 'must be at least 30',
          'rules[1].to': 'is missing',
          'rules[0].people[0]': 'is not a person or group',
          'rules[0].match': 'invalid regular expression: nothing to repeat',
        },
        problems: ['A calendar from Home Assistant needs Home Assistant set up'],
      })
    }
    const wrapper = await mountPage()
    await openEditor(wrapper)
    await type(wrapper, 'cal-name', 'Other')
    await save(wrapper)

    expect(text(wrapper, 'field-error-name')).toBe('Name is already used by another calendar')
    expect(text(wrapper, 'field-error-poll')).toContain('must be at least 30')
    const rules = wrapper.findAll('[data-testid="rule"]')
    expect(rules[0]!.find('[data-testid="rule-error-people"]').text()).toBe('People is not a person or group')
    expect(rules[0]!.find('[data-testid="rule-error-match"]').text()).toContain('nothing to repeat')
    expect(rules[1]!.find('[data-testid="rule-error-to"]').text()).toBe('To is missing')
    expect(text(wrapper, 'editor-problem')).toContain('needs Home Assistant')
    // Nothing was saved, so the editor stays open with what was typed.
    expect(input(wrapper, 'cal-name').value).toBe('Other')
    expect(exists(wrapper, 'calendars-note')).toBe(false)
  })

  it('says when the server can\'t be reached', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)
    await type(wrapper, 'cal-name', 'Other')
    fetchMock.mockImplementation(async () => { throw new TypeError('Failed to fetch') })
    await save(wrapper)

    expect(text(wrapper, 'editor-outcome')).toBe('Couldn\'t reach the server')
  })
})

describe('the PIN', () => {
  it('is asked for when a save is refused for want of one, and the save goes through once it is accepted', async () => {
    serverPin = '4821'
    const wrapper = await mountPage()
    await openEditor(wrapper)
    await type(wrapper, 'cal-name', 'The family')
    await save(wrapper)

    expect(wrapper.find('[data-testid="pin-dialog"]').exists()).toBe(true)
    expect(writes()).toHaveLength(1)
    expect(exists(wrapper, 'calendars-note')).toBe(false)

    await type(wrapper, 'pin-input', '4821')
    await wrapper.find('[data-testid="pin-dialog"] form').trigger('submit')
    await flushPromises()

    expect(localStorage.getItem(PIN_KEY)).toBe('4821')
    expect(writes().at(-1)).toMatchObject({ method: 'PUT', url: '/api/settings/calendars/family', pin: '4821' })
    expect(text(wrapper, 'calendars-note')).toContain('Saved The family')
  })
})

describe('the Code view', () => {
  it('shows the body as YAML, without the address, and what is typed there is the form', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)
    await click(wrapper, 'editor-mode-code')
    await flushPromises()

    const code = wrapper.find('[data-testid="code-text"]')
    const shown = (code.element as HTMLTextAreaElement).value
    expect(shown).toContain('person: mum')
    expect(shown).toContain('match: swim')
    expect(shown).not.toContain('url:')
    expect(shown).not.toContain('id:')

    await code.setValue(shown.replace('poll_seconds: 120', 'poll_seconds: 600').replace('name: Family', 'name: Code family'))
    await click(wrapper, 'editor-mode-form')
    expect(input(wrapper, 'cal-name').value).toBe('Code family')
    expect(input(wrapper, 'cal-poll').value).toBe('10')
    await save(wrapper)
    expect(lastWrite()!.body).toMatchObject({ name: 'Code family', source: { type: 'ics', poll_seconds: 600 } })
  })

  it('shows a typed address, and says what the schema refuses', async () => {
    const wrapper = await mountPage()
    await openEditor(wrapper)
    await click(wrapper, 'cal-url-replace')
    await type(wrapper, 'cal-url-input', 'https://x.test/a.ics')
    await click(wrapper, 'editor-mode-code')
    await flushPromises()

    const code = wrapper.find('[data-testid="code-text"]')
    expect((code.element as HTMLTextAreaElement).value).toContain('url: https://x.test/a.ics')
    await code.setValue('person: mum\nsource:\n  type: ics\n  poll_seconds: 5\n')
    expect(wrapper.find('[data-testid="code-problems"]').text()).toContain('source.poll_seconds')
  })

  it('has an id for a new calendar', async () => {
    const wrapper = await mountPage()
    await click(wrapper, 'add-calendar')
    await flushPromises()
    await type(wrapper, 'cal-name', 'School')
    await click(wrapper, 'editor-mode-code')
    await flushPromises()

    expect((wrapper.find('[data-testid="code-text"]').element as HTMLTextAreaElement).value).toContain('id: school')
  })
})
