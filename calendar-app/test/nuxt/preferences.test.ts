import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import DisplaysPage from '~/pages/settings/displays.vue'
import { displayStateSchema } from '../../shared/display'
import { PIN_ERRORS, PIN_HEADER } from '../../shared/remote'
import type { DisplayPreferences, DisplayPreferencesEntry, PreferencesStatus, PreferencesUpdate, SharedPreferences } from '../../shared/settings'

// The Displays tab's preferences forms (PR 5.6) against a pretend server that
// answers GET /api/settings/preferences and the two PUTs as the real routes do
// (shared/settings.ts). The rest of the tab is covered in settings.test.ts.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

const displayValues: DisplayPreferences = {
  theme: 'light',
  highlight_font: 'caprasimo',
  style: 'soft', styles: {},
  week_start: 'monday',
  month_return_minutes: 5,
  week_hours: { from: 7, to: 21 },
  day_parts: { afternoon: 12, evening: 17 },
  weather_on_dates: { month: true, week: true, week_parts: true, agenda: true },
  weather_animations: {}, wind_above: null, wind_unit: null,
  show_locations: true,
  burn_in: true,
  motion: 'off',
  takeover_art: 'behind',
  night_text: 'none',
  orientation: 'auto',
  schedule: null,
  resume_after_minutes: 30,
}

const sharedValues: SharedPreferences = {
  photo_interval_seconds: 60,
  off_after_minutes: 10,
  quiet_hours: null,
  night_action: 'none',
  night_layout: null,
  night_below_lux: null,
  night_above_lux: null,
  min_step: 5,
  smoothing_seconds: 30,
}

const entry = (id: string, changes: Partial<DisplayPreferences> = {}): DisplayPreferencesEntry => ({
  id,
  name: id === 'hallway' ? 'Hallway' : 'Kitchen',
  values: { ...structuredClone(displayValues), ...changes },
})

const status = (changes: Partial<PreferencesStatus> = {}): PreferencesStatus => ({
  displays: [entry('hallway'), entry('kitchen')],
  shared: { values: structuredClone(sharedValues) },
  photos_configured: true,
  alarm_configured: true,
  mqtt_configured: true,
  ...changes,
})

let current: PreferencesStatus
let requests: { method: string, url: string, body: unknown, pin: string | null }[]
/** What the next PUT answers with instead of applying, when set. */
let refuse: (() => never) | null
let pin: string | null
/** The schedule library the pretend server answers /api/schedules with, or null for a server that can't. */
let library: { id: string, name: string }[] | null

function refusal(code: number, message: string, data?: unknown) {
  return Object.assign(new Error(`${code}`), { statusCode: code, data: { statusCode: code, message, data } })
}

/** Applies an update to a set of values, as the server would. */
function apply<T extends object>(set: { values: T }, update: PreferencesUpdate<T>) {
  for (const [key, value] of Object.entries(update.set)) {
    // As if it had crossed the wire: the form's draft is reactive, and a proxy can't be cloned.
    ;(set.values as Record<string, unknown>)[key] = JSON.parse(JSON.stringify(value))
  }
  return set
}

function server(url: string, options: { method?: string, body?: unknown, headers?: Record<string, string> } = {}) {
  const method = options.method ?? 'GET'
  const sentPin = options.headers?.[PIN_HEADER] ?? null
  requests.push({ method, url, body: options.body, pin: sentPin })
  if (url === '/api/settings/displays') {
    return [{ id: 'hallway', name: 'Hallway', theme: 'light', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, state: displayStateSchema.parse({}), sockets: { display: 1, remote: 0 }, mqtt: 'connected', mqtt_error: null, monitor: null, pi_screen_backend: null }]
  }
  if (url === '/api/settings/connections') return { mqtt: { configured: true, broker: 'mqtt://x', discovery: true, connected: 1, total: 1 }, homeassistant: { configured: false, state: 'unconfigured', error: null, checked_at: null } }
  if (method === 'GET' && url === '/api/schedules') {
    if (library === null) throw new TypeError('Failed to fetch')
    return structuredClone(library).map(schedule => ({ ...schedule, entries: [] }))
  }
  if (url === '/api/layouts') return [{ id: 'bedtime', name: 'Bedtime' }]
  if (url === '/api/remote') return { pin_required: pin !== null }
  if (url === '/api/remote/pin') {
    if (sentPin !== pin) throw refusal(401, PIN_ERRORS.wrong)
    return undefined
  }
  if (method === 'GET' && url === '/api/settings/preferences') return structuredClone(current)
  if (method === 'PUT') {
    if (pin !== null && sentPin !== pin) throw refusal(401, sentPin ? PIN_ERRORS.wrong : PIN_ERRORS.missing)
    if (refuse) refuse()
    const update = options.body as PreferencesUpdate<never>
    if (url.startsWith('/api/settings/preferences/displays/')) {
      const found = current.displays.find(item => item.id === decodeURIComponent(url.split('/').pop()!))
      if (!found) throw refusal(404, 'No such display')
      apply(found, update as PreferencesUpdate<DisplayPreferences>)
    } else if (url === '/api/settings/preferences/shared') {
      apply(current.shared, update as PreferencesUpdate<SharedPreferences>)
    }
    return structuredClone(current)
  }
  throw refusal(404, `Not found: ${url}`)
}

const puts = () => requests.filter(request => request.method === 'PUT')

const mounted: { unmount: () => void }[] = []

async function open() {
  const wrapper = await mountSuspended(DisplaysPage, { route: '/settings/displays' })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof open>>
const hallway = (wrapper: Wrapper) => wrapper.find('[data-display="hallway"]')
const shared = (wrapper: Wrapper) => wrapper.find('[data-testid="shared-card"]')

beforeEach(() => {
  fetchMock.mockImplementation(server)
  current = status()
  requests = []
  refuse = null
  pin = null
  library = [{ id: 'kitchen-week', name: 'Kitchen week' }, { id: 'holiday', name: 'Holiday' }]
  localStorage.clear()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.restoreAllMocks()
})

describe('the display preferences', () => {
  it('shows the values in force, with no marks while nothing has a saved change', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)

    expect((card.find('[data-testid="theme-light"]').element as HTMLInputElement).checked).toBe(true)
    expect((card.find('[data-testid="week_start-monday"]').element as HTMLInputElement).checked).toBe(true)
    expect((card.find('[data-testid="month_return_minutes"]').element as HTMLInputElement).value).toBe('5')
    expect((card.find('[data-testid="week_hours-from"]').element as HTMLSelectElement).value).toBe('7')
    expect((card.find('[data-testid="week_hours-to"]').element as HTMLSelectElement).value).toBe('21')
    expect((card.find('[data-testid="day_parts-afternoon"]').element as HTMLSelectElement).value).toBe('12')
    expect((card.find('[data-testid="day_parts-evening"]').element as HTMLSelectElement).value).toBe('17')
    for (const view of ['month', 'week', 'week_parts', 'agenda']) {
      expect((card.find(`[data-testid="weather_on_dates-${view}"]`).element as HTMLInputElement).checked).toBe(true)
    }
    expect(card.find('[data-testid="show_locations"]').attributes('aria-checked')).toBe('true')
    expect(card.find('[data-testid="burn_in"]').attributes('aria-checked')).toBe('true')
    expect((card.find('[data-testid="motion-off"]').element as HTMLInputElement).checked).toBe(true)
    expect((card.find('[data-testid="motion-subtle"]').element as HTMLInputElement).checked).toBe(false)
    expect(card.find('[data-testid="reset"]').exists()).toBe(false)
    expect(card.find('[data-testid="save"]').attributes('disabled')).toBeDefined()
    expect(card.find('[data-testid="unsaved"]').exists()).toBe(false)
  })

  it('saves motion when it is switched to subtle', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="motion-subtle"]').setValue(true)
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { motion: 'subtle' } }, pin: null }])
  })

  it('saves show_locations when it is switched off', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="show_locations"]').trigger('click')
    expect(card.find('[data-testid="show_locations"]').text()).toBe('Off')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { show_locations: false } }, pin: null }])
  })

  it('saves an animation for a kind of weather, and none again', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)
    const rain = card.find('[data-testid="weather_animations-rainy"]')
    expect((rain.element as HTMLSelectElement).value).toBe('')

    await card.find('[data-testid="weather_animations-snowy"]').setValue('snowfall')
    await rain.setValue('raindrops')
    await card.find('[data-testid="weather_animations-snowy"]').setValue('')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { weather_animations: { rainy: 'raindrops' } } }, pin: null }])
  })

  it('saves the wind threshold, and an empty box as never', async () => {
    const wrapper = await open()
    const wind = hallway(wrapper).find('[data-testid="wind_above"]')
    expect((wind.element as HTMLInputElement).value).toBe('')

    await wind.setValue('25')
    await hallway(wrapper).find('[data-testid="save"]').trigger('click')
    await flushPromises()
    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { wind_above: 25 } }, pin: null }])

    await hallway(wrapper).find('[data-testid="wind_above"]').setValue('')
    await hallway(wrapper).find('[data-testid="save"]').trigger('click')
    await flushPromises()
    expect(puts()[1]!.body).toEqual({ set: { wind_above: null } })
  })

  it('saves the unit of the wind, and leaves the number as it was typed', async () => {
    const wrapper = await open()
    await hallway(wrapper).find('[data-testid="wind_above"]').setValue('25')
    await hallway(wrapper).find('[data-testid="wind_unit"]').setValue('m/s')
    await hallway(wrapper).find('[data-testid="save"]').trigger('click')
    await flushPromises()
    expect(puts()[0]!.body).toEqual({ set: { wind_above: 25, wind_unit: 'm/s' } })
  })

  it('says the unit of the wind, and when the forecast has none', async () => {
    const forecast = (wind_speed: number | null) => ({ weather: { current: { condition: null, temperature: null }, daily: [{ date: '2026-10-28', condition: 'windy', high: 9, low: 4, wind_speed }], hourly: [], temperature_unit: '°C', wind_speed_unit: 'mph', updated_at: '2026-10-28T09:00:00.000Z' } })
    const field = async (wind: number | null) => {
      fetchMock.mockImplementation((url: string, options: Parameters<typeof server>[1]) => url === '/api/weather' ? forecast(wind) : server(url, options))
      return hallway(await open()).find('[data-pref="wind_above"]').text()
    }

    expect(await field(31)).toContain('As Home Assistant (mph)')
    expect(await field(null)).toContain('gives no wind speed')
  })

  it('saves a highlight font, picked from samples each drawn in its own', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)
    const font = (name: string) => card.find(`[data-testid="highlight_font-${name}"]`)
    expect(font('caprasimo').attributes('aria-pressed')).toBe('true')
    expect(font('orbitron').find('span').attributes('style')).toContain('Numbers Orbitron')

    await font('orbitron').trigger('click')
    expect(font('orbitron').attributes('aria-pressed')).toBe('true')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { highlight_font: 'orbitron' } }, pin: null }])
  })

  it('saves where the takeover art goes when it is switched to over in portrait', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)
    expect((card.find('[data-testid="takeover_art-behind"]').element as HTMLInputElement).checked).toBe(true)

    await card.find('[data-testid="takeover_art-over_in_portrait"]').setValue(true)
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { takeover_art: 'over_in_portrait' } }, pin: null }])
  })

  it('shows the display style and saves a change to it', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)
    expect((card.find('[data-testid="style-soft"]').element as HTMLInputElement).checked).toBe(true)
    expect(card.find('[data-pref="month_style"]').exists()).toBe(false)

    await card.find('[data-testid="style-classic"]').setValue(true)
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { style: 'classic' } }, pin: null }])
  })

  it('offers each view Same as display, Soft or Classic, and saves the whole per-view map', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)
    const views = ['month', 'week', 'week_parts', 'agenda', 'days', 'stars']
    for (const view of views) expect((card.find(`[data-testid="styles-${view}"]`).element as HTMLSelectElement).value).toBe('')
    expect(card.findAll('[data-testid="styles-week_parts"] option').map(option => option.text())).toEqual(['Same as display', 'Soft', 'Classic'])
    expect(card.find('[data-pref="styles"] .view-name').text()).toBe('Month')

    await card.find('[data-testid="styles-week"]').setValue('classic')
    await card.find('[data-testid="styles-stars"]').setValue('soft')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { styles: { week: 'classic', stars: 'soft' } } }, pin: null }])
    expect((card.find('[data-testid="styles-week"]').element as HTMLSelectElement).value).toBe('classic')
  })

  it('takes a view back to the display\'s style', async () => {
    current = status({ displays: [entry('hallway', { styles: { week: 'classic', agenda: 'classic' } }), entry('kitchen')] })
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="styles-week"]').setValue('')
    expect(card.find('[data-testid="unsaved"]').exists()).toBe(true)
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts().at(-1)!.body).toEqual({ set: { styles: { agenda: 'classic' } } })
    expect((card.find('[data-testid="styles-week"]').element as HTMLSelectElement).value).toBe('')
    expect((card.find('[data-testid="styles-agenda"]').element as HTMLSelectElement).value).toBe('classic')
  })

  it('shows the server\'s message under the per-view styles when it refuses them', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)
    refuse = () => { throw refusal(400, 'Preferences not saved: styles has no "photo" setting', { fields: { styles: 'has no "photo" setting' } }) }

    await card.find('[data-testid="styles-week"]').setValue('classic')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(card.find('[data-pref="styles"] [data-testid="field-error"]').text()).toBe('has no "photo" setting')
  })

  it('shows each display\'s values on its own card, with no Changed or Reset now the config is in the database', async () => {
    current = status({ displays: [entry('hallway', { theme: 'dark' }), entry('kitchen')] })
    const wrapper = await open()

    expect((hallway(wrapper).find('[data-testid="theme-dark"]').element as HTMLInputElement).checked).toBe(true)
    expect(wrapper.find('[data-testid="mark-changed"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="reset"]').exists()).toBe(false)
  })

  it('saves only the keys that were edited, and then shows what was saved', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="theme-dark"]').setValue(true)
    await card.find('[data-testid="burn_in"]').trigger('click')
    expect(card.find('[data-testid="unsaved"]').exists()).toBe(true)
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { theme: 'dark', burn_in: false } }, pin: null }])
    expect((card.find('[data-testid="theme-dark"]').element as HTMLInputElement).checked).toBe(true)
    expect(card.find('[data-testid="unsaved"]').exists()).toBe(false)
    expect(card.find('[data-testid="preferences-outcome"]').text()).toContain('Saved')
  })

  it('shows the orientation in force and saves a change to it', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)

    expect((card.find('[data-testid="orientation-auto"]').element as HTMLInputElement).checked).toBe(true)
    await card.find('[data-testid="orientation-portrait"]').setValue(true)
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { orientation: 'portrait' } }, pin: null }])
  })

  it('sends a changed week hours and minutes as numbers, each from its own section', async () => {
    const wrapper = await open()
    const look = hallway(wrapper).find('[data-testid="display-look"]')
    const timing = hallway(wrapper).find('[data-testid="display-timing"]')

    await look.find('[data-testid="week_hours-to"]').setValue('22')
    await timing.find('[data-testid="month_return_minutes"]').setValue('12')
    await look.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()[0]!.body).toEqual({ set: { week_hours: { from: 7, to: 22 } } })
    // The other section keeps what was typed into it, for its own Save.
    expect(look.find('[data-testid="unsaved"]').exists()).toBe(false)
    expect(timing.find('[data-testid="unsaved"]').exists()).toBe(true)
    expect(timing.find('[data-testid="preferences-outcome"]').exists()).toBe(false)
    await timing.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()[1]!.body).toEqual({ set: { month_return_minutes: 12 } })
  })

  it('starts with its sections closed, each saying what is set, and marks one closed with unsaved changes', async () => {
    current = status({ displays: [entry('hallway', { schedule: 'holiday' }), entry('kitchen')] })
    const wrapper = await open()
    const look = hallway(wrapper).find('[data-testid="display-look"]')
    const edit = look.find('[data-testid="look-edit"]')

    expect(edit.attributes('aria-expanded')).toBe('false')
    expect((look.find('.fold-body').element as HTMLElement).style.display).toBe('none')
    expect(look.find('[data-testid="look-summary"]').text()).toBe('Auto orientation · Week starts on Monday · 07:00 to 21:00')
    expect(hallway(wrapper).find('[data-testid="timing-summary"]').text()).toBe('Holiday · Resumes after 30 minutes · Month returns after 5 minutes')

    await edit.trigger('click')
    expect(edit.attributes('aria-expanded')).toBe('true')
    expect((look.find('.fold-body').element as HTMLElement).style.display).toBe('')
    await look.find('[data-testid="theme-dark"]').setValue(true)
    expect(look.find('[data-testid="look-unsaved"]').exists()).toBe(false)
    await edit.trigger('click')
    expect(look.find('[data-testid="look-unsaved"]').exists()).toBe(true)
  })

  it('sends changed parts of the day as whole hours', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="day_parts-afternoon"]').setValue('11')
    await card.find('[data-testid="day_parts-evening"]').setValue('18')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()[0]!.body).toEqual({ set: { day_parts: { afternoon: 11, evening: 18 } } })
  })

  it('sends the whole weather_on_dates when a view is unticked', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="weather_on_dates-week_parts"]').setValue(false)
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()[0]!.body).toEqual({ set: { weather_on_dates: { month: true, week: true, week_parts: false, agenda: true } } })
  })

  it('shows the server\'s message under the parts of the day when it refuses them', async () => {
    refuse = () => {
      throw refusal(400, 'day_parts: afternoon must be before evening', { fields: { day_parts: 'afternoon must be before evening' } })
    }
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="day_parts-afternoon"]').setValue('18')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(card.find('[data-pref="day_parts"] [data-testid="field-error"]').text()).toBe('afternoon must be before evening')
  })

  it('discards edits back to what is in force', async () => {
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="theme-dark"]').setValue(true)
    await card.find('[data-testid="discard"]').trigger('click')

    expect((card.find('[data-testid="theme-light"]').element as HTMLInputElement).checked).toBe(true)
    expect(card.find('[data-testid="unsaved"]').exists()).toBe(false)
  })

  it('shows the server\'s message under the field when it refuses a value, and saves nothing', async () => {
    refuse = () => {
      throw refusal(400, 'week_hours: from must be before to', { fields: { week_hours: 'from must be before to' } })
    }
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="week_hours-from"]').setValue('22')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(card.find('[data-pref="week_hours"] [data-testid="field-error"]').text()).toBe('from must be before to')
    expect(card.find('[data-testid="unsaved"]').exists()).toBe(true)
    expect(current.displays[0]!.values.week_hours).toEqual({ from: 7, to: 21 })
  })

  it('says so when the server can\'t be reached', async () => {
    refuse = () => {
      throw new TypeError('Failed to fetch')
    }
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="theme-dark"]').setValue(true)
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(card.find('[data-testid="preferences-outcome"]').text()).toContain('reach')
  })

  it('disables Next alarm without an alarm block, and not with one', async () => {
    current = status({ alarm_configured: false })
    const without = await open()
    expect(hallway(without).find('[data-testid="night_text-next_alarm"]').attributes('disabled')).toBeDefined()
    expect(hallway(without).find('[data-testid="night_text-first_event"]').attributes('disabled')).toBeUndefined()
    expect(hallway(without).text()).toContain('Next alarm needs an alarm block')

    current = status()
    const withAlarm = await open()
    expect(hallway(withAlarm).find('[data-testid="night_text-next_alarm"]').attributes('disabled')).toBeUndefined()
  })

  it('asks for the PIN when the server wants one, and saves once it is given', async () => {
    pin = '4821'
    const wrapper = await open()
    const card = hallway(wrapper)

    await card.find('[data-testid="theme-dark"]').setValue(true)
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="pin-dialog"]').exists()).toBe(true)
    expect(puts()).toHaveLength(1)

    await wrapper.find('[data-testid="pin-input"]').setValue('4821')
    await wrapper.find('[data-testid="pin-dialog"]').find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('[data-testid="pin-dialog"]').exists()).toBe(false)
    expect(puts().map(request => [request.pin, request.body])).toEqual([[null, { set: { theme: 'dark' } }], ['4821', { set: { theme: 'dark' } }]])
    expect(card.find('[data-testid="unsaved"]').exists()).toBe(false)
  })
})

describe('the schedule preferences', () => {
  const select = (wrapper: Wrapper) => hallway(wrapper).find('[data-testid="schedule"]')
  const options = (wrapper: Wrapper) => select(wrapper).findAll('option').map(option => [option.element.getAttribute('value'), option.text()])
  const gets = () => requests.filter(request => request.method === 'GET' && request.url === '/api/schedules')

  it('lists None and the library\'s schedules by name, with None chosen when the display runs none', async () => {
    const wrapper = await open()

    expect(options(wrapper)).toEqual([['', 'None'], ['kitchen-week', 'Kitchen week'], ['holiday', 'Holiday']])
    expect((select(wrapper).element as HTMLSelectElement).value).toBe('')
    expect(gets()).toHaveLength(1)
  })

  it('shows the schedule the display runs as chosen', async () => {
    current = status({ displays: [entry('hallway', { schedule: 'holiday' }), entry('kitchen')] })
    const wrapper = await open()

    expect((select(wrapper).element as HTMLSelectElement).value).toBe('holiday')
  })

  it('saves the schedule chosen, as its id, in the display\'s preferences', async () => {
    const wrapper = await open()

    await select(wrapper).setValue('holiday')
    expect(hallway(wrapper).find('[data-testid="display-timing"] [data-testid="save"]').attributes('disabled')).toBeUndefined()
    await hallway(wrapper).find('[data-testid="display-timing"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { schedule: 'holiday' } }, pin: null }])
    expect((select(wrapper).element as HTMLSelectElement).value).toBe('holiday')
    expect(current.displays[0]!.values.schedule).toBe('holiday')
  })

  it('saves None as null', async () => {
    current = status({ displays: [entry('hallway', { schedule: 'holiday' }), entry('kitchen')] })
    const wrapper = await open()

    await select(wrapper).setValue('')
    await hallway(wrapper).find('[data-testid="display-timing"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { schedule: null } }, pin: null }])
  })

  it('does not save the schedule when it is chosen and then put back', async () => {
    const wrapper = await open()

    await select(wrapper).setValue('holiday')
    await select(wrapper).setValue('')

    expect(hallway(wrapper).find('[data-testid="display-timing"] [data-testid="save"]').attributes('disabled')).toBeDefined()
  })

  it('keeps a schedule that has left the library as a (deleted) choice, so the form does not hide what is saved', async () => {
    current = status({ displays: [entry('hallway', { schedule: 'gone' }), entry('kitchen')] })
    const wrapper = await open()

    expect(options(wrapper)).toEqual([['', 'None'], ['kitchen-week', 'Kitchen week'], ['holiday', 'Holiday'], ['gone', 'gone (deleted)']])
    expect((select(wrapper).element as HTMLSelectElement).value).toBe('gone')
  })

  it('lists only None and the schedule in force when the library can\'t be read, without calling it deleted', async () => {
    library = null
    current = status({ displays: [entry('hallway', { schedule: 'holiday' }), entry('kitchen')] })
    const wrapper = await open()

    expect(options(wrapper)).toEqual([['', 'None'], ['holiday', 'holiday']])
    expect(hallway(wrapper).find('[data-testid="display-timing"] [data-testid="save"]').attributes('disabled')).toBeDefined()
  })

  it('says a refused schedule under its field', async () => {
    const wrapper = await open()
    refuse = () => {
      throw refusal(400, 'Preferences not saved', { fields: { schedule: 'is not a schedule in the library' } })
    }

    await select(wrapper).setValue('holiday')
    await hallway(wrapper).find('[data-testid="display-timing"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(hallway(wrapper).find('[data-pref="schedule"] [data-testid="field-error"]').text()).toBe('is not a schedule in the library')
  })

  describe('Schedule resumes after', () => {
    const box = (wrapper: Wrapper) => hallway(wrapper).find('[data-testid="resume_after_minutes"]')

    it('shows the minutes in force, as a number from 1 to 1440', async () => {
      const wrapper = await open()

      expect((box(wrapper).element as HTMLInputElement).value).toBe('30')
      expect(box(wrapper).attributes('type')).toBe('number')
      expect(box(wrapper).attributes('min')).toBe('1')
      expect(box(wrapper).attributes('max')).toBe('1440')
    })

    it('saves a change', async () => {
      const wrapper = await open()

      await box(wrapper).setValue('45')
      await hallway(wrapper).find('[data-testid="display-timing"] [data-testid="save"]').trigger('click')
      await flushPromises()

      expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { resume_after_minutes: 45 } }, pin: null }])
    })

    it('saves the schedule and the minutes together', async () => {
      const wrapper = await open()

      await select(wrapper).setValue('kitchen-week')
      await box(wrapper).setValue('10')
      await hallway(wrapper).find('[data-testid="display-timing"] [data-testid="save"]').trigger('click')
      await flushPromises()

      expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/displays/hallway', body: { set: { schedule: 'kitchen-week', resume_after_minutes: 10 } }, pin: null }])
    })

    it('sends a blank box as null, for the server to turn away in its own words', async () => {
      const wrapper = await open()
      refuse = () => {
        throw refusal(400, 'Preferences not saved', { fields: { resume_after_minutes: 'must be a whole number of minutes from 1 to 1440' } })
      }

      await box(wrapper).setValue('')
      await hallway(wrapper).find('[data-testid="display-timing"] [data-testid="save"]').trigger('click')
      await flushPromises()

      expect(puts()[0]!.body).toEqual({ set: { resume_after_minutes: null } })
      expect(hallway(wrapper).find('[data-pref="resume_after_minutes"] [data-testid="field-error"]').text()).toBe('must be a whole number of minutes from 1 to 1440')
    })
  })
})

describe('the shared preferences', () => {
  it('has an Every display card with the shared values', async () => {
    const wrapper = await open()

    expect(shared(wrapper).find('h2').text()).toBe('Every display')
    // The photo frame's interval is on the Photos tab.
    expect(shared(wrapper).find('[data-testid="photo_interval_seconds"]').exists()).toBe(false)
    expect((shared(wrapper).find('[data-testid="off_after_minutes"]').element as HTMLInputElement).value).toBe('10')
    expect((shared(wrapper).find('[data-testid="night_below_lux"]').element as HTMLInputElement).value).toBe('')
    expect(shared(wrapper).find('[data-testid="quiet_hours"]').attributes('aria-checked')).toBe('false')
    expect(shared(wrapper).find('[data-testid="quiet_hours-from"]').exists()).toBe(false)
  })

  it('saves only the edited keys, with a blank lux box as null', async () => {
    current = status({ shared: { values: { ...sharedValues, night_action: 'night_view', night_below_lux: 5 } } })
    const wrapper = await open()
    const card = shared(wrapper)

    await card.find('[data-testid="night_below_lux"]').setValue('')
    await card.find('[data-testid="night_action-none"]').setValue(true)
    await card.find('[data-testid="smoothing_seconds"]').setValue('45')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()).toEqual([{ method: 'PUT', url: '/api/settings/preferences/shared', body: { set: { night_action: 'none', night_below_lux: null, smoothing_seconds: 45 } }, pin: null }])
  })

  it('offers every layout for a dark room, only while a layout is what the dark shows', async () => {
    const wrapper = await open()
    const card = shared(wrapper)
    expect(card.find('[data-testid="night_layout"]').exists()).toBe(false)

    await card.find('[data-testid="night_action-night_view"]').setValue(true)
    const select = card.find('[data-testid="night_layout"]')
    expect((select.element as HTMLSelectElement).value).toBe('premade:night')
    expect(select.findAll('option').map(option => option.text())).toEqual(['Month', 'Agenda', 'Week', 'Day parts', 'Week and photo', 'Photo frame', 'Night', 'Bedtime'])

    await select.setValue('bedtime')
    await card.find('[data-testid="night_below_lux"]').setValue('3')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()
    expect(puts()[0]!.body).toEqual({ set: { night_action: 'night_view', night_layout: 'bedtime', night_below_lux: 3 } })

    // The pre-made Night is what the server keeps as null.
    await card.find('[data-testid="night_layout"]').setValue('premade:night')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()
    expect(puts()[1]!.body).toEqual({ set: { night_layout: null } })
  })

  it('turns quiet hours on with times to edit, and sends the window', async () => {
    const wrapper = await open()
    const card = shared(wrapper)

    await card.find('[data-testid="quiet_hours"]').trigger('click')
    expect((card.find('[data-testid="quiet_hours-from"]').element as HTMLInputElement).value).toBe('22:00')
    await card.find('[data-testid="quiet_hours-to"]').setValue('06:30')
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(puts()[0]!.body).toEqual({ set: { quiet_hours: { from: '22:00', to: '06:30' } } })
  })

  it('shows the 400\'s message under the field', async () => {
    refuse = () => {
      throw refusal(400, 'night_below_lux is needed', { fields: { night_below_lux: 'is needed when night_action is night_view' } })
    }
    const wrapper = await open()
    const card = shared(wrapper)

    await card.find('[data-testid="night_action-night_view"]').setValue(true)
    await card.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(card.find('[data-pref="night_below_lux"] [data-testid="field-error"]').text()).toBe('is needed when night_action is night_view')
  })

  it('says the policies need MQTT when there is no mqtt block, and not when there is', async () => {
    current = status({ mqtt_configured: false })
    const without = await open()
    expect(shared(without).find('[data-testid="mqtt-note"]').text()).toContain('mqtt block')

    current = status()
    const withMqtt = await open()
    expect(shared(withMqtt).find('[data-testid="mqtt-note"]').exists()).toBe(false)
  })
})

describe('when the preferences can\'t be read', () => {
  it('shows a notice and no forms, and the rest of the tab still works', async () => {
    fetchMock.mockImplementation((url: string, options?: object) => {
      if (url === '/api/settings/preferences') throw new TypeError('Failed to fetch')
      return server(url, options)
    })
    const wrapper = await open()

    expect(wrapper.find('[data-testid="preferences-failed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="display-card"]').exists()).toBe(true)
    expect(wrapper.find('[data-preferences]').exists()).toBe(false)
  })
})
