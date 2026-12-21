import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PeopleEditor from '~/components/settings/PeopleEditor.vue'
import AliasInput from '~/components/settings/AliasInput.vue'
import { PIN_ERRORS, PIN_HEADER } from '../../shared/remote'
import type { GroupBody, GroupCreate, PeopleStatus, PersonCreate, PersonPreferences, PreferencesUpdate } from '../../shared/settings'

// The People tab's People and groups card (issue 207) against a pretend server
// that answers GET /api/settings/people and the writes as the real routes do
// (shared/settings.ts): a 400 carries `{ fields, problems }` in `data.data`.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

let status: PeopleStatus
let requests: { method: string, url: string, body: unknown, pin: string | null }[]
let serverPin: string | null
/** What the next write of this URL answers with instead of applying it. */
let refuse: ((method: string, url: string) => unknown) | null

function failure(code: number, message: string, data?: unknown) {
  return Object.assign(new Error(`${code}`), { statusCode: code, data: { statusCode: code, message, data } })
}

const refused = (fields: Record<string, string>, problems: string[] = []) => failure(400, 'Not saved', { fields, problems })

const person = (id: string, name: string, colour: string, initial = name[0]!, aliases: string[] = []) => ({ id, name, values: { name, aliases, colour, initial } })

function server(url: string, options: { method?: string, body?: unknown, headers?: Record<string, string> } = {}) {
  const method = options.method ?? 'GET'
  const sentPin = options.headers?.[PIN_HEADER] ?? null
  requests.push({ method, url, body: options.body, pin: sentPin })
  if (method === 'GET') {
    if (url === '/api/settings/people') return structuredClone(status)
    if (url === '/api/remote') return { pin_required: serverPin !== null }
    throw failure(404, `Not found: ${url}`)
  }
  if (url === '/api/remote/pin') {
    if (sentPin !== serverPin) throw failure(401, PIN_ERRORS.wrong)
    return undefined
  }
  if (serverPin !== null && sentPin === null) throw failure(401, PIN_ERRORS.missing)
  if (serverPin !== null && sentPin !== serverPin) throw failure(401, PIN_ERRORS.wrong)
  const stop = refuse?.(method, url)
  if (stop) throw stop
  const personMatch = /^\/api\/settings\/people\/(.+)$/.exec(url)
  const groupMatch = /^\/api\/settings\/groups\/(.+)$/.exec(url)
  if (url === '/api/settings/people' && method === 'POST') {
    const body = options.body as PersonCreate
    status.people.push(person(body.id, body.name, body.colour, body.initial ?? body.name[0]!.toUpperCase(), body.aliases ?? []))
  } else if (personMatch && method === 'PUT') {
    const entry = status.people.find(candidate => candidate.id === personMatch[1])
    if (!entry) throw failure(404, 'Unknown person')
    const { set } = options.body as PreferencesUpdate<PersonPreferences>
    entry.values = { ...entry.values, ...set }
    entry.name = entry.values.name
  } else if (personMatch && method === 'DELETE') {
    status.people = status.people.filter(candidate => candidate.id !== personMatch[1])
  } else if (url === '/api/settings/groups' && method === 'POST') {
    const body = options.body as GroupCreate
    status.groups.push({ id: body.id, name: body.name, aliases: body.aliases ?? [], people: body.people })
  } else if (groupMatch && method === 'PUT') {
    const entry = status.groups.find(candidate => candidate.id === groupMatch[1])
    if (!entry) throw failure(404, 'Unknown group')
    const body = options.body as GroupBody
    Object.assign(entry, { name: body.name, aliases: body.aliases ?? [], people: body.people })
  } else if (groupMatch && method === 'DELETE') {
    status.groups = status.groups.filter(candidate => candidate.id !== groupMatch[1])
  } else {
    throw failure(404, `Not found: ${url}`)
  }
  return structuredClone(status)
}

const mounted: { unmount: () => void }[] = []

async function mountEditor() {
  const wrapper = await mountSuspended(PeopleEditor)
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

const writes = () => requests.filter(request => request.method !== 'GET' && request.url !== '/api/remote/pin')
const lastWrite = () => writes().at(-1)
const find = (wrapper: VueWrapper, testid: string) => wrapper.find(`[data-testid="${testid}"]`)
const row = (wrapper: VueWrapper, id: string) => wrapper.find(`[data-person="${id}"]`)

async function type(wrapper: ReturnType<VueWrapper['find']>, text: string) {
  await wrapper.setValue(text)
}

async function addAlias(box: ReturnType<VueWrapper['find']>, text: string) {
  await box.setValue(text)
  await box.trigger('keydown', { key: 'Enter' })
}

beforeEach(() => {
  fetchMock.mockImplementation(async (url: string, options?: object) => server(url, options))
  status = {
    people: [person('mum', 'Mum', '#C67139', 'M', ['Mummy']), person('theo', 'Theo', '#5F94C4'), person('isla', 'Isla', '#7A8A5E')],
    groups: [{ id: 'kids', name: 'Kids', aliases: ['Children'], people: ['theo', 'isla'] }],
  }
  requests = []
  serverPin = null
  refuse = null
  localStorage.clear()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.restoreAllMocks()
})

describe('the people list', () => {
  it('shows each person with their badge, name, id and aliases, and an Edit button', async () => {
    const wrapper = await mountEditor()

    const mum = row(wrapper, 'mum')
    expect(mum.text()).toContain('Mum')
    expect(mum.text()).toContain('mum')
    expect(mum.text()).toContain('Also Mummy')
    expect(mum.find('.badge').text()).toBe('M')
    expect(mum.find('[data-testid="person-edit"]').text()).toBe('Edit')
    expect(row(wrapper, 'theo').text()).not.toContain('Also')
  })

  it('says so when the server can not be reached', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const wrapper = await mountEditor()
    expect(find(wrapper, 'people-failed').exists()).toBe(true)
  })
})

describe('editing a person', () => {
  it('saves a new name and aliases, sending only the keys that changed', async () => {
    const wrapper = await mountEditor()
    await row(wrapper, 'mum').find('[data-testid="person-edit"]').trigger('click')
    const editor = () => row(wrapper, 'mum')

    expect(find(editor() as unknown as VueWrapper, 'save').attributes('disabled')).toBeDefined()
    await type(editor().find('[data-testid="name-input"]'), 'Mother')
    await addAlias(editor().find('[data-testid="alias-input"]'), 'Mama')
    // The list follows the draft before anything is saved.
    expect(editor().find('.item-title').text()).toContain('Mother')
    await editor().find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'PUT', url: '/api/settings/people/mum', body: { set: { name: 'Mother', aliases: ['Mummy', 'Mama'] } } })
    expect(status.people[0]!.values).toMatchObject({ name: 'Mother', aliases: ['Mummy', 'Mama'], colour: '#C67139' })
    expect(editor().find('[data-testid="person-outcome"]').text()).toBe('Saved. The wall picks it up straight away.')
    expect(editor().find('.sub').text()).toBe('Also Mummy, Mama')
  })

  it('takes an alias off with its ×', async () => {
    const wrapper = await mountEditor()
    await row(wrapper, 'mum').find('[data-testid="person-edit"]').trigger('click')
    await row(wrapper, 'mum').find('[data-testid="alias-remove"]').trigger('click')
    await row(wrapper, 'mum').find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(lastWrite()?.body).toEqual({ set: { aliases: [] } })
  })

  it('will not save a blank name', async () => {
    const wrapper = await mountEditor()
    await row(wrapper, 'mum').find('[data-testid="person-edit"]').trigger('click')
    await type(row(wrapper, 'mum').find('[data-testid="name-input"]'), '  ')
    await row(wrapper, 'mum').find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(writes()).toEqual([])
    expect(row(wrapper, 'mum').find('[data-testid="field-error"]').text()).toBe('Name is needed')
  })

  it('shows the server\'s problem with the name, and with one alias beside it', async () => {
    refuse = () => refused({ 'name': 'is already used by Theo', 'aliases[1]': 'is already used by Isla' })
    const wrapper = await mountEditor()
    await row(wrapper, 'mum').find('[data-testid="person-edit"]').trigger('click')
    await type(row(wrapper, 'mum').find('[data-testid="name-input"]'), 'Theo')
    await addAlias(row(wrapper, 'mum').find('[data-testid="alias-input"]'), 'Isla')
    await row(wrapper, 'mum').find('[data-testid="save"]').trigger('click')
    await flushPromises()

    const errors = row(wrapper, 'mum').findAll('[data-testid="field-error"]').map(error => error.text())
    expect(errors).toContain('Name is already used by Theo')
    expect(errors).toContain('"Isla" is already used by Isla')
    expect(status.people[0]!.values.name).toBe('Mum')
    expect(row(wrapper, 'mum').find('[data-testid="person-outcome"]').attributes('role')).toBe('alert')
  })

  it('asks for the PIN, then saves', async () => {
    serverPin = '4821'
    const wrapper = await mountEditor()
    await row(wrapper, 'theo').find('[data-testid="person-edit"]').trigger('click')
    await type(row(wrapper, 'theo').find('[data-testid="name-input"]'), 'Theodore')
    await row(wrapper, 'theo').find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(find(wrapper, 'pin-dialog').exists()).toBe(true)
    await find(wrapper, 'pin-input').setValue('4821')
    await find(wrapper, 'pin-dialog').find('form').trigger('submit')
    await flushPromises()

    expect(writes().map(request => request.pin)).toEqual([null, '4821'])
    expect(status.people[1]!.values.name).toBe('Theodore')
  })
})

describe('adding a person', () => {
  async function openForm() {
    const wrapper = await mountEditor()
    await find(wrapper, 'person-add-open').trigger('click')
    return wrapper
  }

  it('suggests the id from the name, and the first colour nobody has', async () => {
    const wrapper = await openForm()
    const form = find(wrapper, 'person-add-form')

    // Mum, Theo and Isla have the first, fourth and second palette colours.
    expect(form.find('[data-colour="#D27FA0"]').attributes('aria-checked')).toBe('true')
    await type(form.find('[data-testid="add-name"]'), 'Grandma Jo')
    expect((form.find('[data-testid="add-id"]').element as HTMLInputElement).value).toBe('grandma-jo')
  })

  it('stops following the name once the id has been typed', async () => {
    const wrapper = await openForm()
    const form = find(wrapper, 'person-add-form')
    await type(form.find('[data-testid="add-name"]'), 'Jo')
    await type(form.find('[data-testid="add-id"]'), 'gran')
    await type(form.find('[data-testid="add-name"]'), 'Josephine')
    expect((form.find('[data-testid="add-id"]').element as HTMLInputElement).value).toBe('gran')
  })

  it('posts the new person with their aliases and colour, and the letter only if typed', async () => {
    const wrapper = await openForm()
    const form = () => find(wrapper, 'person-add-form')
    await type(form().find('[data-testid="add-name"]'), 'Grandma Jo')
    await addAlias(form().find('[data-testid="add-alias-input"]'), 'Gran')
    await form().find('[data-colour="#4F9D96"]').trigger('click')
    await form().trigger('submit')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'POST', url: '/api/settings/people', body: { id: 'grandma-jo', name: 'Grandma Jo', aliases: ['Gran'], colour: '#4F9D96' } })
    expect(lastWrite()!.body).not.toHaveProperty('initial')
    expect(status.people.at(-1)!.id).toBe('grandma-jo')
    // The form closes, the new person is in the list and the note says so.
    expect(find(wrapper, 'person-add-form').exists()).toBe(false)
    expect(row(wrapper, 'grandma-jo').exists()).toBe(true)
    expect(find(wrapper, 'person-add-outcome').text()).toContain('Added Grandma Jo')
  })

  it('names what is missing before sending anything', async () => {
    const wrapper = await openForm()
    await find(wrapper, 'person-add-form').trigger('submit')
    await flushPromises()

    expect(writes()).toEqual([])
    const errors = find(wrapper, 'person-add-form').findAll('[data-testid="field-error"]').map(error => error.text())
    expect(errors).toEqual(['Name is needed', 'Id is needed'])
  })

  it('shows the server\'s problem with the id by the id', async () => {
    refuse = () => refused({ id: 'is already used by a group' })
    const wrapper = await openForm()
    const form = () => find(wrapper, 'person-add-form')
    await type(form().find('[data-testid="add-name"]'), 'Kids')
    await form().trigger('submit')
    await flushPromises()

    expect(form().find('[data-testid="field-error"]').text()).toBe('Id is already used by a group')
    expect(status.people).toHaveLength(3)
  })

  it('cancels without saving', async () => {
    const wrapper = await openForm()
    await find(wrapper, 'add-cancel').trigger('click')
    expect(find(wrapper, 'person-add-form').exists()).toBe(false)
    expect(writes()).toEqual([])
  })
})

describe('removing a person', () => {
  async function askToRemove(id: string) {
    const wrapper = await mountEditor()
    await row(wrapper, id).find('[data-testid="person-edit"]').trigger('click')
    await row(wrapper, id).find('[data-testid="person-remove"]').trigger('click')
    return wrapper
  }

  it('asks first, and does nothing on Cancel', async () => {
    const wrapper = await askToRemove('theo')
    expect(find(wrapper, 'confirm-title').text()).toBe('Remove Theo?')
    await find(wrapper, 'confirm-dialog').find('button').trigger('click')
    expect(find(wrapper, 'confirm-dialog').exists()).toBe(false)
    expect(writes()).toEqual([])
  })

  it('removes them once confirmed', async () => {
    const wrapper = await askToRemove('theo')
    await find(wrapper, 'confirm-dialog').findAll('button')[1]!.trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'DELETE', url: '/api/settings/people/theo' })
    expect(row(wrapper, 'theo').exists()).toBe(false)
    expect(find(wrapper, 'people-note').text()).toContain('Removed Theo')
  })

  it('shows what still uses them when the server refuses', async () => {
    refuse = method => method === 'DELETE' ? refused({}, ['Theo is the Family calendar\'s default person', 'Theo is in the Kids group']) : null
    const wrapper = await askToRemove('theo')
    await find(wrapper, 'confirm-dialog').findAll('button')[1]!.trigger('click')
    await flushPromises()

    const problems = wrapper.findAll('[data-testid="removal-problem"]').map(problem => problem.text())
    expect(problems).toEqual(['Theo is the Family calendar\'s default person', 'Theo is in the Kids group'])
    expect(row(wrapper, 'theo').exists()).toBe(true)
    expect(find(wrapper, 'people-note').exists()).toBe(false)
  })
})

describe('groups', () => {
  it('lists each group with its members\' names and aliases', async () => {
    const wrapper = await mountEditor()
    const kids = wrapper.find('[data-group="kids"]')
    expect(kids.text()).toContain('Kids')
    expect(kids.text()).toContain('Group of Theo, Isla')
    expect(kids.text()).toContain('also Children')
  })

  it('adds a group with an id from its name, aliases and ticked members', async () => {
    const wrapper = await mountEditor()
    await find(wrapper, 'group-add-open').trigger('click')
    const form = () => find(wrapper, 'group-add-form')
    await type(form().find('[data-testid="group-name"]'), 'Grown ups')
    expect((form().find('[data-testid="group-id"]').element as HTMLInputElement).value).toBe('grown-ups')
    await addAlias(form().find('[data-testid="group-alias-input"]'), 'Adults')
    // Ticked out of order, saved in the people's order.
    await form().find('[data-testid="member-theo"]').setValue(true)
    await form().find('[data-testid="member-mum"]').setValue(true)
    await form().trigger('submit')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'POST', url: '/api/settings/groups', body: { id: 'grown-ups', name: 'Grown ups', aliases: ['Adults'], people: ['mum', 'theo'] } })
    expect(wrapper.find('[data-group="grown-ups"]').exists()).toBe(true)
    expect(find(wrapper, 'groups-note').text()).toContain('Added the Grown ups group')
  })

  it('needs a member, and says so before sending', async () => {
    const wrapper = await mountEditor()
    await find(wrapper, 'group-add-open').trigger('click')
    await type(find(wrapper, 'group-name'), 'Nobody')
    await find(wrapper, 'group-add-form').trigger('submit')
    await flushPromises()

    expect(writes()).toEqual([])
    expect(find(wrapper, 'group-add-form').text()).toContain('Members needs at least one person')
  })

  it('edits the name, aliases and members, and sends the whole group without an id', async () => {
    const wrapper = await mountEditor()
    const group = () => wrapper.find('[data-group="kids"]')
    await group().find('[data-testid="group-edit"]').trigger('click')

    await type(group().find('[data-testid="group-name"]'), 'Children')
    await group().find('[data-testid="member-mum"]').setValue(true)
    await group().find('[data-testid="member-isla"]').setValue(false)
    await group().find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'PUT', url: '/api/settings/groups/kids', body: { name: 'Children', aliases: ['Children'], people: ['mum', 'theo'] } })
    expect(lastWrite()!.body).not.toHaveProperty('id')
    expect(group().find('[data-testid="group-outcome"]').text()).toBe('Saved. The wall picks it up straight away.')
    expect(group().text()).toContain('Group of Mum, Theo')
  })

  it('shows a refused member by name, under the members', async () => {
    refuse = () => refused({ 'people[1]': 'is not a person' })
    const wrapper = await mountEditor()
    const group = () => wrapper.find('[data-group="kids"]')
    await group().find('[data-testid="group-edit"]').trigger('click')
    await group().find('[data-testid="member-mum"]').setValue(true)
    await group().find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(group().find('[data-testid="group-members"]').text()).toContain('Theo is not a person')
  })

  it('removes a group after a confirm', async () => {
    const wrapper = await mountEditor()
    await wrapper.find('[data-group="kids"] [data-testid="group-edit"]').trigger('click')
    await wrapper.find('[data-group="kids"] [data-testid="group-remove"]').trigger('click')
    expect(find(wrapper, 'confirm-title').text()).toBe('Remove the Kids group?')
    await find(wrapper, 'confirm-dialog').findAll('button')[1]!.trigger('click')
    await flushPromises()

    expect(lastWrite()).toMatchObject({ method: 'DELETE', url: '/api/settings/groups/kids' })
    expect(wrapper.find('[data-group="kids"]').exists()).toBe(false)
    expect(find(wrapper, 'groups-note').text()).toBe('Removed the Kids group.')
  })

  it('shows what still uses a group when it can not be removed', async () => {
    refuse = method => method === 'DELETE' ? refused({}, ['Kids is in rule 2 of the Family calendar']) : null
    const wrapper = await mountEditor()
    await wrapper.find('[data-group="kids"] [data-testid="group-edit"]').trigger('click')
    await wrapper.find('[data-group="kids"] [data-testid="group-remove"]').trigger('click')
    await find(wrapper, 'confirm-dialog').findAll('button')[1]!.trigger('click')
    await flushPromises()

    expect(find(wrapper, 'group-problem').text()).toBe('Kids is in rule 2 of the Family calendar')
    expect(wrapper.find('[data-group="kids"]').exists()).toBe(true)
  })

  it('asks for the PIN before a group write', async () => {
    serverPin = '4821'
    const wrapper = await mountEditor()
    await wrapper.find('[data-group="kids"] [data-testid="group-edit"]').trigger('click')
    await type(wrapper.find('[data-group="kids"] [data-testid="group-name"]'), 'Little ones')
    await wrapper.find('[data-group="kids"] [data-testid="save"]').trigger('click')
    await flushPromises()
    expect(find(wrapper, 'pin-dialog').exists()).toBe(true)
    await find(wrapper, 'pin-input').setValue('4821')
    await find(wrapper, 'pin-dialog').find('form').trigger('submit')
    await flushPromises()

    expect(writes().map(request => request.pin)).toEqual([null, '4821'])
    expect(status.groups[0]!.name).toBe('Little ones')
  })
})

describe('the aliases input', () => {
  async function mountInput(initial: string[] = []) {
    const wrapper = await mountSuspended(AliasInput, {
      props: { 'modelValue': initial, 'label': 'Aliases', 'name': 'a', 'onUpdate:modelValue': (value: string[]) => wrapper.setProps({ modelValue: value }) },
    })
    mounted.push(wrapper)
    return wrapper
  }
  const chips = (wrapper: VueWrapper) => wrapper.findAll('[data-testid="a-chip"]').map(chip => chip.text())

  it('adds on Enter and on a comma, trimmed', async () => {
    const wrapper = await mountInput()
    await addAlias(wrapper.find('input'), '  Mummy ')
    await wrapper.find('input').setValue('Mama,')
    expect(chips(wrapper)).toEqual(['Mummy', 'Mama'])
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('')
  })

  it('ignores a duplicate, whatever its case, and a blank', async () => {
    const wrapper = await mountInput(['Mummy'])
    await addAlias(wrapper.find('input'), 'MUMMY')
    await addAlias(wrapper.find('input'), '   ')
    expect(chips(wrapper)).toEqual(['Mummy'])
  })

  it('removes with × and with Backspace on an empty field', async () => {
    const wrapper = await mountInput(['A', 'B', 'C'])
    await wrapper.findAll('[data-testid="a-remove"]')[0]!.trigger('click')
    expect(chips(wrapper)).toEqual(['B', 'C'])
    await wrapper.find('input').setValue('x')
    await wrapper.find('input').trigger('keydown', { key: 'Backspace' })
    expect(chips(wrapper)).toEqual(['B', 'C'])
    await wrapper.find('input').setValue('')
    await wrapper.find('input').trigger('keydown', { key: 'Backspace' })
    expect(chips(wrapper)).toEqual(['B'])
  })

  it('keeps what was typed when the field loses focus', async () => {
    const wrapper = await mountInput()
    await wrapper.find('input').setValue('Mama')
    await wrapper.find('input').trigger('blur')
    expect(chips(wrapper)).toEqual(['Mama'])
  })
})
