import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import BinsForm from '~/components/settings/BinsForm.vue'
import type { BinSettings } from '../../shared/settings'
import { SERVER_UNREACHABLE } from '~/utils/settings'

// The bin days form on the Calendars tab.

const sent: BinSettings[] = []
const recycling = { name: 'Recycling', match: 'recycling', match_in: ['title' as const], colour: '#2F6FBF' }

async function fetchMock(_url: string, options: { body: BinSettings }) {
  sent.push(JSON.parse(JSON.stringify(options.body)))
  return JSON.parse(JSON.stringify(options.body))
}
mockNuxtImport('$fetch', () => fetchMock as unknown as typeof $fetch)

beforeEach(() => {
  sent.length = 0
})

async function mount(types: BinSettings['types'] = []) {
  const Host = defineComponent({
    setup() {
      const settings = ref<BinSettings>({ remind_from: '18:00', types })
      const pin = usePinRequest(SERVER_UNREACHABLE)
      return () => h(BinsForm, { settings: settings.value, pin, onSaved: (next: BinSettings) => { settings.value = next } })
    },
  })
  const wrapper = await mountSuspended(Host)
  const get = (id: string, index = 0) => wrapper.findAll(`[data-testid="${id}"]`)[index]!
  const save = async () => {
    await wrapper.find('form').trigger('submit')
    await flushPromises()
  }
  return { wrapper, get, save }
}

describe('the bin days form', () => {
  it('adds a bin with a colour and saves it', async () => {
    const { wrapper, get, save } = await mount()
    expect(get('no-bins').exists()).toBe(true)

    await get('add-bin').trigger('click')
    await get('bin-name').setValue('Recycling')
    await get('bin-match').setValue('recycling')
    // A bin always has a colour, so there is nothing to clear it with.
    expect(wrapper.find('[data-testid="colour-none"], [data-testid="colour-transparent"]').exists()).toBe(false)
    await wrapper.find('[data-colour="#2F6FBF"]').trigger('click')
    expect(get('bin-preview').attributes('fill')).toBe('#2F6FBF')
    await save()

    expect(sent).toEqual([{ remind_from: '18:00', types: [recycling] }])
    expect(get('bins-outcome').text()).toContain('Saved')
  })

  it('gives each new bin a colour of its own', async () => {
    const { get } = await mount()
    await get('add-bin').trigger('click')
    await get('add-bin').trigger('click')
    expect(get('bin-preview', 0).attributes('fill')).not.toBe(get('bin-preview', 1).attributes('fill'))
  })

  it('changes the reminder\'s time and turns it off', async () => {
    const { wrapper, get, save } = await mount([recycling])
    await get('bin-remind-from').setValue('19:30')
    await save()
    expect(sent.at(-1)!.remind_from).toBe('19:30')

    await get('bin-remind').trigger('click')
    expect(wrapper.find('[data-testid="bin-remind-from"]').exists()).toBe(false)
    await save()
    expect(sent.at(-1)!.remind_from).toBeNull()
  })

  it('says what is wrong before asking the server', async () => {
    const { wrapper, get, save } = await mount()
    await get('add-bin').trigger('click')
    await get('bin-match').setValue('(')
    await get('bin-in-title').trigger('change')
    await save()

    const errors = wrapper.findAll('[data-testid="bin-error"]').map(error => error.text())
    expect(errors[0]).toBe('Name must not be empty')
    expect(errors[1]).toContain('isn\'t a valid regular expression')
    expect(errors[2]).toContain('must include the title')
    expect(sent).toEqual([])
  })
})
