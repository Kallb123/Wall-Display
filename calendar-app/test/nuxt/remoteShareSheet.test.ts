import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import RemoteShareSheet from '~/components/remote/RemoteShareSheet.vue'
import { SHARE_PROBLEMS, holdChoices } from '~/utils/shareUpload'
import { SHARE_LIMITS } from '../../shared/sharing'
import { FakeXhr } from '../helpers/fakeXhr'

// The share sheet (PR W.2) on its own: what it refuses, the hold choices, what the
// upload sends and how it reads the answers. The PIN path and the page's wiring are
// in remote.test.ts. `XMLHttpRequest` is the fake in test/helpers/fakeXhr.ts, and the
// PIN guard is a stub that runs the request with no PIN.

const MB = 1024 * 1024
const picture = (name = 'a.jpg', type = 'image/jpeg', size = 1000) => {
  const file = new File(['x'], name, { type })
  // A real 25 MB file would only slow the test down: the sheet reads the size.
  Object.defineProperty(file, 'size', { value: size })
  return file
}

type Guard = InstanceType<typeof RemoteShareSheet>['$props']['guard']
const guard = vi.fn(async (request: (headers: Record<string, string>) => Promise<unknown>) => ({ value: await request({}) })) as unknown as Guard

async function mountSheet(files: File[] = [picture()], holdMinutes = 5) {
  const wrapper = await mountSuspended(RemoteShareSheet, {
    props: { files, displayId: 'hallway', displayName: 'Hallway', holdMinutes, guard },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof mountSheet>>
const find = (wrapper: Wrapper, id: string) => wrapper.find<HTMLElement>(`[data-testid="${id}"]`)
const send = (wrapper: Wrapper) => find(wrapper, 'share-send')

let mounted: Wrapper[] = []
const open = async (...args: Parameters<typeof mountSheet>) => {
  const wrapper = await mountSheet(...args)
  mounted.push(wrapper)
  return wrapper
}

beforeEach(() => {
  FakeXhr.all = []
  FakeXhr.onSend = null
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:thumb')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.mocked(guard).mockClear()
})

afterEach(() => {
  for (const wrapper of mounted) wrapper.unmount()
  mounted = []
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the share sheet', () => {
  it('names the display, counts and shows the photos, and takes the focus on the send button', async () => {
    const wrapper = await open([picture('a.jpg'), picture('b.png', 'image/png'), picture('c.webp', 'image/webp')])

    expect(find(wrapper, 'share-sheet').find('h2').text()).toBe('Show on Hallway')
    expect(find(wrapper, 'share-count').text()).toBe('3 photos')
    expect(wrapper.findAll('[data-testid="share-thumb"]')).toHaveLength(3)
    expect(document.activeElement).toBe(send(wrapper).element)
    expect(find(wrapper, 'share-caption').attributes('maxlength')).toBe('120')
    expect(find(wrapper, 'share-caption').attributes('placeholder')).toBe('Add a caption (optional)')
  })

  it('says "1 photo" for one, and swaps a thumbnail the browser cannot draw for the file\'s name', async () => {
    const wrapper = await open([picture('IMG_0001.heic', 'image/heic')])

    expect(find(wrapper, 'share-count').text()).toBe('1 photo')
    await wrapper.find('img').trigger('error')
    expect(wrapper.find('img').exists()).toBe(false)
    expect(find(wrapper, 'share-thumb').text()).toContain('IMG_0001.heic')
  })

  it('revokes the thumbnails\' URLs when it goes', async () => {
    const wrapper = await mountSheet([picture(), picture('b.jpg')])
    wrapper.unmount()

    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  it('removes a photo with its x, and closes when the last one goes', async () => {
    const wrapper = await open([picture('a.jpg'), picture('b.jpg')])

    await wrapper.findAll('[data-testid="share-remove"]')[0]!.trigger('click')
    expect(wrapper.findAll('[data-testid="share-thumb"]')).toHaveLength(1)
    expect(find(wrapper, 'share-count').text()).toBe('1 photo')
    expect(wrapper.find('[data-testid="share-remove"]').attributes('aria-label')).toBe('Remove b.jpg')
    expect(wrapper.emitted('close')).toBeUndefined()

    await wrapper.find('[data-testid="share-remove"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('closes on Cancel, Escape and a tap on the scrim', async () => {
    const wrapper = await open()

    await find(wrapper, 'share-cancel').trigger('click')
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    await find(wrapper, 'share-sheet').trigger('click')

    expect(wrapper.emitted('close')).toHaveLength(3)
  })

  describe('the checks', () => {
    const refuses = async (files: File[], message: string) => {
      const wrapper = await open(files)
      expect(find(wrapper, 'share-problems').text()).toContain(message)
      expect(send(wrapper).attributes('disabled')).toBeDefined()
      await send(wrapper).trigger('click')
      expect(FakeXhr.all).toHaveLength(0)
      return wrapper
    }

    it('takes a video, by type, and by name when the type is empty', async () => {
      for (const file of [picture('clip.mp4', 'video/mp4'), picture('clip.MOV', ''), picture('clip.mkv', '')]) {
        const wrapper = await open([file])
        expect(wrapper.find('[data-testid="share-problems"]').exists()).toBe(false)
        expect(send(wrapper).attributes('disabled')).toBeUndefined()
      }
    })

    it('refuses a video over 200 MB, and says nothing at 200 MB', async () => {
      await refuses([picture('big.mp4', 'video/mp4', 200 * MB + 1)], 'That video is too big. The most is 200 MB')
      const wrapper = await open([picture('edge.mp4', 'video/mp4', 200 * MB)])
      expect(wrapper.find('[data-testid="share-problems"]').exists()).toBe(false)
    })

    it('refuses what is not a picture or a video, by type, and by name when the type is empty', async () => {
      await refuses([picture('notes.pdf', 'application/pdf')], 'That file isn\'t a picture or a video')
      await refuses([picture('notes.txt', '')], 'That file isn\'t a picture or a video')
      const wrapper = await open([picture('IMG_1.HEIC', '')])
      expect(wrapper.find('[data-testid="share-problems"]').exists()).toBe(false)
    })

    it('refuses a photo over 25 MB', async () => {
      await refuses([picture('big.jpg', 'image/jpeg', 25 * MB + 1)], 'That photo is too big. The most is 25 MB')
      const wrapper = await open([picture('edge.jpg', 'image/jpeg', 25 * MB)])
      expect(wrapper.find('[data-testid="share-problems"]').exists()).toBe(false)
    })

    it('refuses more than 20 photos, until enough are removed', async () => {
      const files = Array.from({ length: SHARE_LIMITS.files + 1 }, (_, index) => picture(`p${index}.jpg`))
      const wrapper = await refuses(files, 'Too many photos. The most is 20 at once')

      await wrapper.find('[data-testid="share-remove"]').trigger('click')
      expect(wrapper.find('[data-testid="share-problems"]').exists()).toBe(false)
      expect(send(wrapper).attributes('disabled')).toBeUndefined()
    })

    it('refuses more than 100 MB in all', async () => {
      await refuses(Array.from({ length: 5 }, (_, index) => picture(`p${index}.jpg`, 'image/jpeg', 21 * MB)), 'That\'s too much at once. The most is 100 MB')
    })

    it('refuses more than 250 MB in all with a video in it, though the pictures alone are within 100 MB', async () => {
      await refuses([picture('a.mp4', 'video/mp4', 200 * MB), picture('b.jpg', 'image/jpeg', 20 * MB), picture('c.mp4', 'video/mp4', 31 * MB)], 'That\'s too much at once. The most is 250 MB')
      const wrapper = await open([picture('a.mp4', 'video/mp4', 200 * MB), picture('b.jpg', 'image/jpeg', 20 * MB), picture('c.mp4', 'video/mp4', 30 * MB)])
      expect(wrapper.find('[data-testid="share-problems"]').exists()).toBe(false)
    })

    it('says each problem once, and marks the files at fault', async () => {
      const wrapper = await open([picture('a.mp4', 'video/mp4', 200 * MB + 1), picture('b.mp4', 'video/mp4', 200 * MB + 1), picture('c.pdf', 'application/pdf'), picture('d.jpg')])

      expect(wrapper.findAll('[data-testid="share-problems"] li').map(item => item.text())).toEqual([SHARE_PROBLEMS.videoTooBig, SHARE_PROBLEMS.notMedia, SHARE_PROBLEMS.tooMuchWithVideo])
      expect(wrapper.findAll('[data-testid="share-thumb"]').map(thumb => thumb.classes('refused'))).toEqual([true, true, true, false])
    })

    it('shares the limits with the server', () => {
      expect(SHARE_LIMITS).toMatchObject({ files: 20, fileBytes: 25 * MB, totalBytes: 100 * MB, videoBytes: 200 * MB, videoTotalBytes: 250 * MB })
    })
  })

  describe('how long', () => {
    const labels = (wrapper: Wrapper) => wrapper.findAll('[data-testid^="share-hold-"]').map(button => button.text())
    const pressed = (wrapper: Wrapper) => wrapper.findAll('[data-testid^="share-hold-"]').filter(button => button.attributes('aria-pressed') === 'true').map(button => button.text())

    it('offers 5 minutes, 15 minutes, an hour and until changed, starting on the default', async () => {
      const wrapper = await open([picture()], 15)

      expect(labels(wrapper)).toEqual(['5 minutes', '15 minutes', '1 hour', 'Until changed'])
      expect(pressed(wrapper)).toEqual(['15 minutes'])
    })

    it('adds the default in its place when it is none of those, and starts on it', async () => {
      const wrapper = await open([picture()], 10)

      expect(labels(wrapper)).toEqual(['5 minutes', '10 minutes', '15 minutes', '1 hour', 'Until changed'])
      expect(pressed(wrapper)).toEqual(['10 minutes'])
      expect(find(wrapper, 'share-hold-10').element.parentElement!.classList.contains('five')).toBe(true)
    })

    it('words the odd ones plainly', () => {
      expect(holdChoices(1)[0]!.label).toBe('1 minute')
      expect(holdChoices(90).map(choice => choice.label)).toContain('90 minutes')
      expect(holdChoices(120).map(choice => choice.label)).toContain('2 hours')
    })

    it('moves with a tap', async () => {
      const wrapper = await open()

      await find(wrapper, 'share-hold-until-changed').trigger('click')
      expect(pressed(wrapper)).toEqual(['Until changed'])
    })
  })

  describe('the upload', () => {
    it('sends the files in order, the trimmed caption and the hold, to the display\'s share route', async () => {
      const wrapper = await open([picture('a.jpg'), picture('b.png', 'image/png')], 15)
      await find(wrapper, 'share-caption').setValue('  Isla\'s first day  ')
      await find(wrapper, 'share-hold-60').trigger('click')
      await send(wrapper).trigger('click')

      expect(FakeXhr.all).toHaveLength(1)
      const { method, url, body } = FakeXhr.all[0]!.sent
      expect(method).toBe('POST')
      expect(url).toBe('/api/displays/hallway/share')
      expect((body.getAll('file') as File[]).map(file => file.name)).toEqual(['a.jpg', 'b.png'])
      expect(body.get('caption')).toBe('Isla\'s first day')
      expect(body.get('hold')).toBe('60')
    })

    it('leaves the caption out when it is empty, and says until_changed for until changed', async () => {
      const wrapper = await open()
      await find(wrapper, 'share-hold-until-changed').trigger('click')
      await send(wrapper).trigger('click')

      const { body } = FakeXhr.all[0]!.sent
      expect(body.has('caption')).toBe(false)
      expect(body.get('hold')).toBe('until_changed')
    })

    it('does not send a removed photo', async () => {
      const wrapper = await open([picture('a.jpg'), picture('b.jpg')])
      await wrapper.findAll('[data-testid="share-remove"]')[0]!.trigger('click')
      await send(wrapper).trigger('click')

      expect((FakeXhr.all[0]!.sent.body.getAll('file') as File[]).map(file => file.name)).toEqual(['b.jpg'])
    })

    it('shows the progress, then that the wall is working on it, then On the wall, and closes after a moment', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const wrapper = await open()
      await send(wrapper).trigger('click')
      const xhr = FakeXhr.all[0]!

      expect(find(wrapper, 'share-status').text()).toBe('Sending… 0%')
      expect(send(wrapper).attributes('disabled')).toBeDefined()
      xhr.progress(40, 100)
      await flushPromises()
      expect(find(wrapper, 'share-status').text()).toBe('Sending… 40%')

      xhr.progress(100, 100)
      xhr.bytesSent()
      await flushPromises()
      expect(find(wrapper, 'share-status').text()).toBe('Putting it on the wall…')

      xhr.answer(200, { photos: [{ id: 'a'.repeat(64), width: 10, height: 10 }] })
      await flushPromises()
      expect(find(wrapper, 'share-status').text()).toBe('On the wall')
      expect(wrapper.emitted('shown')).toHaveLength(1)
      expect(wrapper.emitted('close')).toBeUndefined()

      vi.advanceTimersByTime(1500)
      expect(wrapper.emitted('close')).toHaveLength(1)
    })

    it('shows the server\'s message when it refuses a share with a 4xx', async () => {
      const wrapper = await open()
      await send(wrapper).trigger('click')
      FakeXhr.all[0]!.answer(415, { statusCode: 415, message: 'That file isn\'t a picture the wall can use' })
      await flushPromises()

      expect(find(wrapper, 'share-failure').text()).toBe('That file isn\'t a picture the wall can use')
      expect(wrapper.emitted('shown')).toBeUndefined()
      // And it can be tried again.
      expect(send(wrapper).attributes('disabled')).toBeUndefined()
    })

    it('says so when the wall can\'t be reached, and can be tried again', async () => {
      const wrapper = await open()
      await send(wrapper).trigger('click')
      FakeXhr.all[0]!.fail()
      await flushPromises()

      expect(find(wrapper, 'share-failure').text()).toBe('Couldn\'t reach the wall')
      await send(wrapper).trigger('click')
      expect(FakeXhr.all).toHaveLength(2)
    })

    it('does not show a server error\'s own words, only that the wall didn\'t accept it', async () => {
      const wrapper = await open()
      await send(wrapper).trigger('click')
      FakeXhr.all[0]!.answer(500, { statusCode: 500, message: 'SqliteError: boom' })
      await flushPromises()

      expect(find(wrapper, 'share-failure').text()).toBe('The wall didn\'t accept that')
    })

    it('stops the upload when the sheet is closed', async () => {
      const wrapper = await mountSheet()
      await send(wrapper).trigger('click')
      wrapper.unmount()

      expect(FakeXhr.all[0]!.aborted).toBe(true)
    })

    it('gives the guard the PIN headers to send with the upload', async () => {
      const wrapper = await open()
      vi.mocked(guard).mockImplementationOnce((async (request: (headers: Record<string, string>) => Promise<unknown>) => ({ value: await request({ 'x-wallcal-pin': '4821' }) })) as never)
      await send(wrapper).trigger('click')

      expect(FakeXhr.all[0]!.headers).toEqual({ 'x-wallcal-pin': '4821' })
    })
  })
})
