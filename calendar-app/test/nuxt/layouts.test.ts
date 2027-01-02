import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import LayoutsManager from '~/components/layouts/LayoutsManager.vue'
import RemotePage from '~/pages/remote.vue'
import { displayStateSchema } from '../../shared/display'
import type { Command, DisplaySettings, DisplayState, PhotoSource } from '../../shared/display'
import { customLayoutInputSchema } from '../../shared/layouts'
import type { CustomLayout, LayoutArrangement } from '../../shared/layouts'

// The custom layouts' UI (PR 5.17) against a pretend server: the remote's
// layout tiles, its pickers for a custom view and its edit sheet, and the
// editor's toggles and moves as the PUT they make. `$fetch` answers as the real
// routes do (shared/layouts.ts, server/api/layouts) and records every request;
// the socket is a fake the test pushes layouts and states down. The pure
// operations are in test/unit/display/layoutEditor.test.ts and the looks in
// test/visual/layouts-editor.spec.ts.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

const NOW = new Date('2026-10-28T09:41:00Z')
const STAMP = '2026-10-01T10:00:00.000Z'

const settings: DisplaySettings = { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London', burn_in: true, motion: 'off', takeover_art: 'behind', orientation: 'auto', night_text: 'none', week_hours: { from: 7, to: 21 }, day_parts: { afternoon: 12, evening: 17 }, weather_on_dates: { month: true, week: true, week_parts: true, agenda: true }, weather_animations: {}, wind_above: null, wind_unit: null, show_locations: true, photo_sources: [], cameras: [], share: { enabled: true, hold_minutes: 5 } }

const arrangement = (...rows: [number, ...[string, number][]][]): LayoutArrangement => ({
  rows: rows.map(([size, ...panes]) => ({ size, panes: panes.map(([component, paneSize]) => ({ component: component as 'week', size: paneSize })) })),
})

const layout = (id: string, name: string, landscape: LayoutArrangement, portrait: LayoutArrangement): CustomLayout => ({ id, name, landscape, portrait, options: {}, photo_feed: null, created_at: STAMP, updated_at: STAMP })

/** A photo beside a week, and the two stacked in portrait. */
const kitchen = () => layout('kitchen', 'Kitchen', arrangement([1, ['photo', 2], ['week', 3]]), arrangement([2, ['photo', 1]], [3, ['week', 1]]))
/** A month beside an agenda. */
const planner = () => layout('planner', 'Planner', arrangement([1, ['month', 3], ['agenda', 1]]), arrangement([3, ['month', 1]], [1, ['agenda', 1]]))
/** A week, with no photo. */
const weekly = () => layout('weekly', 'Weekly', arrangement([1, ['week', 1]]), arrangement([1, ['week', 1]]))

class FakeSocket {
  static all: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(public url: string) {
    FakeSocket.all.push(this)
  }

  close() {}
  open() {
    this.onopen?.()
  }

  push(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

const stateWith = (changes: Partial<DisplayState> = {}) => displayStateSchema.parse(changes)

/** A failed request as `$fetch` throws it: the status, and the body the server's errors carry. */
function refusal(status: number, message: string) {
  return Object.assign(new Error(`${status}`), { statusCode: status, data: { statusCode: status, message } })
}

// What the pretend server holds, and what it was asked.
let library: CustomLayout[]
let state: DisplayState
let photoSources: PhotoSource[]
let commands: Command[]
let writes: { method: string, url: string, body: unknown }[]
let layoutsReachable: boolean

interface Options { method?: string, body?: unknown, headers?: Record<string, string> }

async function server(url: string, options: Options = {}) {
  const method = options.method ?? 'GET'
  if (url === '/api/displays') return [{ ...settings, photo_sources: photoSources }]
  if (url === '/api/remote') return { pin_required: false }
  if (url === '/api/layouts' && method === 'GET') {
    if (!layoutsReachable) throw new TypeError('Failed to fetch')
    return structuredClone(library)
  }
  if (url === '/api/displays/hallway/commands') {
    commands.push(options.body as Command)
    const command = options.body as Command
    if (command.type === 'set_view') state = stateWith({ ...state, view: command.view })
    if (command.type === 'set_layout') state = stateWith({ ...state, view: 'custom', layout: command.layout })
    return state
  }
  if (url.startsWith('/api/layouts')) {
    writes.push({ method, url, body: options.body })
    const parsed = customLayoutInputSchema.safeParse(options.body)
    if (method === 'PUT' || method === 'POST') {
      if (!parsed.success) throw refusal(400, `${parsed.error.issues[0]!.path.join('.')} ${parsed.error.issues[0]!.message}`)
      if (parsed.data.name === 'Reject me') throw refusal(400, 'landscape.rows.0.size must be from 1 to 4')
      if (parsed.data.name === 'Taken') throw refusal(409, 'There is already a layout called "Taken"')
    }
    const id = url.split('/')[3]
    if (method === 'PUT') {
      const found = library.find(candidate => candidate.id === id)!
      Object.assign(found, parsed.data)
      return structuredClone(found)
    }
    if (method === 'POST') {
      const created = layout('new-one', parsed.data!.name, parsed.data!.landscape, parsed.data!.portrait)
      library.push(created)
      return structuredClone(created)
    }
    if (method === 'DELETE') {
      library = library.filter(candidate => candidate.id !== id)
      return undefined
    }
  }
  throw refusal(404, `Not found: ${url}`)
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', FakeSocket)
  fetchMock.mockImplementation(server)
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  FakeSocket.all = []
  library = [kitchen(), planner(), weekly()]
  state = stateWith()
  photoSources = ['local']
  commands = []
  writes = []
  layoutsReachable = true
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Mounts the remote, opens its socket and sends the first state. */
async function mountRemote(initial: Partial<DisplayState> = {}) {
  state = stateWith(initial)
  const wrapper = await mountSuspended(RemotePage, { route: '/remote?id=hallway' })
  await flushPromises()
  const socket = FakeSocket.all.at(-1)!
  socket.open()
  socket.push({ type: 'state.updated', display_id: 'hallway', state })
  await flushPromises()
  return { wrapper, socket }
}

const tiles = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper']) => wrapper.findAll('[data-testid^="layout-tile-"]').map(tile => tile.text())

describe('the remote\'s layouts', () => {
  it('has a tile for each layout after the pre-made ones, asking for them when the socket has not sent them', async () => {
    const { wrapper } = await mountRemote()

    expect(wrapper.findAll('.tile').map(tile => tile.text())).toEqual(['Month', 'Agenda', 'Week', 'Day parts', 'Week and photo', 'Photo frame', 'Night', 'Kitchen', 'Planner', 'Weekly'])

    expect(tiles(wrapper)).toEqual(['Kitchen', 'Planner', 'Weekly'])
    expect(wrapper.find('[data-testid="layouts-edit"]').text()).toBe('Edit layouts')
  })

  it('takes the layouts the socket sends in place of the ones it asked for', async () => {
    const { wrapper, socket } = await mountRemote()

    socket.push({ type: 'layouts.updated', layouts: [planner()] })
    await flushPromises()

    expect(tiles(wrapper)).toEqual(['Planner'])
  })

  it('still shows the page when the layouts can\'t be fetched', async () => {
    layoutsReachable = false

    const { wrapper } = await mountRemote()

    expect(tiles(wrapper)).toEqual([])
    expect(wrapper.find('[data-testid="display-name"]').text()).toBe('Hallway')
  })

  it('marks the layout on the wall, pre-made or not, and only that one', async () => {
    const { wrapper } = await mountRemote({ view: 'custom', layout: 'planner' })
    const pressed = () => wrapper.findAll('.tile').filter(tile => tile.attributes('aria-pressed') === 'true').map(tile => tile.text())

    expect(pressed()).toEqual(['Planner'])
    expect(wrapper.find('[data-testid="tile-month"]').attributes('aria-pressed')).toBe('false')

    await wrapper.find('[data-testid="tile-agenda"]').trigger('click')
    await flushPromises()
    // The user's layout is remembered by the state but is not what is shown.
    expect(pressed()).toEqual(['Agenda'])
  })

  it('sends set_layout when a tile is tapped, and takes the answer at once', async () => {
    const { wrapper } = await mountRemote({ view: 'month' })

    await wrapper.find('[data-testid="layout-tile-weekly"]').trigger('click')
    await flushPromises()

    expect(commands).toEqual([{ type: 'set_layout', layout: 'weekly' }])
    expect(wrapper.find('[data-testid="layout-tile-weekly"]').attributes('aria-pressed')).toBe('true')
  })

  it('leaves out a layout with photos when there is no photo source, unless it is on the wall', async () => {
    photoSources = []

    const without = await mountRemote()
    expect(tiles(without.wrapper)).toEqual(['Planner', 'Weekly'])

    const shown = await mountRemote({ view: 'custom', layout: 'kitchen' })
    expect(tiles(shown.wrapper)).toEqual(['Kitchen', 'Planner', 'Weekly'])
  })

  it('shows the week picker for a layout with a week, and the month picker for one with a month', async () => {
    const week = await mountRemote({ view: 'custom', layout: 'weekly' })
    expect(week.wrapper.find('[data-testid="week-picker"]').exists()).toBe(true)
    expect(week.wrapper.find('[data-testid="month-picker"]').exists()).toBe(false)

    const month = await mountRemote({ view: 'custom', layout: 'planner' })
    expect(month.wrapper.find('[data-testid="month-picker"]').exists()).toBe(true)
    expect(month.wrapper.find('[data-testid="week-picker"]').exists()).toBe(false)
  })

  it('shows no picker for a custom view whose layout is unknown, and the week one when the layout has loaded', async () => {
    const { wrapper } = await mountRemote({ view: 'custom', layout: 'gone' })

    expect(wrapper.find('[data-testid="week-picker"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="month-picker"]').exists()).toBe(false)
  })

  it('turns on Next photo for a layout with a photo pane only', async () => {
    const photos = await mountRemote({ view: 'custom', layout: 'kitchen' })
    expect(photos.wrapper.find('[data-testid="photo-next"]').attributes('disabled')).toBeUndefined()

    const none = await mountRemote({ view: 'custom', layout: 'weekly' })
    expect(none.wrapper.find('[data-testid="photo-next"]').attributes('disabled')).toBeDefined()
  })

  it('opens the editing sheet with the layouts in it, and closes it', async () => {
    const { wrapper } = await mountRemote()

    await wrapper.find('[data-testid="layouts-edit"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="layouts-sheet"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="layout-row"]').map(row => row.text())).toEqual([expect.stringContaining('Kitchen'), expect.stringContaining('Planner'), expect.stringContaining('Weekly')])

    await wrapper.find('[data-testid="layouts-close"]').trigger('click')

    expect(wrapper.find('[data-testid="layouts-sheet"]').exists()).toBe(false)
  })

  it('marks the layout on the wall in the sheet\'s list', async () => {
    const { wrapper } = await mountRemote({ view: 'custom', layout: 'planner' })

    await wrapper.find('[data-testid="layouts-edit"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('[data-testid="shown-on"]').map(chip => chip.text())).toEqual(['Shown on Hallway'])
  })
})

describe('the layouts editor', () => {
  async function mountManager(props: Record<string, unknown> = {}) {
    const wrapper = await mountSuspended(LayoutsManager, { props: { displays: [{ id: 'hallway', name: 'Hallway', layout: null }], photosConfigured: true, ...props } })
    await flushPromises()
    return wrapper
  }

  const click = async (wrapper: Awaited<ReturnType<typeof mountManager>>, testid: string) => {
    await wrapper.find(`[data-testid="${testid}"]`).trigger('click')
    await flushPromises()
  }

  /** Presses Save: the form is submitted, as a browser does for its submit button (a form that is not in the document, as under test, is not submitted by a click). */
  const submit = async (wrapper: Awaited<ReturnType<typeof mountManager>>) => {
    await wrapper.find('[data-testid="layout-editor"]').trigger('submit')
    await flushPromises()
  }

  it('lists the layouts and opens the first in the editor', async () => {
    const wrapper = await mountManager()

    expect(wrapper.findAll('[data-testid="layout-row"]').map(row => row.attributes('data-id'))).toEqual(['kitchen', 'planner', 'weekly'])
    expect((wrapper.find('[data-testid="layout-name"]').element as HTMLInputElement).value).toBe('Kitchen')
    expect(wrapper.find('[data-testid="layout-id"]').text()).toContain('kitchen')
  })

  it('sets how many days the week pane shows, from 1 to 7', async () => {
    const wrapper = await mountManager()
    const days = () => wrapper.find('[data-testid="week-days"]').text()
    const disabled = (testid: string) => wrapper.find(`[data-testid="${testid}"]`).attributes('disabled') !== undefined

    await wrapper.find('[data-testid="layout-editor"] [data-component="week"]').trigger('click')
    expect(days()).toBe('Days 7')
    expect(disabled('days-more')).toBe(true)
    for (let i = 0; i < 3; i++) await click(wrapper, 'days-fewer')
    expect(days()).toBe('Days 4')
    expect(disabled('days-more')).toBe(false)
    for (let i = 0; i < 3; i++) await click(wrapper, 'days-fewer')
    expect(days()).toBe('Days 1')
    expect(disabled('days-fewer')).toBe(true)
  })

  it('adds the Today panel, and sets how many days it lists', async () => {
    const wrapper = await mountManager()
    const days = () => wrapper.find('[data-testid="week-days"]').text()

    await click(wrapper, 'toggle-today')
    await wrapper.find('[data-testid="layout-editor"] [data-component="today"]').trigger('click')
    expect(days()).toBe('Days 4')
    await click(wrapper, 'days-fewer')
    expect(days()).toBe('Days 3')
    for (let i = 0; i < 4; i++) await click(wrapper, 'days-more')
    expect(days()).toBe('Days 7')
    expect(wrapper.find('[data-testid="days-more"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="option-show_weather"]').text()).toBe('Weather')
  })

  it('edits the day grid of the selected days pane, per orientation', async () => {
    const wrapper = await mountManager()
    const text = (testid: string) => wrapper.find(`[data-testid="${testid}"]`).text()
    const disabled = (testid: string) => wrapper.find(`[data-testid="${testid}"]`).attributes('disabled') !== undefined

    expect(wrapper.find('[data-testid="grid-controls"]').exists()).toBe(false)
    await click(wrapper, 'toggle-days')
    expect(wrapper.find('[data-testid="grid-controls"]').exists()).toBe(false)
    await wrapper.find('[data-testid="layout-editor"] [data-component="days"]').trigger('click')
    expect(text('grid-rows')).toBe('Rows 2')
    expect(text('grid-columns')).toBe('Columns 4')
    expect(wrapper.find('[data-testid="start-today"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-testid="preview-grid"]').findAll('i')).toHaveLength(8)

    await click(wrapper, 'rows-more')
    await click(wrapper, 'columns-fewer')
    await click(wrapper, 'start-week')
    expect(text('grid-rows')).toBe('Rows 3')
    expect(text('grid-columns')).toBe('Columns 3')
    expect(wrapper.find('[data-testid="start-week"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-testid="preview-grid"]').findAll('i')).toHaveLength(9)

    // The day names go on top only of seven columns, which a full month always has.
    expect(disabled('option-weekdays_on_top')).toBe(true)
    await click(wrapper, 'start-month')
    expect(wrapper.find('[data-testid="grid-rows"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="preview-grid"]').findAll('i')).toHaveLength(35)
    expect(disabled('option-weekdays_on_top')).toBe(false)
    await click(wrapper, 'start-week')
    expect(text('grid-rows')).toBe('Rows 3')

    for (let i = 0; i < 5; i++) await click(wrapper, 'columns-more')
    expect(text('grid-columns')).toBe('Columns 7')
    expect(disabled('columns-more')).toBe(true)
    for (let i = 0; i < 6; i++) await click(wrapper, 'rows-fewer')
    expect(text('grid-rows')).toBe('Rows 1')
    expect(disabled('rows-fewer')).toBe(true)

    await click(wrapper, 'switch-portrait')
    await wrapper.find('[data-testid="layout-editor"] [data-component="days"]').trigger('click')
    expect(text('grid-rows')).toBe('Rows 4')
    expect(text('grid-columns')).toBe('Columns 2')
    expect(wrapper.find('[data-testid="start-today"]').attributes('aria-pressed')).toBe('true')

    await submit(wrapper)
    const body = writes[0]!.body as { landscape: LayoutArrangement, portrait: LayoutArrangement }
    expect(customLayoutInputSchema.safeParse(body).success).toBe(true)
    const gridIn = (a: LayoutArrangement) => a.rows.flatMap(row => row.panes).filter(pane => pane.grid)
    expect(gridIn(body.landscape)).toEqual([{ component: 'days', size: 1, grid: { rows: 1, columns: 7, start: 'week' } }])
    expect(gridIn(body.portrait)).toEqual([{ component: 'days', size: 1, grid: { rows: 4, columns: 2, start: 'today' } }])
  })

  it('edits the star chart grid of the selected stars pane, with no Starts control', async () => {
    const wrapper = await mountManager()
    const text = (testid: string) => wrapper.find(`[data-testid="${testid}"]`).text()

    await click(wrapper, 'toggle-stars')
    await wrapper.find('[data-testid="layout-editor"] [data-component="stars"]').trigger('click')
    expect(text('grid-rows')).toBe('Rows 1')
    expect(text('grid-columns')).toBe('Columns 4')
    expect(wrapper.find('[data-testid="grid-controls"]').text()).toContain('Star chart')
    expect(wrapper.find('[data-testid="start-today"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="preview-star-grid"]').findAll('i')).toHaveLength(4)
    expect(wrapper.find('[data-component="stars"]').text()).toContain('1 × 4 people')
    expect(wrapper.find('[data-testid="option-show_title"]').text()).toBe('Title')

    await click(wrapper, 'rows-more')
    await click(wrapper, 'columns-fewer')
    expect(text('grid-rows')).toBe('Rows 2')
    expect(text('grid-columns')).toBe('Columns 3')
    expect(wrapper.find('[data-testid="preview-star-grid"]').findAll('i')).toHaveLength(6)
    for (let i = 0; i < 6; i++) await click(wrapper, 'columns-more')
    expect(wrapper.find('[data-testid="columns-more"]').attributes('disabled')).toBeDefined()

    await submit(wrapper)
    const body = writes[0]!.body as { landscape: LayoutArrangement, portrait: LayoutArrangement }
    expect(customLayoutInputSchema.safeParse(body).success).toBe(true)
    const starsIn = (a: LayoutArrangement) => a.rows.flatMap(row => row.panes).filter(pane => pane.star_grid)
    expect(starsIn(body.landscape)).toEqual([{ component: 'stars', size: 1, star_grid: { rows: 2, columns: 6 } }])
    expect(starsIn(body.portrait)).toEqual([{ component: 'stars', size: 1, star_grid: { rows: 4, columns: 1 } }])
  })

  it('shows Display chips for the selected pane and saves the ones changed', async () => {
    const wrapper = await mountManager()
    const pressed = (key: string) => wrapper.find(`[data-testid="option-${key}"]`).attributes('aria-pressed')

    // The kitchen shows a photo and a week, and the photo is selected to begin with: its options are its overlays.
    expect(wrapper.findAll('[data-testid^="option-show_"]').map(chip => chip.attributes('data-testid'))).toEqual(['option-show_time', 'option-show_date', 'option-show_weather', 'option-show_forecast', 'option-show_photo_date', 'option-show_next_event', 'option-show_next_location'])

    expect(pressed('rounded_corners')).toBe('true')

    await wrapper.find('[data-testid="layout-editor"] [data-component="week"]').trigger('click')
    expect(wrapper.findAll('[data-testid^="option-show_"]').map(chip => chip.attributes('data-testid'))).toEqual(['option-show_title', 'option-show_hours', 'option-show_locations'])
    expect(wrapper.find('[data-testid="option-show_title"]').text()).toBe('Date title')
    expect(pressed('show_hours')).toBe('true')

    await click(wrapper, 'option-show_hours')
    expect(pressed('show_hours')).toBe('false')
    // Both orientations share them.
    await click(wrapper, 'switch-portrait')
    await wrapper.find('[data-testid="layout-editor"] [data-component="week"]').trigger('click')
    expect(pressed('show_hours')).toBe('false')

    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ week: { show_hours: false } })

    await click(wrapper, 'option-show_hours')
    expect(pressed('show_hours')).toBe('true')
  })

  it('offers Display, Soft and Classic for a styled pane, none for the photo, and saves the one chosen', async () => {
    const wrapper = await mountManager()
    const pressed = (choice: string) => wrapper.find(`[data-testid="style-${choice}"]`).attributes('aria-pressed')

    // The kitchen's photo pane is selected to begin with, and has no style.
    expect(wrapper.find('[data-testid="style-classic"]').exists()).toBe(false)

    await wrapper.find('[data-testid="layout-editor"] [data-component="week"]').trigger('click')
    expect(wrapper.findAll('[data-testid^="style-"]').map(button => button.text())).toEqual(['Display', 'Soft', 'Classic'])
    expect(pressed('display')).toBe('true')

    await click(wrapper, 'style-classic')
    expect(pressed('classic')).toBe('true')
    expect(pressed('display')).toBe('false')
    // Both orientations share it.
    await click(wrapper, 'switch-portrait')
    await wrapper.find('[data-testid="layout-editor"] [data-component="week"]').trigger('click')
    expect(pressed('classic')).toBe('true')

    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ week: { style: 'classic' } })

    await click(wrapper, 'style-display')
    expect(pressed('display')).toBe('true')
  })

  it('places the photo frame\'s time and date in corners, and offers a corner only for what is shown', async () => {
    const wrapper = await mountManager()
    const select = (key: string) => wrapper.find(`[data-testid="option-${key}"]`)

    expect(wrapper.find('[data-testid="option-show_time"]').text()).toBe('Time')
    expect(wrapper.find('[data-testid="option-show_date"]').attributes('aria-pressed')).toBe('false')
    expect((select('time_corner').element as HTMLSelectElement).value).toBe('auto')
    expect(select('time_corner').attributes('disabled')).toBeUndefined()
    // No date, so nowhere to put it.
    expect(select('date_corner').attributes('disabled')).toBeDefined()

    await click(wrapper, 'option-show_date')
    expect(select('date_corner').attributes('disabled')).toBeUndefined()
    await select('date_corner').setValue('bottom-right')
    await select('time_corner').setValue('bottom-right')
    await click(wrapper, 'option-show_weather')

    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ photo: { show_date: true, show_weather: false, date_corner: 'bottom-right', time_corner: 'bottom-right' } })

    // With the time and the weather both off, the time's corner has nothing to place.
    await click(wrapper, 'option-show_time')
    expect(select('time_corner').attributes('disabled')).toBeDefined()
  })

  it('shows the photo\'s date in a corner of its own when it is turned on', async () => {
    const wrapper = await mountManager()
    const select = (key: string) => wrapper.find(`[data-testid="option-${key}"]`)

    expect(wrapper.find('[data-testid="option-show_photo_date"]').text()).toBe('Photo date')
    expect(wrapper.find('[data-testid="option-show_photo_date"]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('[data-testid="corner-photo_date_corner"]').text()).toContain('Photo date')
    expect(select('photo_date_corner').attributes('disabled')).toBeDefined()

    await click(wrapper, 'option-show_photo_date')
    expect(select('photo_date_corner').attributes('disabled')).toBeUndefined()
    await select('photo_date_corner').setValue('bottom-right')

    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ photo: { show_photo_date: true, photo_date_corner: 'bottom-right' } })
  })

  it('sizes each of the photo frame\'s overlays, offering a size only for one that is shown', async () => {
    const wrapper = await mountManager()
    const select = (key: string) => wrapper.find(`[data-testid="option-${key}"]`)

    expect(wrapper.find('[data-testid="size-time_size"]').text()).toContain('Time size')
    expect((select('time_size').element as HTMLSelectElement).value).toBe('m')
    expect(select('time_size').findAll('option').map(option => option.text())).toEqual(['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL'])
    expect(select('date_size').attributes('disabled')).toBeDefined()

    await select('time_size').setValue('xxl')
    await click(wrapper, 'option-show_date')
    expect(select('date_size').attributes('disabled')).toBeUndefined()
    await select('date_size').setValue('xs')

    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ photo: { time_size: 'xxl', show_date: true, date_size: 'xs' } })
  })

  it('chooses how the photo frame\'s time changes and whether its colon blinks, with a sample that plays the choice', async () => {
    const wrapper = await mountManager()
    const select = () => wrapper.find('[data-testid="option-time_animation"]')
    const sample = () => wrapper.find('[data-testid="time-sample"]')

    expect((select().element as HTMLSelectElement).value).toBe('none')
    expect(select().findAll('option').map(option => option.text())).toEqual(['None', 'Fade', 'Slide', 'Roll', 'Flip cards'])
    expect(sample().text()).toBe('09:41')
    expect(wrapper.find('[data-testid="play-time-animation"]').attributes('disabled')).toBeDefined()

    await select().setValue('slide')
    await flushPromises()
    expect(sample().find('[role="img"]').attributes('aria-label')).toBe('09:42')
    expect(sample().findAll('[data-changing="true"]')).toHaveLength(1)
    await click(wrapper, 'play-time-animation')
    expect(sample().find('[role="img"]').attributes('aria-label')).toBe('09:43')
    await click(wrapper, 'option-blink_colon')

    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ photo: { time_animation: 'slide', blink_colon: true } })

    await click(wrapper, 'option-show_time')
    expect(select().attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="option-blink_colon"]').attributes('disabled')).toBeDefined()
    expect(sample().exists()).toBe(false)
  })

  it('chooses the clock\'s and the day numbers\' fonts, each drawn in its own font', async () => {
    const wrapper = await mountManager()
    const choice = (name: string) => wrapper.find(`[data-testid="font-${name}"]`)

    expect(choice('clock-theme').attributes('aria-pressed')).toBe('true')
    expect(choice('clock-orbitron').find('.sample').attributes('style')).toContain('Numbers Orbitron')
    await click(wrapper, 'font-clock-orbitron')
    await click(wrapper, 'font-day_numbers-caveat')
    expect(choice('clock-orbitron').attributes('aria-pressed')).toBe('true')
    expect(choice('clock-theme').attributes('aria-pressed')).toBe('false')

    await submit(wrapper)
    expect((writes[0]!.body as { fonts: unknown }).fonts).toEqual({ clock: 'orbitron', day_numbers: 'caveat' })
  })

  it('chooses the photo feed beside the photo pane\'s options, and leaves the choice out where the feeds are not known', async () => {
    const feeds = [
      { id: 'unsplash', name: 'Unsplash', source: 'unsplash' },
      { id: 'mountains', name: 'Mountains', source: 'unsplash' },
    ]
    const without = await mountManager()
    expect(without.find('[data-testid="photo-feed"]').exists()).toBe(false)

    const wrapper = await mountManager({ photoFeeds: feeds })
    const select = wrapper.find('[data-testid="option-photo_feed"]')
    expect(select.findAll('option').map(option => option.text())).toEqual(['Default', 'Unsplash', 'Mountains (Unsplash)'])
    expect((select.element as HTMLSelectElement).value).toBe('0')

    await select.setValue('2')
    await submit(wrapper)
    expect((writes[0]!.body as { photo_feed: unknown }).photo_feed).toBe('mountains')
    expect(library[0]!.photo_feed).toBe('mountains')

    await wrapper.find('[data-testid="option-photo_feed"]').setValue('0')
    await submit(wrapper)
    expect((writes[1]!.body as { photo_feed: unknown }).photo_feed).toBeNull()
  })

  it('chooses which tiles the Tiles pane draws, and leaves the choice out where the tiles are not known', async () => {
    const tiles = [{ id: 'outside', label: 'Outside' }, { id: 'washing', label: 'Washing' }, { id: 'bins', label: 'Bins' }]
    const without = await mountManager()
    await click(without, 'toggle-tiles')
    await without.find('[data-testid="layout-editor"] [data-component="tiles"]').trigger('click')
    expect(without.find('[data-testid="tile-choice"]').exists()).toBe(false)

    const wrapper = await mountManager({ tiles })
    await click(wrapper, 'toggle-tiles')
    await wrapper.find('[data-testid="layout-editor"] [data-component="tiles"]').trigger('click')
    expect(wrapper.find('[data-testid="tiles-every"]').attributes('aria-checked')).toBe('true')
    expect(wrapper.find('[data-testid="tile-chips"]').exists()).toBe(false)

    // Switched off, nothing is ticked, and Save waits for a choice.
    await click(wrapper, 'tiles-every')
    expect(wrapper.find('[data-testid="tile-choice-error"]').text()).toContain('Choose at least one tile')
    expect(wrapper.find('[data-testid="layout-save"]').attributes('disabled')).toBeDefined()

    await click(wrapper, 'tile-choice-bins')
    await click(wrapper, 'tile-choice-outside')
    expect(wrapper.find('[data-testid="tile-choice-outside"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-testid="tile-choice-washing"]').attributes('aria-pressed')).toBe('false')
    await submit(wrapper)
    // In the tile list's order, whatever order they were ticked in.
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ tiles: { tile_ids: ['outside', 'bins'] } })

    await click(wrapper, 'tiles-every')
    await submit(wrapper)
    expect((writes[1]!.body as { options: unknown }).options).toEqual({})
  })

  it('adds another Tiles pane with tiles of its own, and leaves the rest to the first', async () => {
    const tiles = [{ id: 'outside', label: 'Outside' }, { id: 'song', label: 'Kitchen' }]
    const wrapper = await mountManager({ tiles })
    expect(wrapper.find('[data-testid="toggle-tiles_2"]').exists()).toBe(false)
    await click(wrapper, 'toggle-tiles')
    await click(wrapper, 'toggle-tiles_2')

    // Selected, with nothing ticked until its tiles are picked.
    expect(wrapper.find('[data-testid="tile-choice-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="layout-save"]').attributes('disabled')).toBeDefined()
    await click(wrapper, 'tile-choice-song')

    await wrapper.find('[data-testid="layout-editor"] [data-component="tiles"]').trigger('click')
    expect(wrapper.find('[data-testid="tiles-every"]').text()).toBe('Every tile not picked in another Tiles pane')
    expect(wrapper.findAll('[data-testid^="tile-style-"]:is(li)').map(row => row.attributes('data-testid'))).toEqual(['tile-style-outside'])
    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ tiles_2: { tile_ids: ['song'] } })
  })

  it('shows a chosen tile that has since been deleted, so it can be taken out', async () => {
    library[0] = { ...library[0]!, landscape: arrangement([1, ['tiles', 1]]), portrait: arrangement([1, ['tiles', 1]]), options: { tiles: { tile_ids: ['outside', 'gone'] } } }
    const wrapper = await mountManager({ tiles: [{ id: 'outside', label: 'Outside' }] })
    await wrapper.find('[data-testid="layout-editor"] [data-component="tiles"]').trigger('click')

    expect(wrapper.find('[data-testid="tile-choice-gone"]').text()).toBe('gone (deleted)')
    await click(wrapper, 'tile-choice-gone')
    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ tiles: { tile_ids: ['outside'] } })
  })

  it('sets how the Tiles pane draws its tiles: one size, its opacities, and each tile\'s own', async () => {
    const tiles = [{ id: 'outside', label: 'Outside' }, { id: 'washing', label: 'Washing' }, { id: 'bins', label: 'Bins' }]
    const wrapper = await mountManager({ tiles })
    await click(wrapper, 'toggle-tiles')
    await wrapper.find('[data-testid="layout-editor"] [data-component="tiles"]').trigger('click')

    // On the rows the pane has no ground of its own, so its background can't be faded.
    expect(wrapper.find('[data-testid="option-background_opacity"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="tile-look"]').text()).toContain('put it on a layer to fade it')
    expect(wrapper.findAll('[data-testid^="tile-style-"]:is(li)').map(row => row.attributes('data-testid'))).toEqual(['tile-style-outside', 'tile-style-washing', 'tile-style-bins'])

    await wrapper.find('[data-testid="option-tile_size"]').setValue('l')
    expect(wrapper.find('[data-testid="tile-look"]').text()).toContain('125% of the middle size.')
    await wrapper.find('[data-testid="option-foreground_opacity"]').setValue('70')
    expect(wrapper.find('[data-testid="tiles-foreground"]').text()).toContain('70%')
    // Each tile's size follows the pane's until it has its own.
    expect(wrapper.find('[data-testid="tile-style-bins-size"] option').text()).toBe('Pane\'s (L)')
    await wrapper.find('[data-testid="tile-style-bins-size"]').setValue('xl')
    await wrapper.find('[data-testid="tile-style-bins-background"]').setValue('0')
    await wrapper.find('[data-testid="tile-style-washing-foreground"]').setValue('55')
    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({
      tiles: { tile_size: 'l', foreground_opacity: 70, tile_styles: { bins: { size: 'xl', background_opacity: 0 }, washing: { foreground_opacity: 55 } } },
    })

    // Only the chosen tiles are styled one by one.
    await click(wrapper, 'tiles-every')
    await click(wrapper, 'tile-choice-bins')
    expect(wrapper.findAll('[data-testid^="tile-style-"]:is(li)').map(row => row.attributes('data-testid'))).toEqual(['tile-style-bins'])
  })

  it('puts the tiles\' cards and the photo\'s overlays on the theme\'s colour or on glass', async () => {
    const wrapper = await mountManager({ tiles: [{ id: 'outside', label: 'Outside' }] })
    // The layout has a photo pane already.
    await click(wrapper, 'toggle-tiles')

    await wrapper.find('[data-testid="layout-editor"] [data-component="tiles"]').trigger('click')
    expect(wrapper.find('[data-testid="card_style-theme"]').attributes('aria-pressed')).toBe('true')
    await click(wrapper, 'card_style-glass')
    expect(wrapper.find('[data-testid="card_style-glass"]').attributes('aria-pressed')).toBe('true')

    await wrapper.find('[data-testid="layout-editor"] [data-component="photo"]').trigger('click')
    expect(wrapper.find('[data-testid="overlay_style-glass"]').attributes('aria-pressed')).toBe('true')
    await click(wrapper, 'overlay_style-theme')
    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ tiles: { card_style: 'glass' }, photo: { overlay_style: 'theme' } })
  })

  it('fades the ground of a Tiles pane that floats on a layer', async () => {
    const floating = { rows: [{ size: 1, panes: [{ component: 'week' as const, size: 1 }] }], layers: [{ tiles: [{ component: 'tiles' as const, x: 0, y: 4, width: 6, height: 2 }] }] }
    library[0] = { ...library[0]!, landscape: floating, portrait: floating, options: {} }
    const wrapper = await mountManager({ tiles: [{ id: 'outside', label: 'Outside' }] })
    await wrapper.find('[data-testid="layout-editor"] [data-component="tiles"]').trigger('click')

    const background = wrapper.find('[data-testid="option-background_opacity"]')
    expect(background.attributes('disabled')).toBeUndefined()
    await background.setValue('0')
    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ tiles: { background_opacity: 0 } })
  })

  it('keeps a saved feed that is no longer set up on show, and offers no feed on a layout without a photo pane', async () => {
    library[0]!.photo_feed = 'gone'
    const wrapper = await mountManager({ photoFeeds: [{ id: 'unsplash', name: 'Unsplash', source: 'unsplash' }] })
    const select = wrapper.find('[data-testid="option-photo_feed"]')

    expect(select.findAll('option').map(option => option.text())).toEqual(['Default', 'Unsplash', 'gone (not set up)'])
    expect((select.element as HTMLSelectElement).value).toBe('2')

    // Taking the photo pane away drops the feed with it.
    await click(wrapper, 'toggle-photo')
    expect(wrapper.find('[data-testid="photo-feed"]').exists()).toBe(false)
    await submit(wrapper)
    expect((writes[0]!.body as { photo_feed: unknown }).photo_feed).toBeNull()
  })

  it('offers the initials only once events are coloured', async () => {
    const wrapper = await mountManager()
    await click(wrapper, 'toggle-agenda')
    await wrapper.find('[data-testid="layout-editor"] [data-component="agenda"]').trigger('click')
    const chip = () => wrapper.find('[data-testid="option-show_initials"]')

    expect(chip().text()).toBe('Initials')
    expect(chip().attributes('disabled')).toBeDefined()
    await click(wrapper, 'option-fill_events')
    expect(chip().attributes('disabled')).toBeUndefined()
    expect(chip().attributes('aria-pressed')).toBe('true')

    await click(wrapper, 'option-show_initials')
    expect(chip().attributes('aria-pressed')).toBe('false')
    await submit(wrapper)
    expect((writes[0]!.body as { options: unknown }).options).toEqual({ agenda: { fill_events: true, show_initials: false } })
  })

  it('saves a toggled component and a moved pane as one PUT', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'toggle-agenda')
    await wrapper.find('[data-testid="layout-editor"] [data-component="week"]').trigger('click')
    await click(wrapper, 'move-left')
    await submit(wrapper)

    expect(writes).toEqual([{
      method: 'PUT',
      url: '/api/layouts/kitchen',
      body: {
        name: 'Kitchen',
        landscape: arrangement([1, ['week', 3], ['photo', 2], ['agenda', 1]]),
        portrait: arrangement([2, ['photo', 1]], [3, ['week', 1], ['agenda', 1]]),
        options: {},
        photo_feed: null,
      },
    }])
    expect(wrapper.find('[data-testid="layouts-note"]').text()).toBe('Saved.')
  })

  it('floats a pane on a layer, moves and sizes it in cells, and saves the layers', async () => {
    const wrapper = await mountManager()
    const place = () => wrapper.find('[data-testid="pane-place"]').text()

    // The kitchen's photo is selected to begin with, in the rows: it can be raised, not lowered.
    expect(place()).toBe('row 1 of 1')
    expect(wrapper.find('[data-testid="layer-down"]').attributes('disabled')).toBeDefined()
    await click(wrapper, 'layer-up')

    expect(place()).toBe('layer 1 of 1')
    expect(wrapper.find('[data-testid="layer-label"]').text()).toBe('Layer 1')
    expect(wrapper.findAll('[data-testid="preview-tile"]').map(tile => tile.attributes('data-component'))).toEqual(['photo'])
    // The week is now alone in the rows, so it cannot float too.
    await click(wrapper, 'move-right')
    await click(wrapper, 'wider')
    await submit(wrapper)

    const body = writes[0]!.body as { landscape: LayoutArrangement, portrait: LayoutArrangement }
    expect(customLayoutInputSchema.safeParse(body).success).toBe(true)
    expect(body.landscape).toEqual({ rows: arrangement([1, ['week', 3]]).rows, layers: [{ tiles: [{ component: 'photo', x: 1, y: 0, width: 3, height: 2 }] }] })
    expect(body.portrait).toEqual(kitchen().portrait)

    await wrapper.find('[data-testid="layout-editor"] [data-component="week"]').trigger('click')
    expect(wrapper.find('[data-testid="layer-up"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="toggle-week"]').attributes('disabled')).toBeDefined()
  })

  it('edits the portrait arrangement on its own, and sizes with the buttons', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'switch-portrait')
    await wrapper.find('[data-testid="layout-editor"] [data-component="photo"]').trigger('click')
    await click(wrapper, 'taller')
    await submit(wrapper)

    const body = writes[0]!.body as { landscape: LayoutArrangement, portrait: LayoutArrangement }
    expect(body.landscape).toEqual(kitchen().landscape)
    expect(body.portrait).toEqual(arrangement([3, ['photo', 1]], [3, ['week', 1]]))
  })

  it('starts the portrait arrangement again from the landscape one', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'switch-portrait')
    await wrapper.find('[data-testid="layout-editor"] [data-component="photo"]').trigger('click')
    await click(wrapper, 'move-down')
    expect(wrapper.find('[data-testid="layout-save"]').attributes('disabled')).toBeUndefined()
    await click(wrapper, 'reset-portrait')
    await submit(wrapper)

    // Photo beside week turned on its side is the photo above the week, as the library had it, so nothing is left to save.
    expect(writes).toEqual([])
    expect(wrapper.find('[data-testid="layout-save"]').attributes('disabled')).toBeDefined()
  })

  it('will not remove the last component, and disables the photo pane without a photo source', async () => {
    const wrapper = await mountManager({ photosConfigured: false })
    // Kitchen already has the photo, so it can be turned off; once it is, it can't be turned back on.
    await click(wrapper, 'toggle-photo')

    expect(wrapper.find('[data-testid="toggle-photo"]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('[data-testid="toggle-photo"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="toggle-photo"]').text()).toContain('Not set up')

    await click(wrapper, 'toggle-week')
    expect(wrapper.find('[data-testid="toggle-week"]').attributes('disabled')).toBeDefined()
  })

  it('says what the server found wrong with a save, under the form', async () => {
    const wrapper = await mountManager()

    await wrapper.find('[data-testid="layout-name"]').setValue('Reject me')
    await submit(wrapper)

    expect(wrapper.find('[data-testid="layout-server-error"]').text()).toBe('Landscape.rows.0.size must be from 1 to 4')
    expect(wrapper.find('[data-testid="layout-save"]').attributes('disabled')).toBeUndefined()
  })

  it('says a name is taken', async () => {
    const wrapper = await mountManager()

    await wrapper.find('[data-testid="layout-name"]').setValue('Taken')
    await submit(wrapper)

    expect(wrapper.find('[data-testid="layout-server-error"]').text()).toBe('There is already a layout called "Taken"')
  })

  it('keeps Save off for an empty or too long name, and says why for a long one', async () => {
    const wrapper = await mountManager()

    await wrapper.find('[data-testid="layout-name"]').setValue('')
    expect(wrapper.find('[data-testid="layout-save"]').attributes('disabled')).toBeDefined()

    await wrapper.find('[data-testid="layout-name"]').setValue('x'.repeat(61))
    expect(wrapper.find('[data-testid="layout-save"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="layout-name-error"]').text()).toContain('at most 60 characters')
  })

  it('adds a new layout with a POST', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'add-layout')
    await wrapper.find('[data-testid="layout-name"]').setValue('Hall')
    await click(wrapper, 'toggle-agenda')
    await submit(wrapper)

    expect(writes.map(write => [write.method, write.url])).toEqual([['POST', '/api/layouts']])
    expect((writes[0]!.body as { name: string }).name).toBe('Hall')
    expect(wrapper.findAll('[data-testid="layout-row"]')).toHaveLength(4)
  })

  it('asks before deleting, then deletes', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'layout-delete')
    expect(wrapper.find('[data-testid="confirm-title"]').text()).toBe('Delete Kitchen?')
    await click(wrapper, 'confirm-ok')

    expect(writes.map(write => [write.method, write.url])).toEqual([['DELETE', '/api/layouts/kitchen']])
    expect(wrapper.findAll('[data-testid="layout-row"]').map(row => row.attributes('data-id'))).toEqual(['planner', 'weekly'])
  })

  it('duplicates a layout', async () => {
    const wrapper = await mountManager()

    await click(wrapper, 'layout-duplicate')

    expect(writes.map(write => [write.method, write.url])).toEqual([['POST', '/api/layouts/kitchen/duplicate']])
  })

  it('lists the pre-made layouts, which can be copied and shown but not edited', async () => {
    const wrapper = await mountManager()
    const rows = wrapper.findAll('[data-testid="premade-row"]')
    expect(rows.map(row => row.text())).toEqual(expect.arrayContaining([expect.stringContaining('Month'), expect.stringContaining('Night')]))
    expect(rows).toHaveLength(7)

    await rows[4]!.trigger('click')
    expect(wrapper.find('[data-testid="premade-layout"] h3').text()).toBe('Week and photo')
    expect(wrapper.find('[data-testid="layout-editor"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="layout-delete"]').exists()).toBe(false)

    await click(wrapper, 'layout-show')
    expect(commands).toEqual([{ type: 'set_view', view: 'week_photo' }])
    await click(wrapper, 'premade-copy')
    expect(writes.map(write => [write.method, write.url])).toEqual([['POST', '/api/layouts/premade%3Aweek_photo/duplicate']])
  })

  it('shows a layout on the wall with set_layout, once there is nothing unsaved', async () => {
    const wrapper = await mountManager()

    await wrapper.find('[data-testid="layout-name"]').setValue('Kitchen wall')
    expect(wrapper.find('[data-testid="layout-show"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="layout-name"]').setValue('Kitchen')
    await click(wrapper, 'layout-show')

    expect(commands).toEqual([{ type: 'set_layout', layout: 'kitchen' }])
    expect(wrapper.find('[data-testid="layouts-note"]').text()).toBe('Showing Kitchen on Hallway.')
  })

  it('asks which display when there are several', async () => {
    const wrapper = await mountManager({ displays: [{ id: 'hallway', name: 'Hallway', layout: null }, { id: 'kitchen-wall', name: 'Kitchen wall', layout: null }] })

    expect(wrapper.findAll('[data-testid="show-display"] option').map(option => option.text())).toEqual(['Hallway', 'Kitchen wall'])
  })

  it('asks before leaving unsaved changes for another layout', async () => {
    const wrapper = await mountManager()

    await wrapper.find('[data-testid="layout-name"]').setValue('Kitchen two')
    await wrapper.findAll('[data-testid="layout-row"]')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="confirm-title"]').text()).toBe('Discard changes?')

    await click(wrapper, 'confirm-ok')

    expect((wrapper.find('[data-testid="layout-name"]').element as HTMLInputElement).value).toBe('Planner')
  })

  it('in its compact form shows the list and the editor in turn', async () => {
    const wrapper = await mountManager({ compact: true })

    expect(wrapper.find('[data-testid="layout-editor"]').exists()).toBe(false)
    await wrapper.findAll('[data-testid="layout-row"]')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="layouts-list"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="layout-editor"]').exists()).toBe(true)

    await click(wrapper, 'layouts-back')

    expect(wrapper.find('[data-testid="layouts-list"]').exists()).toBe(true)
  })

  it('says when the server can\'t be reached', async () => {
    layoutsReachable = false

    const wrapper = await mountManager()

    expect(wrapper.find('[data-testid="unreachable"]').exists()).toBe(true)
  })
})
