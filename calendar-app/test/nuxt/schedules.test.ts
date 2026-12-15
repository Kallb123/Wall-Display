import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SchedulesManager from '~/components/schedules/SchedulesManager.vue'
import WeekStrip from '~/components/schedules/WeekStrip.vue'
import { PIN_ERRORS, PIN_HEADER } from '../../shared/remote'
import { scheduleInputSchema } from '../../shared/schedules'
import type { Schedule, ScheduleEntry } from '../../shared/schedules'

// The Schedules tab's manager and editor (PR P.4) against a pretend server:
// `$fetch` answers as the /api/schedules routes do (shared/schedules.ts,
// server/api/schedules) and records every write. The pure helpers are in
// test/unit/display/scheduleEditor.test.ts and the looks in test/visual.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

// Mon 14 Dec 2026, 06:31 in London (GMT): a minute into the morning agenda.
const NOW = new Date('2026-12-14T06:31:00Z')

const morning = (): ScheduleEntry => ({ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '06:30', to: '08:30', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 120 }, { view: 'month', seconds: 180 }] } })
const night = (): ScheduleEntry => ({ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '22:30', to: '06:30', action: { type: 'screen_off', wake_on_presence: false } })

const kitchenWeek = (): Schedule => ({ id: 'kitchen-week', name: 'Kitchen week', overrides: [], entries: [morning(), night()] })
const holiday = (): Schedule => ({ id: 'holiday', name: 'Holiday', overrides: [], entries: [{ days: ['sat', 'sun'], from: '08:00', to: '18:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 600 }] } }] })

const LAYOUTS = [{ id: 'kitchen', name: 'Kitchen wall' }, { id: 'planner', name: 'Planner' }]
const DISPLAYS = [{ id: 'hallway', name: 'Hallway', schedule: 'kitchen-week' }, { id: 'kitchen', name: 'Kitchen', schedule: 'kitchen-week' }, { id: 'porch', name: 'Porch', schedule: null }]

/** A failed request as `$fetch` throws it: the status, and the body the server's errors carry. */
function refusal(status: number, message: string) {
  return Object.assign(new Error(`${status}`), { statusCode: status, data: { statusCode: status, message } })
}

let library: Schedule[]
let writes: { method: string, url: string, body: unknown, pin: string | null }[]
let pin: string | null
let reachable: boolean
/** Names the pretend server refuses with a 400, and the 409 for one it has. */
const REJECTED = 'Reject me'

interface Options { method?: string, body?: unknown, headers?: Record<string, string> }

const slug = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

async function server(url: string, options: Options = {}) {
  const method = options.method ?? 'GET'
  const sentPin = options.headers?.[PIN_HEADER] ?? null
  if (url === '/api/schedules' && method === 'GET') {
    if (!reachable) throw new TypeError('Failed to fetch')
    return structuredClone(library)
  }
  if (url === '/api/remote') return { pin_required: pin !== null }
  if (url === '/api/remote/pin') {
    if (sentPin !== pin) throw refusal(401, PIN_ERRORS.wrong)
    return undefined
  }
  if (url.startsWith('/api/schedules')) {
    writes.push({ method, url, body: options.body, pin: sentPin })
    if (pin !== null && sentPin !== pin) throw refusal(401, sentPin ? PIN_ERRORS.wrong : PIN_ERRORS.missing)
    const id = url.split('/')[3]
    if (method === 'DELETE') {
      library = library.filter(schedule => schedule.id !== id)
      return undefined
    }
    if (url.endsWith('/duplicate')) {
      const original = library.find(schedule => schedule.id === id)!
      const copy: Schedule = { ...structuredClone(original), id: `copy-of-${original.id}`, name: `Copy of ${original.name}` }
      library.push(copy)
      return structuredClone(copy)
    }
    const parsed = scheduleInputSchema.safeParse(options.body)
    if (!parsed.success) throw refusal(400, `${parsed.error.issues[0]!.path.join('.')} ${parsed.error.issues[0]!.message}`)
    if (parsed.data.name === REJECTED) throw refusal(400, 'entries.0.action.steps.0.layout names a layout that does not exist')
    if (library.some(schedule => schedule.id !== id && schedule.name.toLowerCase() === parsed.data.name.toLowerCase())) throw refusal(409, `There is already a schedule called "${parsed.data.name}"`)
    if (method === 'PUT') {
      const found = library.find(schedule => schedule.id === id)!
      Object.assign(found, parsed.data)
      return structuredClone(found)
    }
    if (method === 'POST') {
      const created: Schedule = { id: slug(parsed.data.name), ...parsed.data }
      library.push(created)
      return structuredClone(created)
    }
  }
  throw refusal(404, `Not found: ${url}`)
}

const mounted: { unmount: () => void }[] = []

async function mountManager(props: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(SchedulesManager, { props: { displays: DISPLAYS, layouts: LAYOUTS, photosConfigured: true, photoFeeds: null, timeZone: 'Europe/London', ...props } })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof mountManager>>

beforeEach(() => {
  fetchMock.mockImplementation(server)
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  library = [kitchenWeek(), holiday()]
  writes = []
  pin = null
  reachable = true
  localStorage.clear()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const tid = (wrapper: Wrapper, testid: string) => wrapper.find(`[data-testid="${testid}"]`)
const click = async (wrapper: Wrapper, testid: string) => {
  await tid(wrapper, testid).trigger('click')
  await flushPromises()
}
/** Presses Save: the form is submitted, as a browser does for its submit button (a form that is not in the document, as under test, is not submitted by a click). */
const submit = async (wrapper: Wrapper) => {
  await tid(wrapper, 'schedule-editor').trigger('submit')
  await flushPromises()
}
const entryCards = (wrapper: Wrapper) => wrapper.findAll('[data-testid="schedule-entry"]')
const entry = (wrapper: Wrapper, index = 0) => entryCards(wrapper)[index]!
const inEntry = (wrapper: Wrapper, index: number, testid: string) => entry(wrapper, index).find(`[data-testid="${testid}"]`)
const stepRows = (wrapper: Wrapper, index = 0) => entry(wrapper, index).findAll('[data-testid="schedule-step"]')
const pressed = (wrapper: Wrapper, index: number) => entry(wrapper, index).findAll('[data-testid^="day-"]').filter(chip => chip.attributes('aria-pressed') === 'true').map(chip => chip.attributes('data-testid')!.slice(4))
/** A time box fires `change`, as a browser does once the person has finished with it. */
async function setTime(wrapper: Wrapper, index: number, testid: 'entry-from' | 'entry-to', value: string) {
  const input = inEntry(wrapper, index, testid)
  ;(input.element as HTMLInputElement).value = value
  await input.trigger('change')
}
async function setNumber(wrapper: Wrapper, index: number, stepIndex: number, testid: 'step-minutes' | 'step-seconds', value: string) {
  const input = stepRows(wrapper, index)[stepIndex]!.find(`[data-testid="${testid}"]`)
  ;(input.element as HTMLInputElement).value = value
  await input.trigger('change')
}
const saveDisabled = (wrapper: Wrapper) => tid(wrapper, 'schedule-save').attributes('disabled') !== undefined
const lastBody = () => writes.at(-1)!.body as { name: string, entries: ScheduleEntry[] }

describe('the list', () => {
  it('lists the schedules and opens the first in the editor', async () => {
    const wrapper = await mountManager()

    expect(wrapper.findAll('[data-testid="schedule-row"]').map(row => row.attributes('data-id'))).toEqual(['kitchen-week', 'holiday'])
    expect((tid(wrapper, 'schedule-name').element as HTMLInputElement).value).toBe('Kitchen week')
    expect(wrapper.findAll('[data-testid="schedule-row"]')[0]!.attributes('aria-current')).toBe('true')
    expect(entryCards(wrapper)).toHaveLength(2)
  })

  it('says which displays run a schedule in a chip, and counts the entries of one nobody runs', async () => {
    const wrapper = await mountManager()
    const [first, second] = wrapper.findAll('[data-testid="schedule-row"]')

    expect(first!.find('[data-testid="running-on"]').text()).toBe('Runs on Hallway and Kitchen')
    expect(second!.find('[data-testid="running-on"]').exists()).toBe(false)
    expect(second!.text()).toContain('1 entry')
  })

  it('says one display on its own, with no and', async () => {
    const wrapper = await mountManager({ displays: [{ id: 'porch', name: 'Porch', schedule: 'holiday' }] })

    expect(wrapper.findAll('[data-testid="schedule-row"]')[1]!.find('[data-testid="running-on"]').text()).toBe('Runs on Porch')
  })

  it('says there are none, and opens nothing, with an empty library', async () => {
    library = []
    const wrapper = await mountManager()

    expect(tid(wrapper, 'list-empty').exists()).toBe(true)
    expect(tid(wrapper, 'nothing-selected').exists()).toBe(true)
    expect(tid(wrapper, 'schedule-editor').exists()).toBe(false)
  })

  it('says when the server can\'t be reached', async () => {
    reachable = false
    const wrapper = await mountManager()

    expect(tid(wrapper, 'unreachable').exists()).toBe(true)
  })

  it('opens another schedule when its row is chosen', async () => {
    const wrapper = await mountManager()

    await wrapper.findAll('[data-testid="schedule-row"]')[1]!.trigger('click')
    await flushPromises()

    expect((tid(wrapper, 'schedule-name').element as HTMLInputElement).value).toBe('Holiday')
    expect(entryCards(wrapper)).toHaveLength(1)
  })

  it('in its compact form shows the list and the editor in turn', async () => {
    const wrapper = await mountManager({ compact: true })

    expect(tid(wrapper, 'schedule-editor').exists()).toBe(false)
    await wrapper.findAll('[data-testid="schedule-row"]')[0]!.trigger('click')
    await flushPromises()
    expect(tid(wrapper, 'schedules-list').exists()).toBe(false)
    expect(tid(wrapper, 'schedule-editor').exists()).toBe(true)

    await click(wrapper, 'schedules-back')

    expect(tid(wrapper, 'schedules-list').exists()).toBe(true)
  })
})

describe('the editor', () => {
  it('shows each entry\'s days, window, kind and steps', async () => {
    const wrapper = await mountManager()

    expect(entry(wrapper, 0).find('h3').text()).toContain('Weekdays 06:30–08:30')
    expect(entry(wrapper, 0).find('h3').text()).toContain('Agenda 2 min → Month 3 min')
    expect(pressed(wrapper, 0)).toEqual(['mon', 'tue', 'wed', 'thu', 'fri'])
    expect(entry(wrapper, 0).find('[data-testid="preset-weekdays"]').attributes('aria-pressed')).toBe('true')
    expect((inEntry(wrapper, 0, 'entry-from').element as HTMLInputElement).value).toBe('06:30')
    expect((inEntry(wrapper, 0, 'entry-to').element as HTMLInputElement).value).toBe('08:30')
    expect(inEntry(wrapper, 0, 'kind-playlist').attributes('aria-pressed')).toBe('true')
    expect(stepRows(wrapper, 0)).toHaveLength(2)
    expect((stepRows(wrapper, 0)[0]!.find('[data-testid="step-view"]').element as HTMLSelectElement).value).toBe('agenda')
    expect((stepRows(wrapper, 0)[0]!.find('[data-testid="step-minutes"]').element as HTMLInputElement).value).toBe('2')
    expect((stepRows(wrapper, 0)[0]!.find('[data-testid="step-seconds"]').element as HTMLInputElement).value).toBe('0')

    expect(inEntry(wrapper, 1, 'kind-screen_off').attributes('aria-pressed')).toBe('true')
    expect(inEntry(wrapper, 1, 'past-midnight').text()).toBe('Ends at 06:30 the next day.')
    expect(inEntry(wrapper, 1, 'wake-on-presence').attributes('aria-checked')).toBe('false')
    expect(stepRows(wrapper, 1)).toHaveLength(0)
  })

  it('keeps Save off while nothing has changed, and then sends the change as a PUT with the body trimmed and the days in order', async () => {
    const wrapper = await mountManager()
    expect(saveDisabled(wrapper)).toBe(true)
    expect(tid(wrapper, 'unsaved').exists()).toBe(false)

    await tid(wrapper, 'schedule-name').setValue('  Kitchen week 2  ')
    expect(saveDisabled(wrapper)).toBe(false)
    expect(tid(wrapper, 'unsaved').text()).toBe('Unsaved changes')
    await submit(wrapper)

    expect(writes).toEqual([{ method: 'PUT', url: '/api/schedules/kitchen-week', body: { name: 'Kitchen week 2', entries: [morning(), night()], overrides: [] }, pin: null }])
    expect(tid(wrapper, 'schedules-note').text()).toBe('Saved. Hallway and Kitchen follow it from now.')
    expect(saveDisabled(wrapper)).toBe(true)
  })

  it('says Saved with a pointer to the Displays tab for a schedule nobody runs', async () => {
    const wrapper = await mountManager()
    await wrapper.findAll('[data-testid="schedule-row"]')[1]!.trigger('click')
    await flushPromises()

    await tid(wrapper, 'schedule-name').setValue('Holiday home')
    await submit(wrapper)

    expect(tid(wrapper, 'schedules-note').text()).toBe('Saved. Choose it for a display on the Displays tab.')
  })

  it('sends the days as they were picked, in week order', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'add-entry')
    // Out of the way of the morning's window, so the new entry clashes with nothing.
    await setTime(wrapper, 2, 'entry-from', '09:00')
    await setTime(wrapper, 2, 'entry-to', '10:00')
    await inEntry(wrapper, 2, 'preset-weekends').trigger('click')
    await inEntry(wrapper, 2, 'day-mon').trigger('click')
    expect(pressed(wrapper, 2)).toEqual(['mon', 'sat', 'sun'])
    await inEntry(wrapper, 2, 'day-sun').trigger('click')
    await submit(wrapper)

    expect(lastBody().entries[2]!.days).toEqual(['mon', 'sat'])
  })

  describe('days', () => {
    it('toggles a day chip', async () => {
      const wrapper = await mountManager()

      await inEntry(wrapper, 0, 'day-fri').trigger('click')
      expect(pressed(wrapper, 0)).toEqual(['mon', 'tue', 'wed', 'thu'])
      expect(inEntry(wrapper, 0, 'preset-weekdays').attributes('aria-pressed')).toBe('false')
      expect(entry(wrapper, 0).find('h3').text()).toContain('Mon to Thu 06:30–08:30')

      await inEntry(wrapper, 0, 'day-sat').trigger('click')
      expect(pressed(wrapper, 0)).toEqual(['mon', 'tue', 'wed', 'thu', 'sat'])
    })

    it('sets the days with the presets', async () => {
      const wrapper = await mountManager()

      await inEntry(wrapper, 0, 'preset-weekends').trigger('click')
      expect(pressed(wrapper, 0)).toEqual(['sat', 'sun'])
      expect(inEntry(wrapper, 0, 'preset-weekends').attributes('aria-pressed')).toBe('true')
      expect(inEntry(wrapper, 0, 'preset-weekdays').attributes('aria-pressed')).toBe('false')

      await inEntry(wrapper, 0, 'preset-every-day').trigger('click')
      expect(pressed(wrapper, 0)).toHaveLength(7)
      expect(inEntry(wrapper, 0, 'preset-every-day').attributes('aria-pressed')).toBe('true')
    })

    it('asks for a day when the last is turned off, and keeps Save off', async () => {
      const wrapper = await mountManager()
      await inEntry(wrapper, 0, 'preset-weekends').trigger('click')
      await inEntry(wrapper, 0, 'day-sat').trigger('click')
      await inEntry(wrapper, 0, 'day-sun').trigger('click')

      expect(pressed(wrapper, 0)).toEqual([])
      expect(inEntry(wrapper, 0, 'days-error').text()).toBe('Pick at least one day.')
      expect(entry(wrapper, 0).find('h3').text()).toContain('No days 06:30–08:30')
      expect(saveDisabled(wrapper)).toBe(true)
    })
  })

  describe('times', () => {
    it('changes the start and the end, and sends them', async () => {
      const wrapper = await mountManager()

      await setTime(wrapper, 0, 'entry-from', '06:45')
      await setTime(wrapper, 0, 'entry-to', '09:00')
      expect(entry(wrapper, 0).find('h3').text()).toContain('Weekdays 06:45–09:00')
      await submit(wrapper)

      expect(lastBody().entries[0]).toMatchObject({ from: '06:45', to: '09:00' })
    })

    it('says a window that ends before it starts runs past midnight, and not otherwise', async () => {
      const wrapper = await mountManager()
      expect(inEntry(wrapper, 0, 'past-midnight').exists()).toBe(false)

      await setTime(wrapper, 0, 'entry-to', '06:00')

      expect(inEntry(wrapper, 0, 'past-midnight').text()).toBe('Ends at 06:00 the next day.')
    })

    it('refuses a window that ends when it starts', async () => {
      const wrapper = await mountManager()

      await setTime(wrapper, 0, 'entry-to', '06:30')

      expect(inEntry(wrapper, 0, 'time-error').text()).toBe('The window must end at another time than it starts.')
      expect(saveDisabled(wrapper)).toBe(true)
    })

    it('asks for a time when a box is cleared', async () => {
      const wrapper = await mountManager()

      await setTime(wrapper, 0, 'entry-from', '')

      expect(inEntry(wrapper, 0, 'time-error').text()).toBe('Give the start and end as 24-hour times, like 06:30 and 22:00.')
      expect(saveDisabled(wrapper)).toBe(true)
    })
  })

  describe('the kind of entry', () => {
    it('switches a playlist to Screen off, and back to a fresh playlist', async () => {
      const wrapper = await mountManager()

      await click(wrapper, 'kind-screen_off')
      expect(inEntry(wrapper, 0, 'kind-screen_off').attributes('aria-pressed')).toBe('true')
      expect(stepRows(wrapper, 0)).toHaveLength(0)
      expect(inEntry(wrapper, 0, 'wake-on-presence').exists()).toBe(true)
      expect(entry(wrapper, 0).find('h3').text()).toContain('Screen off')

      await inEntry(wrapper, 0, 'kind-playlist').trigger('click')
      expect(stepRows(wrapper, 0)).toHaveLength(1)
      expect((stepRows(wrapper, 0)[0]!.find('[data-testid="step-view"]').element as HTMLSelectElement).value).toBe('month')
      expect((stepRows(wrapper, 0)[0]!.find('[data-testid="step-minutes"]').element as HTMLInputElement).value).toBe('5')
    })

    it('sends a screen-off entry', async () => {
      const wrapper = await mountManager()

      await inEntry(wrapper, 0, 'kind-screen_off').trigger('click')
      await submit(wrapper)

      expect(lastBody().entries[0]!.action).toEqual({ type: 'screen_off', wake_on_presence: false })
    })

    it('turns waking for presence on and off', async () => {
      const wrapper = await mountManager()

      await inEntry(wrapper, 1, 'wake-on-presence').trigger('click')
      expect(inEntry(wrapper, 1, 'wake-on-presence').attributes('aria-checked')).toBe('true')
      expect(entry(wrapper, 1).find('h3').text()).toContain('Screen off (wakes for someone there)')
      await submit(wrapper)
      expect(lastBody().entries[1]!.action).toEqual({ type: 'screen_off', wake_on_presence: true })

      await inEntry(wrapper, 1, 'wake-on-presence').trigger('click')
      expect(inEntry(wrapper, 1, 'wake-on-presence').attributes('aria-checked')).toBe('false')
    })
  })

  describe('entries', () => {
    it('adds an entry with the defaults, which clashes until it is moved', async () => {
      const wrapper = await mountManager()

      await click(wrapper, 'add-entry')

      expect(entryCards(wrapper)).toHaveLength(3)
      expect(entry(wrapper, 2).find('h3').text()).toContain('Every day 07:00–22:00')
      expect(entry(wrapper, 2).find('h3').text()).toContain('Month 5 min')
    })

    it('removes an entry', async () => {
      const wrapper = await mountManager()

      await inEntry(wrapper, 0, 'remove-entry').trigger('click')
      await submit(wrapper)

      expect(entryCards(wrapper)).toHaveLength(1)
      expect(lastBody().entries).toEqual([night()])
    })

    it('can have none, which it says, and saves', async () => {
      const wrapper = await mountManager()
      await inEntry(wrapper, 0, 'remove-entry').trigger('click')
      await inEntry(wrapper, 0, 'remove-entry').trigger('click')

      expect(tid(wrapper, 'entries-empty').exists()).toBe(true)
      await submit(wrapper)

      expect(lastBody().entries).toEqual([])
    })

    it('stops adding at 50', async () => {
      library = [{ id: 'many', name: 'Many', overrides: [], entries: Array.from({ length: 50 }, (_, index) => ({ days: [(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const)[index % 7]!], from: `${String(Math.floor(index / 7)).padStart(2, '0')}:00`, to: `${String(Math.floor(index / 7)).padStart(2, '0')}:30`, action: { type: 'screen_off' as const, wake_on_presence: false } })) }]
      const wrapper = await mountManager()

      expect(entryCards(wrapper)).toHaveLength(50)
      expect(tid(wrapper, 'add-entry').attributes('disabled')).toBeDefined()
    })
  })

  describe('steps', () => {
    it('adds a step', async () => {
      const wrapper = await mountManager()

      await inEntry(wrapper, 0, 'add-step').trigger('click')
      expect(stepRows(wrapper, 0)).toHaveLength(3)
      await submit(wrapper)

      expect((lastBody().entries[0]!.action as { steps: unknown[] }).steps).toEqual([{ view: 'agenda', seconds: 120 }, { view: 'month', seconds: 180 }, { view: 'month', seconds: 300 }])
    })

    it('stops adding at 20 steps', async () => {
      const wrapper = await mountManager()
      for (let count = 2; count < 20; count++) await inEntry(wrapper, 0, 'add-step').trigger('click')

      expect(stepRows(wrapper, 0)).toHaveLength(20)
      expect(inEntry(wrapper, 0, 'add-step').attributes('disabled')).toBeDefined()
    })

    it('moves a step up and down, and not off either end', async () => {
      const wrapper = await mountManager()
      const views = () => stepRows(wrapper, 0).map(row => (row.find('[data-testid="step-view"]').element as HTMLSelectElement).value)

      expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-up"]').attributes('disabled')).toBeDefined()
      expect(stepRows(wrapper, 0)[1]!.find('[data-testid="step-down"]').attributes('disabled')).toBeDefined()

      await stepRows(wrapper, 0)[1]!.find('[data-testid="step-up"]').trigger('click')
      expect(views()).toEqual(['month', 'agenda'])
      await stepRows(wrapper, 0)[0]!.find('[data-testid="step-down"]').trigger('click')
      expect(views()).toEqual(['agenda', 'month'])
      expect(saveDisabled(wrapper)).toBe(true)

      await stepRows(wrapper, 0)[0]!.find('[data-testid="step-down"]').trigger('click')
      await submit(wrapper)
      expect((lastBody().entries[0]!.action as { steps: { view: string }[] }).steps.map(step => step.view)).toEqual(['month', 'agenda'])
    })

    it('removes a step, but never the last', async () => {
      const wrapper = await mountManager()

      await stepRows(wrapper, 0)[0]!.find('[data-testid="step-remove"]').trigger('click')
      expect(stepRows(wrapper, 0)).toHaveLength(1)
      expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-remove"]').attributes('disabled')).toBeDefined()
      await submit(wrapper)

      expect((lastBody().entries[0]!.action as { steps: unknown[] }).steps).toEqual([{ view: 'month', seconds: 180 }])
    })

    it('offers the views, with Custom because there are layouts', async () => {
      const wrapper = await mountManager()
      const options = stepRows(wrapper, 0)[0]!.findAll('[data-testid="step-view"] option').map(option => option.element.getAttribute('value'))

      expect(options).toEqual(['month', 'week', 'week_parts', 'week_photo', 'agenda', 'photo', 'night', 'custom'].filter(view => options.includes(view)))
      expect(options).toContain('custom')
    })

    it('leaves Custom out when there are no layouts', async () => {
      const wrapper = await mountManager({ layouts: [] })

      expect(stepRows(wrapper, 0)[0]!.findAll('[data-testid="step-view"] option').map(option => option.element.getAttribute('value'))).not.toContain('custom')
    })

    it('changes a step\'s view', async () => {
      const wrapper = await mountManager()

      await stepRows(wrapper, 0)[0]!.find('[data-testid="step-view"]').setValue('week')
      await submit(wrapper)

      expect((lastBody().entries[0]!.action as { steps: unknown[] }).steps[0]).toEqual({ view: 'week', seconds: 120 })
    })

    it('picks the first layout when the view becomes custom, and lets another be chosen', async () => {
      const wrapper = await mountManager()
      const row = () => stepRows(wrapper, 0)[0]!
      expect(row().find('[data-testid="step-layout"]').exists()).toBe(false)

      await row().find('[data-testid="step-view"]').setValue('custom')
      expect((row().find('[data-testid="step-layout"]').element as HTMLSelectElement).value).toBe('kitchen')
      expect(row().findAll('[data-testid="step-layout"] option').map(option => option.text())).toEqual(['Kitchen wall', 'Planner'])
      expect(entry(wrapper, 0).find('h3').text()).toContain('Kitchen wall 2 min')

      await row().find('[data-testid="step-layout"]').setValue('planner')
      await submit(wrapper)

      expect((lastBody().entries[0]!.action as { steps: unknown[] }).steps[0]).toEqual({ view: 'custom', layout: 'planner', seconds: 120 })
    })

    it('takes the layout away again when the view goes back from custom', async () => {
      const wrapper = await mountManager()
      const row = () => stepRows(wrapper, 0)[0]!

      await row().find('[data-testid="step-view"]').setValue('custom')
      await row().find('[data-testid="step-view"]').setValue('agenda')

      expect(row().find('[data-testid="step-layout"]').exists()).toBe(false)
      expect(saveDisabled(wrapper)).toBe(true)
    })

    it('marks a custom step whose layout has been deleted, and keeps Save off', async () => {
      library = [{ id: 'gone', name: 'Gone', overrides: [], entries: [{ days: ['mon'], from: '07:00', to: '08:00', action: { type: 'playlist', steps: [{ view: 'custom', layout: 'deleted-layout', seconds: 60 }] } }] }]
      const wrapper = await mountManager()
      await tid(wrapper, 'schedule-name').setValue('Gone 2')

      expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-error"]').text()).toBe('That layout no longer exists. Pick another.')
      expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-layout"] option[disabled]').text()).toBe('deleted-layout (deleted)')
      expect(saveDisabled(wrapper)).toBe(true)

      await stepRows(wrapper, 0)[0]!.find('[data-testid="step-layout"]').setValue('kitchen')

      expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-error"]').exists()).toBe(false)
      expect(saveDisabled(wrapper)).toBe(false)
    })

    it('says to add a layout when there are none and the step is custom', async () => {
      library = [{ id: 'bare', name: 'Bare', overrides: [], entries: [{ days: ['mon'], from: '07:00', to: '08:00', action: { type: 'playlist', steps: [{ view: 'custom', seconds: 60 }] } }] }]
      const wrapper = await mountManager({ layouts: [] })

      expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-error"]').text()).toBe('Pick a layout. There are none yet: add one on the Layouts tab.')
      expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-layout"] option').text()).toBe('Pick a layout')
    })

    it('marks a photo view when no photo source is set up', async () => {
      library = [holiday()]
      const wrapper = await mountManager({ photosConfigured: false })
      await tid(wrapper, 'schedule-name').setValue('Holiday 2')

      expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-error"]').text()).toBe('No photo source is set up, so this view would have nothing to show.')
      expect(saveDisabled(wrapper)).toBe(true)
    })

    describe('the photo feed', () => {
      const feeds = [{ id: 'immich', name: 'Immich', source: 'immich' }, { id: 'local', name: 'Local folder', source: 'local' }]

      it('is left out while the feeds are not known, and for a view with no photos', async () => {
        const wrapper = await mountManager()
        expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-feed"]').exists()).toBe(false)

        const known = await mountManager({ photoFeeds: feeds })
        expect(stepRows(known, 0)[0]!.find('[data-testid="step-feed"]').exists()).toBe(false)
      })

      it('lets a photo step pick a feed and go back to the default', async () => {
        library = [holiday()]
        const wrapper = await mountManager({ photoFeeds: feeds })
        const feed = () => stepRows(wrapper, 0)[0]!.find('[data-testid="step-feed"]')
        const labels = feed().findAll('option').map(option => option.text())
        expect(labels).toHaveLength(3)
        expect(labels).toContain('Immich')

        await feed().setValue(String(labels.indexOf('Immich')))
        await submit(wrapper)
        expect((lastBody().entries[0]!.action as { steps: unknown[] }).steps[0]).toEqual({ view: 'photo', seconds: 600, photo_feed: 'immich' })

        await feed().setValue('0')
        await submit(wrapper)
        expect((lastBody().entries[0]!.action as { steps: unknown[] }).steps[0]).toEqual({ view: 'photo', seconds: 600 })
      })
    })

    describe('the duration boxes', () => {
      it('change the length by minutes and seconds', async () => {
        const wrapper = await mountManager()

        await setNumber(wrapper, 0, 0, 'step-minutes', '3')
        await setNumber(wrapper, 0, 0, 'step-seconds', '45')
        expect(entry(wrapper, 0).find('h3').text()).toContain('Agenda 3 min 45 s')
        await submit(wrapper)

        expect((lastBody().entries[0]!.action as { steps: { seconds: number }[] }).steps[0]!.seconds).toBe(225)
      })

      it('count a blank box as 0', async () => {
        const wrapper = await mountManager()

        await setNumber(wrapper, 0, 0, 'step-seconds', '45')
        await setNumber(wrapper, 0, 0, 'step-minutes', '')

        expect((stepRows(wrapper, 0)[0]!.find('[data-testid="step-minutes"]').element as HTMLInputElement).value).toBe('0')
        expect(entry(wrapper, 0).find('h3').text()).toContain('Agenda 45 s')
      })

      it('say a step under 30 seconds is too short, and keep Save off', async () => {
        const wrapper = await mountManager()

        await setNumber(wrapper, 0, 0, 'step-minutes', '0')
        await setNumber(wrapper, 0, 0, 'step-seconds', '20')

        expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-error"]').text()).toBe('A step lasts at least 30 seconds.')
        expect(saveDisabled(wrapper)).toBe(true)
      })

      it('say a step over a day is too long', async () => {
        const wrapper = await mountManager()

        await setNumber(wrapper, 0, 0, 'step-minutes', '1441')

        expect(stepRows(wrapper, 0)[0]!.find('[data-testid="step-error"]').text()).toBe('A step lasts at most a day (1440 minutes).')
        expect(saveDisabled(wrapper)).toBe(true)
      })
    })
  })

  describe('the name', () => {
    it('says nothing about an empty name on a new schedule until something is typed', async () => {
      const wrapper = await mountManager()
      await click(wrapper, 'add-schedule')

      expect(tid(wrapper, 'schedule-name-error').exists()).toBe(false)
      expect(saveDisabled(wrapper)).toBe(true)

      await tid(wrapper, 'schedule-name').setValue('x')
      expect(tid(wrapper, 'schedule-name-error').exists()).toBe(false)
      await tid(wrapper, 'schedule-name').setValue('x'.repeat(61))
      expect(tid(wrapper, 'schedule-name-error').text()).toBe('Name must be at most 60 characters')
    })

    it('says an emptied name of a saved schedule is needed', async () => {
      const wrapper = await mountManager()

      await tid(wrapper, 'schedule-name').setValue('')

      expect(tid(wrapper, 'schedule-name-error').text()).toBe('Name is needed')
      expect(saveDisabled(wrapper)).toBe(true)
    })

    it('says a name over 60 characters is too long', async () => {
      const wrapper = await mountManager()

      await tid(wrapper, 'schedule-name').setValue('x'.repeat(61))

      expect(tid(wrapper, 'schedule-name-error').text()).toBe('Name must be at most 60 characters')
      expect(saveDisabled(wrapper)).toBe(true)
    })

    it.each(['holiday', 'HOLIDAY', ' Holiday '])('says %j is taken by another schedule, in any case', async (name) => {
      const wrapper = await mountManager()

      await tid(wrapper, 'schedule-name').setValue(name)

      expect(tid(wrapper, 'schedule-name-error').text()).toBe('Name is taken by another schedule')
      expect(saveDisabled(wrapper)).toBe(true)
    })

    it('lets a schedule keep its own name in another case', async () => {
      const wrapper = await mountManager()

      await tid(wrapper, 'schedule-name').setValue('KITCHEN WEEK')

      expect(tid(wrapper, 'schedule-name-error').exists()).toBe(false)
      expect(saveDisabled(wrapper)).toBe(false)
    })
  })

  describe('overlaps', () => {
    async function clash() {
      const wrapper = await mountManager()
      await click(wrapper, 'add-entry')
      await entry(wrapper, 2).find('[data-testid="preset-weekdays"]').trigger('click')
      await setTime(wrapper, 2, 'entry-from', '08:00')
      await setTime(wrapper, 2, 'entry-to', '09:00')
      return wrapper
    }

    it('names the clash under the later entry, keeps Save off and sends nothing', async () => {
      const wrapper = await clash()

      expect(inEntry(wrapper, 2, 'entry-error').text()).toBe('Weekdays 08:00–09:00 overlaps Weekdays 06:30–08:30.')
      expect(saveDisabled(wrapper)).toBe(true)

      await submit(wrapper)
      expect(writes).toEqual([])
    })

    it('draws the clashing bars in the strip and leaves out the Now line', async () => {
      const wrapper = await clash()

      const bars = wrapper.findAll('[data-testid="strip-bar"]')
      const clashing = bars.filter(bar => bar.classes().includes('clash'))
      // Five weekdays, for each of the two entries.
      expect(clashing).toHaveLength(10)
      expect(new Set(clashing.map(bar => bar.attributes('data-entry')))).toEqual(new Set(['0', '2']))
      expect(tid(wrapper, 'schedule-now').exists()).toBe(false)
    })

    it('goes when the clash is fixed', async () => {
      const wrapper = await clash()

      await setTime(wrapper, 2, 'entry-from', '08:30')

      expect(inEntry(wrapper, 2, 'entry-error').exists()).toBe(false)
      expect(saveDisabled(wrapper)).toBe(false)
    })
  })

  describe('the week strip and the Now line in the editor', () => {
    it('shows the Now line in the schedule\'s time zone', async () => {
      const wrapper = await mountManager()

      expect(tid(wrapper, 'schedule-now').text()).toBe('Right now this shows Agenda, then Month at 06:32.')
      expect(wrapper.findAll('[data-testid="strip-now"]')).toHaveLength(1)
      expect(wrapper.find('[data-day="mon"] [data-testid="strip-now"]').exists()).toBe(true)
    })

    it('leaves both out without a time zone', async () => {
      const wrapper = await mountManager({ timeZone: null })

      expect(tid(wrapper, 'schedule-now').exists()).toBe(false)
      expect(tid(wrapper, 'strip-now').exists()).toBe(false)
      expect(tid(wrapper, 'week-strip').exists()).toBe(true)
    })

    it('puts the Now line on another row in a zone where it is another day: Sunday evening in Los Angeles', async () => {
      const wrapper = await mountManager({ timeZone: 'America/Los_Angeles' })

      expect(wrapper.find('[data-day="mon"] [data-testid="strip-now"]').exists()).toBe(false)
      expect(wrapper.find('[data-day="sun"] [data-testid="strip-now"]').exists()).toBe(true)
      // 06:31 UTC is 22:31 there, on the Sunday: Monday's morning entry is not running, but the night's screen off is.
      expect(tid(wrapper, 'schedule-now').text()).toBe('Right now the screen is off, until Mon 06:30.')
    })
  })
})

describe('a new schedule', () => {
  it('starts with a row, a form with one entry and an Add schedule button, and posts', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'add-schedule')
    expect(tid(wrapper, 'new-row').text()).toContain('New schedule')
    expect(entryCards(wrapper)).toHaveLength(1)
    expect(tid(wrapper, 'schedule-save').text()).toBe('Add schedule')
    expect(tid(wrapper, 'schedule-duplicate').exists()).toBe(false)
    expect(tid(wrapper, 'schedule-delete').exists()).toBe(false)

    await tid(wrapper, 'schedule-name').setValue('Evenings')
    expect(saveDisabled(wrapper)).toBe(false)
    await submit(wrapper)

    expect(writes).toEqual([{
      method: 'POST',
      url: '/api/schedules',
      body: { name: 'Evenings', entries: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '07:00', to: '22:00', action: { type: 'playlist', steps: [{ view: 'month', seconds: 300 }] } }], overrides: [] },
      pin: null,
    }])
    expect(wrapper.findAll('[data-testid="schedule-row"]').map(row => row.attributes('data-id'))).toEqual(['kitchen-week', 'holiday', 'evenings'])
    expect(tid(wrapper, 'new-row').exists()).toBe(false)
    expect(wrapper.find('[data-id="evenings"]').attributes('aria-current')).toBe('true')
    expect(tid(wrapper, 'schedules-note').text()).toBe('Saved. Choose it for a display on the Displays tab.')
    expect(tid(wrapper, 'schedule-save').text()).toBe('Save')
  })

  it('starts a fresh form each time', async () => {
    const wrapper = await mountManager()
    await click(wrapper, 'add-schedule')
    await tid(wrapper, 'schedule-name').setValue('Half done')
    await click(wrapper, 'add-schedule')
    expect(tid(wrapper, 'confirm-title').text()).toBe('Discard changes?')
    await click(wrapper, 'confirm-ok')

    expect((tid(wrapper, 'schedule-name').element as HTMLInputElement).value).toBe('')
  })

  it('has Save off with no name and with the name of another schedule', async () => {
    const wrapper = await mountManager()
    await click(wrapper, 'add-schedule')

    await tid(wrapper, 'schedule-name').setValue('holiday')

    expect(saveDisabled(wrapper)).toBe(true)
  })

  it('in its compact form shows the new form on its own', async () => {
    const wrapper = await mountManager({ compact: true })

    await click(wrapper, 'add-schedule')
    expect(tid(wrapper, 'schedules-list').exists()).toBe(false)
    expect(tid(wrapper, 'schedule-editor').exists()).toBe(true)
  })
})

describe('what the server says', () => {
  it('shows a 400 under the form, with the first letter in capitals, and leaves Save on to try again', async () => {
    const wrapper = await mountManager()

    await tid(wrapper, 'schedule-name').setValue(REJECTED)
    await submit(wrapper)

    expect(tid(wrapper, 'schedule-server-error').text()).toBe('Entries.0.action.steps.0.layout names a layout that does not exist')
    expect(saveDisabled(wrapper)).toBe(false)
  })

  it('shows a 409 under the form when the name was taken meanwhile', async () => {
    const wrapper = await mountManager()
    // Another browser added it after this one read the list.
    library.push({ id: 'late', name: 'Late', overrides: [], entries: [] })

    await tid(wrapper, 'schedule-name').setValue('Late')
    await submit(wrapper)

    expect(tid(wrapper, 'schedule-server-error').text()).toBe('There is already a schedule called "Late"')
  })

  it('clears the message at the next try', async () => {
    const wrapper = await mountManager()
    await tid(wrapper, 'schedule-name').setValue(REJECTED)
    await submit(wrapper)
    expect(tid(wrapper, 'schedule-server-error').exists()).toBe(true)

    await tid(wrapper, 'schedule-name').setValue('Fine')
    await submit(wrapper)

    expect(tid(wrapper, 'schedule-server-error').exists()).toBe(false)
  })

  it('says the server could not be reached, for a save that gets no answer', async () => {
    const wrapper = await mountManager()
    fetchMock.mockImplementation(async (url: string, options: Options = {}) => {
      if (options.method === 'PUT') throw new TypeError('Failed to fetch')
      return server(url, options)
    })

    await tid(wrapper, 'schedule-name').setValue('Kitchen week 2')
    await submit(wrapper)

    expect(tid(wrapper, 'schedule-server-error').text()).toMatch(/server/i)
  })

  it('words any other refusal in its own sentence', async () => {
    const wrapper = await mountManager()
    fetchMock.mockImplementation(async (url: string, options: Options = {}) => {
      if (options.method === 'PUT') throw refusal(500, 'boom')
      return server(url, options)
    })

    await tid(wrapper, 'schedule-name').setValue('Kitchen week 2')
    await submit(wrapper)

    expect(tid(wrapper, 'schedule-server-error').text()).toBe('The server couldn\'t save the schedule')
  })
})

describe('delete', () => {
  it('asks first, naming the displays that run it, and deletes on yes', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'schedule-delete')
    expect(tid(wrapper, 'confirm-title').text()).toBe('Delete Kitchen week?')
    expect(tid(wrapper, 'confirm-message').text()).toContain('Hallway and Kitchen run it, and will be left with no schedule')
    expect(writes).toEqual([])

    await click(wrapper, 'confirm-ok')

    expect(writes).toEqual([{ method: 'DELETE', url: '/api/schedules/kitchen-week', body: undefined, pin: null }])
    expect(wrapper.findAll('[data-testid="schedule-row"]').map(row => row.attributes('data-id'))).toEqual(['holiday'])
    expect(tid(wrapper, 'schedules-note').text()).toBe('Deleted Kitchen week.')
    // The next schedule opens in its place.
    expect((tid(wrapper, 'schedule-name').element as HTMLInputElement).value).toBe('Holiday')
  })

  it('says a single display runs it with the singular verb', async () => {
    const wrapper = await mountManager({ displays: [{ id: 'hallway', name: 'Hallway', schedule: 'kitchen-week' }] })

    await click(wrapper, 'schedule-delete')

    expect(tid(wrapper, 'confirm-message').text()).toContain('Hallway runs it, and will be left with no schedule')
  })

  it('has a shorter message when no display runs it', async () => {
    const wrapper = await mountManager()
    await wrapper.findAll('[data-testid="schedule-row"]')[1]!.trigger('click')
    await flushPromises()

    await click(wrapper, 'schedule-delete')

    expect(tid(wrapper, 'confirm-title').text()).toBe('Delete Holiday?')
    expect(tid(wrapper, 'confirm-message').text()).toBe('It goes from the library. This can\'t be undone.')
  })

  it('does nothing when the question is cancelled', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'schedule-delete')
    await click(wrapper, 'confirm-cancel')

    expect(tid(wrapper, 'confirm-dialog').exists()).toBe(false)
    expect(writes).toEqual([])
    expect(wrapper.findAll('[data-testid="schedule-row"]')).toHaveLength(2)
  })

  it('in its compact form goes back to the list', async () => {
    const wrapper = await mountManager({ compact: true })
    await wrapper.findAll('[data-testid="schedule-row"]')[0]!.trigger('click')
    await flushPromises()

    await click(wrapper, 'schedule-delete')
    await click(wrapper, 'confirm-ok')

    expect(tid(wrapper, 'schedules-list').exists()).toBe(true)
    expect(tid(wrapper, 'schedule-editor').exists()).toBe(false)
  })
})

describe('duplicate', () => {
  it('posts to the duplicate route and opens the copy', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'schedule-duplicate')

    expect(writes).toEqual([{ method: 'POST', url: '/api/schedules/kitchen-week/duplicate', body: undefined, pin: null }])
    expect(wrapper.findAll('[data-testid="schedule-row"]').map(row => row.attributes('data-id'))).toEqual(['kitchen-week', 'holiday', 'copy-of-kitchen-week'])
    expect((tid(wrapper, 'schedule-name').element as HTMLInputElement).value).toBe('Copy of Kitchen week')
    expect(tid(wrapper, 'schedules-note').text()).toBe('Copied. Give it a name of its own.')
  })
})

describe('unsaved changes', () => {
  it('shows a dot on the row being edited', async () => {
    const wrapper = await mountManager()

    await tid(wrapper, 'schedule-name').setValue('Changed')

    expect(wrapper.findAll('[data-testid="schedule-row"]')[0]!.find('[data-testid="row-unsaved"]').exists()).toBe(true)
  })

  it('asks before leaving them for another schedule, and goes on when told to', async () => {
    const wrapper = await mountManager()

    await tid(wrapper, 'schedule-name').setValue('Kitchen two')
    await wrapper.findAll('[data-testid="schedule-row"]')[1]!.trigger('click')
    await flushPromises()
    expect(tid(wrapper, 'confirm-title').text()).toBe('Discard changes?')
    expect(tid(wrapper, 'confirm-message').text()).toBe('You have unsaved changes to Kitchen week.')

    await click(wrapper, 'confirm-ok')

    expect((tid(wrapper, 'schedule-name').element as HTMLInputElement).value).toBe('Holiday')
    expect(writes).toEqual([])
  })

  it('stays where it is when told not to', async () => {
    const wrapper = await mountManager()

    await tid(wrapper, 'schedule-name').setValue('Kitchen two')
    await wrapper.findAll('[data-testid="schedule-row"]')[1]!.trigger('click')
    await flushPromises()
    await click(wrapper, 'confirm-cancel')

    expect((tid(wrapper, 'schedule-name').element as HTMLInputElement).value).toBe('Kitchen two')
    expect(tid(wrapper, 'confirm-dialog').exists()).toBe(false)
  })

  it('asks before starting a new schedule too, naming it as unsaved', async () => {
    const wrapper = await mountManager()
    await click(wrapper, 'add-schedule')
    await tid(wrapper, 'schedule-name').setValue('Half done')

    await wrapper.findAll('[data-testid="schedule-row"]')[0]!.trigger('click')
    await flushPromises()

    expect(tid(wrapper, 'confirm-message').text()).toBe('You have unsaved changes to this new schedule.')
  })

  it('does not ask when nothing has changed', async () => {
    const wrapper = await mountManager()

    await wrapper.findAll('[data-testid="schedule-row"]')[1]!.trigger('click')
    await flushPromises()

    expect(tid(wrapper, 'confirm-dialog').exists()).toBe(false)
    expect((tid(wrapper, 'schedule-name').element as HTMLInputElement).value).toBe('Holiday')
  })

  it('is not asked about once the change is saved', async () => {
    const wrapper = await mountManager()
    await tid(wrapper, 'schedule-name').setValue('Kitchen two')
    await submit(wrapper)

    await wrapper.findAll('[data-testid="schedule-row"]')[1]!.trigger('click')
    await flushPromises()

    expect(tid(wrapper, 'confirm-dialog').exists()).toBe(false)
  })

  it('asks before going back to the list in the compact form', async () => {
    const wrapper = await mountManager({ compact: true })
    await wrapper.findAll('[data-testid="schedule-row"]')[0]!.trigger('click')
    await flushPromises()
    await tid(wrapper, 'schedule-name').setValue('Changed')

    await click(wrapper, 'schedules-back')

    expect(tid(wrapper, 'confirm-title').text()).toBe('Discard changes?')
  })

  it('warns the browser before the page is closed, only while something is unsaved', async () => {
    const wrapper = await mountManager()
    const closing = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }

    expect(closing()).toBe(false)
    await tid(wrapper, 'schedule-name').setValue('Changed')
    expect(closing()).toBe(true)
  })
})

describe('the PIN', () => {
  const dialog = (wrapper: Wrapper) => tid(wrapper, 'pin-dialog')

  it('opens the dialog on a 401 and sends the save again with the PIN once it is right', async () => {
    pin = '4821'
    const wrapper = await mountManager()

    await tid(wrapper, 'schedule-name').setValue('Kitchen two')
    await submit(wrapper)

    expect(dialog(wrapper).exists()).toBe(true)
    // Asked for a PIN, not told it was wrong: there was none to be wrong.
    expect(tid(wrapper, 'pin-message').exists()).toBe(false)
    expect(writes).toEqual([{ method: 'PUT', url: '/api/schedules/kitchen-week', body: { name: 'Kitchen two', entries: [morning(), night()], overrides: [] }, pin: null }])
    expect(tid(wrapper, 'schedule-server-error').exists()).toBe(false)

    // A wrong PIN is turned down and not kept.
    await tid(wrapper, 'pin-input').setValue('1111')
    await dialog(wrapper).find('form').trigger('submit')
    await flushPromises()
    expect(tid(wrapper, 'pin-message').text()).toBe(PIN_ERRORS.wrong)
    expect(localStorage.getItem('wallcal.remote.pin')).toBeNull()
    expect(writes).toHaveLength(1)

    await tid(wrapper, 'pin-input').setValue('4821')
    await dialog(wrapper).find('form').trigger('submit')
    await flushPromises()

    expect(dialog(wrapper).exists()).toBe(false)
    expect(localStorage.getItem('wallcal.remote.pin')).toBe('4821')
    expect(writes).toHaveLength(2)
    expect(writes[1]).toMatchObject({ method: 'PUT', url: '/api/schedules/kitchen-week', pin: '4821' })
    expect(tid(wrapper, 'schedules-note').text()).toMatch(/^Saved\./)
  })

  it('uses a PIN the browser has kept, without asking', async () => {
    pin = '4821'
    localStorage.setItem('wallcal.remote.pin', '4821')
    const wrapper = await mountManager()

    await tid(wrapper, 'schedule-name').setValue('Kitchen two')
    await submit(wrapper)

    expect(dialog(wrapper).exists()).toBe(false)
    expect(writes).toEqual([{ method: 'PUT', url: '/api/schedules/kitchen-week', body: { name: 'Kitchen two', entries: [morning(), night()], overrides: [] }, pin: '4821' }])
  })

  it('asks again when the kept PIN is wrong', async () => {
    pin = '4821'
    localStorage.setItem('wallcal.remote.pin', '0000')
    const wrapper = await mountManager()

    await tid(wrapper, 'schedule-name').setValue('Kitchen two')
    await submit(wrapper)

    expect(dialog(wrapper).exists()).toBe(true)
    expect(tid(wrapper, 'pin-message').text()).toBe(PIN_ERRORS.wrong)
    expect(localStorage.getItem('wallcal.remote.pin')).toBeNull()
  })

  it('asks for a delete, and runs it again with the PIN', async () => {
    pin = '4821'
    const wrapper = await mountManager()

    await click(wrapper, 'schedule-delete')
    await click(wrapper, 'confirm-ok')
    expect(dialog(wrapper).exists()).toBe(true)

    await tid(wrapper, 'pin-input').setValue('4821')
    await dialog(wrapper).find('form').trigger('submit')
    await flushPromises()

    expect(writes.map(write => [write.method, write.url, write.pin])).toEqual([['DELETE', '/api/schedules/kitchen-week', null], ['DELETE', '/api/schedules/kitchen-week', '4821']])
    expect(wrapper.findAll('[data-testid="schedule-row"]').map(row => row.attributes('data-id'))).toEqual(['holiday'])
  })

  it('asks for a duplicate, and runs it again with the PIN', async () => {
    pin = '4821'
    const wrapper = await mountManager()

    await click(wrapper, 'schedule-duplicate')
    expect(dialog(wrapper).exists()).toBe(true)
    await tid(wrapper, 'pin-input').setValue('4821')
    await dialog(wrapper).find('form').trigger('submit')
    await flushPromises()

    expect(writes.map(write => [write.method, write.url, write.pin])).toEqual([['POST', '/api/schedules/kitchen-week/duplicate', null], ['POST', '/api/schedules/kitchen-week/duplicate', '4821']])
  })

  it('drops the save when the dialog is cancelled, and keeps the form', async () => {
    pin = '4821'
    const wrapper = await mountManager()
    await tid(wrapper, 'schedule-name').setValue('Kitchen two')
    await submit(wrapper)

    await click(wrapper, 'pin-cancel')

    expect(dialog(wrapper).exists()).toBe(false)
    expect(writes).toHaveLength(1)
    expect((tid(wrapper, 'schedule-name').element as HTMLInputElement).value).toBe('Kitchen two')
    expect(saveDisabled(wrapper)).toBe(false)
  })

  it('does not treat a 403 as a request for a PIN, and words it as a failed save', async () => {
    const wrapper = await mountManager()
    fetchMock.mockImplementation(async (url: string, options: Options = {}) => {
      if (options.method === 'PUT') throw refusal(403, 'Forbidden')
      return server(url, options)
    })

    await tid(wrapper, 'schedule-name').setValue('Kitchen two')
    await submit(wrapper)

    expect(dialog(wrapper).exists()).toBe(false)
    expect(tid(wrapper, 'schedule-server-error').text()).toBe('The server couldn\'t save the schedule')
  })
})

describe('the week strip', () => {
  const mountStrip = async (entries: ScheduleEntry[], now: { day: number, minutes: number } | null = null) => {
    const wrapper = await mountSuspended(WeekStrip, { props: { entries, now } })
    mounted.push(wrapper)
    return wrapper
  }

  it('has a row for each day, Monday first', async () => {
    const wrapper = await mountStrip([])

    expect(wrapper.findAll('.row').map(row => row.attributes('data-day'))).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])
    expect(wrapper.findAll('.row .day-name').map(name => name.text())).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
    expect(wrapper.findAll('[data-testid="strip-bar"]')).toHaveLength(0)
  })

  it('draws a bar for each day of each entry, with the past-midnight part on the next row', async () => {
    const wrapper = await mountStrip([morning(), night()])

    // 5 weekdays for the morning, and 7 days for the night, each in two parts.
    expect(wrapper.findAll('[data-testid="strip-bar"]')).toHaveLength(5 + 14)
    expect(wrapper.find('[data-day="mon"]').findAll('[data-testid="strip-bar"]').map(bar => bar.attributes('data-entry'))).toEqual(['0', '1', '1'])
    expect(wrapper.find('[data-day="sat"]').findAll('[data-testid="strip-bar"]').map(bar => bar.attributes('data-entry'))).toEqual(['1', '1'])
    expect(wrapper.findAll('[data-testid="strip-bar"].continued')).toHaveLength(7)
  })

  it('places a bar by its minutes, as percentages of the day', async () => {
    const wrapper = await mountStrip([{ days: ['mon'], from: '06:00', to: '12:00', action: { type: 'screen_off', wake_on_presence: false } }])

    const bar = wrapper.find('[data-testid="strip-bar"]')
    expect(bar.attributes('style')).toContain('left: 25%')
    expect(bar.attributes('style')).toContain('width: 25%')
    expect(bar.classes()).toContain('screen_off')
  })

  it('tells a playlist from a screen off by class, and describes each bar', async () => {
    const wrapper = await mountStrip([morning(), night()])

    const bars = wrapper.find('[data-day="tue"]').findAll('[data-testid="strip-bar"]')
    expect(bars[0]!.classes()).toContain('playlist')
    expect(bars[0]!.attributes('aria-label')).toBe('Entry 1: Weekdays 06:30–08:30')
    expect(bars[1]!.classes()).toContain('screen_off')
    expect(bars[1]!.attributes('aria-label')).toBe('Entry 2: Every day 22:30–06:30, screen off')
  })

  it('gives the bars of entries that overlap the clash class and says so', async () => {
    const wrapper = await mountStrip([morning(), { ...morning(), from: '08:00', to: '09:00' }, night()])

    const clashing = wrapper.findAll('[data-testid="strip-bar"].clash')
    expect(new Set(clashing.map(bar => bar.attributes('data-entry')))).toEqual(new Set(['0', '1']))
    expect(clashing[0]!.attributes('aria-label')).toContain(', overlaps another')
    expect(wrapper.findAll('[data-testid="strip-bar"]').filter(bar => bar.attributes('data-entry') === '2').every(bar => !bar.classes().includes('clash'))).toBe(true)
  })

  it('has no clash class when nothing overlaps', async () => {
    const wrapper = await mountStrip([morning(), night()])

    expect(wrapper.findAll('[data-testid="strip-bar"].clash')).toHaveLength(0)
  })

  it('tells the page which entry was tapped', async () => {
    const wrapper = await mountStrip([morning(), night()])

    await wrapper.find('[data-day="wed"] [data-testid="strip-bar"][data-entry="1"]').trigger('click')

    expect(wrapper.emitted('pick')).toEqual([[1]])
  })

  it('draws the Now line on its row at its minutes, with the fixed clock', async () => {
    const wrapper = await mountStrip([morning()], { day: 2, minutes: 6 * 60 })

    const line = wrapper.find('[data-testid="strip-now"]')
    expect(line.exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="strip-now"]')).toHaveLength(1)
    expect(wrapper.find('[data-day="wed"] [data-testid="strip-now"]').exists()).toBe(true)
    expect(line.attributes('style')).toContain('left: 25%')
    expect(line.text()).toBe('Now')
  })

  it('draws no Now line without a time', async () => {
    expect((await mountStrip([morning()])).find('[data-testid="strip-now"]').exists()).toBe(false)
  })

  it('follows the fixed clock in the manager: a minute into Monday\'s agenda at 06:31 London time', async () => {
    const wrapper = await mountManager()

    const line = wrapper.find('[data-day="mon"] [data-testid="strip-now"]')
    expect(line.exists()).toBe(true)
    // 06:31 is 391 of 1440 minutes.
    expect(line.attributes('style')).toMatch(/left: 27\.15\d*%/)
  })
})

describe('date overrides (PR P.9)', () => {
  const SPECIAL_DAYS = [
    { id: 'isla', name: 'Isla\'s birthday', month: 12, day: 20, repeat: 'yearly', year: null, since_year: null, scene_id: 'birthday' },
  ]
  const SCENES = [{ id: 'birthday', name: 'Birthday' }]
  const christmas = () => ({ id: 'christmas', name: 'Christmas Day', dates: { type: 'yearly' as const, month: 12, day: 25 }, mode: 'replace_day' as const, entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist' as const, steps: [{ view: 'photo' as const, seconds: 1200 }] } }] })
  const birthdays = () => ({ id: 'birthdays', name: 'Birthdays', dates: { type: 'special_day' as const, scene: 'birthday' }, mode: 'on_top' as const, entries: [{ from: '07:00', to: '09:00', action: { type: 'playlist' as const, steps: [{ view: 'agenda' as const, seconds: 120 }] } }] })
  const mountWith = (props: Record<string, unknown> = {}) => mountManager({ specialDays: SPECIAL_DAYS, scenes: SCENES, ...props })
  const cards = (wrapper: Wrapper) => wrapper.findAll('[data-testid="schedule-override-card"]')
  const inCard = (wrapper: Wrapper, index: number, testid: string) => cards(wrapper)[index]!.find(`[data-testid="${testid}"]`)
  const lastOverrides = () => (writes.at(-1)!.body as { overrides: unknown[] }).overrides

  it('shows none at first, says the next two weeks are the week\'s, and adds one', async () => {
    const wrapper = await mountWith()
    expect(cards(wrapper)).toHaveLength(0)
    expect(tid(wrapper, 'override-upcoming').exists()).toBe(false)

    await click(wrapper, 'add-override')
    expect(cards(wrapper)).toHaveLength(1)
    // Today (14 Dec) every year, all day, replacing the day; Save waits for a name.
    expect(cards(wrapper)[0]!.text()).toContain('14 Dec every year · Replace the day')
    expect(inCard(wrapper, 0, 'override-name-error').text()).toBe('Name is needed.')
    expect(saveDisabled(wrapper)).toBe(true)
    expect(tid(wrapper, 'override-upcoming-day').text()).toContain('Today, Mon 14 Dec')

    const name = inCard(wrapper, 0, 'override-name')
    await name.setValue('  Christmas Day ')
    const day = inCard(wrapper, 0, 'override-day')
    ;(day.element as HTMLInputElement).value = '25'
    await day.trigger('change')
    await flushPromises()
    expect(tid(wrapper, 'override-upcoming-day').text()).toContain('Fri 25 Dec')
    await submit(wrapper)

    expect(lastOverrides()).toEqual([{ id: 'override-1', name: 'Christmas Day', dates: { type: 'yearly', month: 12, day: 25 }, mode: 'replace_day', entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist', steps: [{ view: 'month', seconds: 300 }] } }] }])
  })

  it('edits the days, the way it applies and its entries', async () => {
    library[0]!.overrides = [christmas()]
    const wrapper = await mountWith()

    const kind = inCard(wrapper, 0, 'override-dates-kind')
    await kind.setValue('range')
    const to = inCard(wrapper, 0, 'override-range-to')
    ;(to.element as HTMLInputElement).value = '2026-12-10'
    await to.trigger('change')
    await flushPromises()
    expect(inCard(wrapper, 0, 'override-dates-error').text()).toBe('The last day must not be before the first.')
    ;(to.element as HTMLInputElement).value = '2027-01-02'
    await to.trigger('change')
    await click(wrapper, 'override-mode-on_top')

    await click(wrapper, 'override-all-day')
    const from = inCard(wrapper, 0, 'override-entry-from')
    ;(from.element as HTMLInputElement).value = '8:00'
    await from.trigger('change')
    await click(wrapper, 'override-kind-screen_off')
    await click(wrapper, 'add-override-entry')
    expect(wrapper.findAll('[data-testid="override-entry"]')).toHaveLength(2)
    // 07:00–09:00 runs into the 08:00–22:00 window.
    expect(wrapper.findAll('[data-testid="override-entry-error"]').map(error => error.text())).toEqual(['07:00–09:00 overlaps 08:00–22:00.'])
    await wrapper.findAll('[data-testid="override-entry-remove"]')[1]!.trigger('click')
    await flushPromises()
    await submit(wrapper)

    expect(lastOverrides()).toEqual([{ ...christmas(), dates: { type: 'range', from: '2026-12-14', to: '2027-01-02' }, mode: 'on_top', entries: [{ from: '08:00', to: '22:00', action: { type: 'screen_off', wake_on_presence: false } }] }])
  })

  it('follows a special day or a scene, and says when it has gone', async () => {
    library[0]!.overrides = [birthdays()]
    const wrapper = await mountWith()
    expect(cards(wrapper)[0]!.text()).toContain('Every day with the Birthday scene · On top')
    // Isla's birthday is on the 20th: the editor works the date out itself.
    expect(tid(wrapper, 'override-upcoming-day').text()).toBe('Sun 20 DecBirthdays on top: Agenda 2 min, 07:00–09:00')

    await inCard(wrapper, 0, 'override-special').setValue('day:isla')
    expect(cards(wrapper)[0]!.text()).toContain('Isla\'s birthday · On top')

    const gone = await mountWith({ scenes: [] })
    expect(gone.find('[data-testid="override-dates-error"]').text()).toBe('That scene no longer exists. Pick another.')
  })

  it('moves an override up and down, and marks one a higher one hides', async () => {
    const lunch = { ...christmas(), id: 'lunch', name: 'Christmas lunch', dates: { type: 'date' as const, date: '2026-12-25' }, entries: [{ from: '12:00', to: '14:00', action: { type: 'playlist' as const, steps: [{ view: 'agenda' as const, seconds: 120 }] } }] }
    library[0]!.overrides = [christmas(), lunch]
    const wrapper = await mountWith()

    expect(inCard(wrapper, 0, 'override-hidden').exists()).toBe(false)
    expect(inCard(wrapper, 1, 'override-hidden').text()).toContain('Hidden by a higher one: Christmas Day covers every day of this')
    expect(inCard(wrapper, 0, 'override-up').attributes('disabled')).toBeDefined()

    await cards(wrapper)[1]!.find('[data-testid="override-up"]').trigger('click')
    await flushPromises()
    expect(cards(wrapper).map(card => card.find('h3').text())).toEqual([expect.stringContaining('Christmas lunch'), expect.stringContaining('Christmas Day')])
    expect(wrapper.findAll('[data-testid="override-hidden"]')).toHaveLength(0)
    await submit(wrapper)
    expect((lastOverrides() as { id: string }[]).map(override => override.id)).toEqual(['lunch', 'christmas'])
  })

  it('removes one', async () => {
    library[0]!.overrides = [christmas(), birthdays()]
    const wrapper = await mountWith()
    await cards(wrapper)[0]!.find('[data-testid="override-remove"]').trigger('click')
    await flushPromises()
    await submit(wrapper)
    expect((lastOverrides() as { id: string }[]).map(override => override.id)).toEqual(['birthdays'])
  })

  it('names the override in charge in the Now line', async () => {
    library[0]!.overrides = [{ ...christmas(), name: 'Today', dates: { type: 'date', date: '2026-12-14' } }]
    const wrapper = await mountWith()
    expect(tid(wrapper, 'schedule-now').text()).toMatch(/^Right now Today: this shows Photo frame/)
  })
})

describe('scene steps (PR P.10)', () => {
  const SCENES = [{ id: 'christmas', name: 'Christmas' }, { id: 'birthday', name: 'Birthday' }]

  it('offers a scene once there is one, picks one, and saves it', async () => {
    const wrapper = await mountManager({ specialDays: [], scenes: SCENES })
    const view = stepRows(wrapper)[0]!.find('[data-testid="step-view"]')
    expect(view.findAll('option').map(option => option.text())).toContain('Special day scene')

    await view.setValue('scene')
    const scene = stepRows(wrapper)[0]!.find('[data-testid="step-scene"]')
    expect((scene.element as HTMLSelectElement).value).toBe('christmas')
    await scene.setValue('birthday')
    expect(entry(wrapper).find('.entry-summary').text()).toBe('Birthday scene 2 min → Month 3 min')
    await submit(wrapper)

    expect(lastBody().entries[0]!.action).toEqual({ type: 'playlist', steps: [{ view: 'scene', scene: 'birthday', seconds: 120 }, { view: 'month', seconds: 180 }] })
  })

  it('offers no scene without any, and marks one that has gone', async () => {
    const none = await mountManager({ specialDays: [], scenes: [] })
    expect(stepRows(none)[0]!.find('[data-testid="step-view"]').findAll('option').map(option => option.text())).not.toContain('Special day scene')

    library[0]!.entries[0]!.action = { type: 'playlist', steps: [{ view: 'scene', scene: 'gone', seconds: 120 }] }
    const wrapper = await mountManager({ specialDays: [], scenes: SCENES })
    expect(stepRows(wrapper)[0]!.find('[data-testid="step-error"]').text()).toBe('That scene no longer exists. Pick another.')
    expect(saveDisabled(wrapper)).toBe(true)
  })
})
