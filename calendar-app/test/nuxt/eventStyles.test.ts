import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import EventStylesForm from '~/components/settings/EventStylesForm.vue'
import type { EventStyleSettings } from '../../shared/settings'
import { SERVER_UNREACHABLE } from '~/utils/settings'

// The event styles form on the Calendars tab: a style is added, checked, sent
// as part of the whole list, moved and removed.

const sent: EventStyleSettings[] = []
const food = { match: 'food', match_in: ['title' as const], colour: '#6BA368', icon: '🍔' }
const work = { match: 'work', match_in: ['title' as const], colour: '#5F94C4' }

async function fetchMock(_url: string, options: { body: EventStyleSettings }) {
  sent.push(JSON.parse(JSON.stringify(options.body)))
  return JSON.parse(JSON.stringify(options.body))
}
mockNuxtImport('$fetch', () => fetchMock as unknown as typeof $fetch)

beforeEach(() => {
  sent.length = 0
})

async function mount(styles: EventStyleSettings['styles'] = []) {
  const Host = defineComponent({
    setup() {
      const settings = ref<EventStyleSettings>({ styles })
      const pin = usePinRequest(SERVER_UNREACHABLE)
      return () => h(EventStylesForm, { settings: settings.value, pin, onSaved: (next: EventStyleSettings) => { settings.value = next } })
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

describe('the event styles form', () => {
  it('adds a style with a colour and an emoji, previews it and saves it', async () => {
    const { wrapper, get, save } = await mount()
    expect(get('no-event-styles').exists()).toBe(true)

    await get('add-event-style').trigger('click')
    await get('style-match').setValue('food')
    await get('style-icon').setValue('🍔')
    await wrapper.find('[data-colour="#6BA368"]').trigger('click')
    expect(get('style-preview').text()).toBe('🍔 Food')
    await save()

    expect(sent).toEqual([{ styles: [food] }])
    expect(get('event-styles-outcome').text()).toContain('Saved')
    expect(wrapper.find('[data-testid="unsaved"]').exists()).toBe(false)
  })

  it('makes events transparent', async () => {
    const { get, save } = await mount([food])
    await get('colour-transparent').trigger('click')
    expect(get('colour-transparent').attributes('aria-checked')).toBe('true')
    expect(get('style-preview').attributes('style')).toContain('transparent')
    await save()
    expect(sent.at(-1)).toEqual({ styles: [{ ...food, colour: 'transparent' }] })
  })

  it('changes only the casing of titles', async () => {
    const { get, save } = await mount()
    await get('add-event-style').trigger('click')
    await get('style-match').setValue('food')
    await get('casing-uppercase').setValue()
    expect(get('style-preview').text()).toBe('FOOD')
    await save()
    expect(sent.at(-1)).toEqual({ styles: [{ match: 'food', match_in: ['title'], casing: 'uppercase' }] })
  })

  it('says what is wrong before asking the server', async () => {
    const { wrapper, get, save } = await mount()
    await get('add-event-style').trigger('click')
    await get('style-match').setValue('(')
    await save()

    const errors = wrapper.findAll('[data-testid="style-error"]').map(error => error.text())
    expect(errors[0]).toContain('isn\'t a valid regular expression')
    expect(errors[1]).toBe('Style 1 needs a colour, an emoji or a casing')
    expect(sent).toEqual([])
  })

  it('moves and removes styles, and takes a colour away', async () => {
    const { get, save } = await mount([food, work])
    await get('style-down').trigger('click')
    await save()
    expect(sent.at(-1)).toEqual({ styles: [work, food] })

    await get('style-remove').trigger('click')
    await get('colour-none').trigger('click')
    await save()
    expect(sent.at(-1)).toEqual({ styles: [{ match: 'food', match_in: ['title'], icon: '🍔' }] })
  })
})
