import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import RemoteSchedule from '~/components/remote/RemoteSchedule.vue'
import type { CommandInput, ScheduleRun } from '../../shared/display'
import type { Schedule, ScheduleEntry, ScheduleStep } from '../../shared/schedules'
import type { Weekday } from '../../shared/schedule-windows'
import { WEEKDAYS } from '../../shared/schedule-windows'

// The remote's Schedule section (docs/schedules-plan.md §1, PR P.5): what it
// says and which command each control sends. The words are in
// test/unit/display/remoteSchedule.test.ts; the page's use of it is in remote.test.ts.

const WEEKDAYS_ONLY: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']
const step = (view: ScheduleStep['view'], seconds: number): ScheduleStep => ({ view, seconds })
const playlist = (from: string, to: string, ...steps: ScheduleStep[]): ScheduleEntry => ({ days: WEEKDAYS_ONLY, from, to, action: { type: 'playlist', steps } })

const kitchen: Schedule = {
  id: 'kitchen-week',
  name: 'Kitchen week',
  overrides: [],
  entries: [
    playlist('06:30', '08:30', step('agenda', 120), step('month', 180)),
    playlist('16:00', '22:30', step('photo', 300)),
    { days: [...WEEKDAYS], from: '22:30', to: '06:30', action: { type: 'screen_off', wake_on_presence: false } },
  ],
}
const holiday: Schedule = { id: 'holiday', name: 'Holiday', overrides: [], entries: [playlist('08:00', '20:00', step('photo', 600))] }

const run = (changes: Partial<ScheduleRun> = {}): ScheduleRun => ({
  id: 'kitchen-week',
  override: null,
  entry: 0,
  window_start: null,
  entry_ends_at: null,
  kind: 'playlist',
  step: 0,
  photo_feed: null,
  wake_on_presence: false,
  anchor: null,
  paused_until: null,
  paused_by: null,
  screen_off: false,
  ...changes,
})

// Wednesday 16 December 2026 (GMT): a two-step playlist, a single step, screen off.
const PLAYLIST_AT = new Date('2026-12-16T07:02:00Z')
const SINGLE_AT = new Date('2026-12-16T18:00:00Z')
const SCREEN_OFF_AT = new Date('2026-12-16T23:00:00Z')

type Props = { run: ScheduleRun | null, schedules: readonly Schedule[] | null, overrideDays?: Record<string, readonly string[]> }
let send: ReturnType<typeof vi.fn<(command: CommandInput) => Promise<boolean>>>

async function mountSection(props: Props, now = PLAYLIST_AT) {
  vi.setSystemTime(now)
  const wrapper = await mountSuspended(RemoteSchedule, { props: { layouts: [], timeZone: 'Europe/London', send, ...props } })
  await flushPromises()
  return wrapper
}

const find = (wrapper: Awaited<ReturnType<typeof mountSection>>, id: string) => wrapper.find(`[data-testid="${id}"]`)
const disabled = (wrapper: Awaited<ReturnType<typeof mountSection>>, id: string) => find(wrapper, id).attributes('disabled') !== undefined

describe('the remote Schedule section', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: PLAYLIST_AT })
    send = vi.fn(async () => true)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('says what the display is doing and what comes next', async () => {
    const wrapper = await mountSection({ run: run(), schedules: [kitchen] })

    expect(find(wrapper, 'schedule-title').text()).toBe('Month')
    expect(find(wrapper, 'schedule-detail').text()).toBe('3 min left, then Agenda')
    expect(find(wrapper, 'schedule-none').exists()).toBe(false)
  })

  it('names the date override in charge, only when there is one', async () => {
    const plain = await mountSection({ run: run(), schedules: [kitchen] })
    expect(find(plain, 'schedule-override').exists()).toBe(false)

    const withOverride: Schedule = {
      ...kitchen,
      overrides: [{ id: 'birthdays', name: 'Birthdays', dates: { type: 'special_day', scene: 'birthday' }, mode: 'on_top', entries: [{ from: '06:00', to: '09:00', action: { type: 'playlist', steps: [step('photo', 600)] } }] }],
    }
    const without = await mountSection({ run: run(), schedules: [withOverride] })
    expect(find(without, 'schedule-override').exists()).toBe(false)

    const wrapper = await mountSection({ run: run({ override: 'birthdays' }), schedules: [withOverride], overrideDays: { birthdays: ['2026-12-16'] } })
    expect(find(wrapper, 'schedule-title').text()).toBe('Photo frame')
    expect(find(wrapper, 'schedule-override').text()).toBe('Birthdays')
  })

  it('says Starting, with no buttons, while the library has not arrived', async () => {
    const wrapper = await mountSection({ run: run(), schedules: null })

    expect(find(wrapper, 'schedule-title').text()).toBe('Starting…')
    expect(find(wrapper, 'schedule-detail').exists()).toBe(false)
    expect(find(wrapper, 'schedule-pause').exists()).toBe(false)
  })

  it('has a hint and no status or buttons without a run', async () => {
    const wrapper = await mountSection({ run: null, schedules: [kitchen] })

    expect(find(wrapper, 'schedule-none').exists()).toBe(true)
    expect(find(wrapper, 'schedule-status').exists()).toBe(false)
    expect(find(wrapper, 'schedule-pause').exists()).toBe(false)
    expect(find(wrapper, 'schedule-next').exists()).toBe(false)
  })

  describe('the buttons', () => {
    it('Pause sends 30 minutes', async () => {
      const wrapper = await mountSection({ run: run(), schedules: [kitchen] })

      await find(wrapper, 'schedule-pause').trigger('click')

      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith({ type: 'pause_schedule', minutes: 30 })
      expect(find(wrapper, 'schedule-pause').text()).toBe('Pause 30 min')
    })

    it('Until next entry sends a pause with no minutes', async () => {
      const wrapper = await mountSection({ run: run(), schedules: [kitchen] })

      await find(wrapper, 'schedule-pause-entry').trigger('click')

      expect(send).toHaveBeenCalledWith({ type: 'pause_schedule', minutes: null })
    })

    it('Next step sends next_step', async () => {
      const wrapper = await mountSection({ run: run(), schedules: [kitchen] })

      await find(wrapper, 'schedule-next').trigger('click')

      expect(send).toHaveBeenCalledWith({ type: 'next_step' })
    })

    it('shows Resume instead of the pauses while paused, and Resume sends resume_schedule', async () => {
      const wrapper = await mountSection({ run: run({ paused_by: 'manual', paused_until: '2026-12-16T07:30:00.000Z' }), schedules: [kitchen] })

      expect(find(wrapper, 'schedule-title').text()).toBe('Paused')
      expect(find(wrapper, 'schedule-detail').text()).toBe('until 07:30')
      expect(find(wrapper, 'schedule-pause').exists()).toBe(false)
      expect(find(wrapper, 'schedule-pause-entry').exists()).toBe(false)

      await find(wrapper, 'schedule-resume').trigger('click')

      expect(send).toHaveBeenCalledWith({ type: 'resume_schedule' })
    })

    it('shows Resume for a night pause too', async () => {
      const wrapper = await mountSection({ run: run({ paused_by: 'night' }), schedules: [kitchen] })

      expect(find(wrapper, 'schedule-title').text()).toBe('Paused for the night')
      expect(find(wrapper, 'schedule-resume').exists()).toBe(true)
    })

    it('has no Resume while the schedule runs', async () => {
      const wrapper = await mountSection({ run: run(), schedules: [kitchen] })

      expect(find(wrapper, 'schedule-resume').exists()).toBe(false)
      expect(disabled(wrapper, 'schedule-pause')).toBe(false)
      expect(disabled(wrapper, 'schedule-pause-entry')).toBe(false)
      expect(disabled(wrapper, 'schedule-next')).toBe(false)
    })

    it('disables Next step for a single-step playlist, which Pause still holds', async () => {
      const wrapper = await mountSection({ run: run({ entry: 1 }), schedules: [kitchen] }, SINGLE_AT)

      expect(find(wrapper, 'schedule-title').text()).toBe('Photo frame')
      expect(disabled(wrapper, 'schedule-next')).toBe(true)
      expect(disabled(wrapper, 'schedule-pause')).toBe(false)
    })

    it('disables Next step during screen off', async () => {
      const wrapper = await mountSection({ run: run({ entry: 2, kind: 'screen_off', screen_off: true }), schedules: [kitchen] }, SCREEN_OFF_AT)

      expect(find(wrapper, 'schedule-title').text()).toBe('Screen off')
      expect(disabled(wrapper, 'schedule-next')).toBe(true)
    })

    it('disables the pauses and Next step between entries', async () => {
      const wrapper = await mountSection({ run: run({ entry: null }), schedules: [kitchen] }, new Date('2026-12-19T12:00:00Z'))

      expect(find(wrapper, 'schedule-title').text()).toBe('Between entries')
      expect(disabled(wrapper, 'schedule-pause')).toBe(true)
      expect(disabled(wrapper, 'schedule-pause-entry')).toBe(true)
      expect(disabled(wrapper, 'schedule-next')).toBe(true)
    })

    it('disables every control while a command is pending, and frees them when it is answered', async () => {
      let answer!: (accepted: boolean) => void
      send.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
        answer = resolve
      }))
      const wrapper = await mountSection({ run: run(), schedules: [kitchen] })

      await find(wrapper, 'schedule-pause').trigger('click')

      expect(disabled(wrapper, 'schedule-pause')).toBe(true)
      expect(disabled(wrapper, 'schedule-pause-entry')).toBe(true)
      expect(disabled(wrapper, 'schedule-next')).toBe(true)
      expect(disabled(wrapper, 'schedule-select')).toBe(true)

      await find(wrapper, 'schedule-next').trigger('click')
      expect(send).toHaveBeenCalledTimes(1)

      answer(true)
      await flushPromises()

      expect(disabled(wrapper, 'schedule-pause')).toBe(false)
      expect(disabled(wrapper, 'schedule-next')).toBe(false)
      expect(disabled(wrapper, 'schedule-select')).toBe(false)
    })

    it('frees the controls when the wall refuses the command', async () => {
      send.mockResolvedValueOnce(false)
      const wrapper = await mountSection({ run: run(), schedules: [kitchen] })

      await find(wrapper, 'schedule-pause').trigger('click')
      await flushPromises()

      expect(disabled(wrapper, 'schedule-pause')).toBe(false)
    })
  })

  describe('the picker', () => {
    const options = (wrapper: Awaited<ReturnType<typeof mountSection>>) => find(wrapper, 'schedule-select').findAll('option').map(option => [option.attributes('value'), option.text()])

    it('lists No schedule and the library by name, with the running one chosen', async () => {
      const wrapper = await mountSection({ run: run(), schedules: [kitchen, holiday] })

      expect(options(wrapper)).toEqual([['', 'No schedule'], ['kitchen-week', 'Kitchen week'], ['holiday', 'Holiday']])
      expect((find(wrapper, 'schedule-select').element as HTMLSelectElement).value).toBe('kitchen-week')
    })

    it('has No schedule chosen without a run', async () => {
      const wrapper = await mountSection({ run: null, schedules: [kitchen, holiday] })

      expect((find(wrapper, 'schedule-select').element as HTMLSelectElement).value).toBe('')
    })

    it('sends set_schedule with the id that is picked', async () => {
      const wrapper = await mountSection({ run: run(), schedules: [kitchen, holiday] })

      await find(wrapper, 'schedule-select').setValue('holiday')

      expect(send).toHaveBeenCalledWith({ type: 'set_schedule', schedule: 'holiday' })
    })

    it('sends set_schedule with null for No schedule', async () => {
      const wrapper = await mountSection({ run: run(), schedules: [kitchen, holiday] })

      await find(wrapper, 'schedule-select').setValue('')

      expect(send).toHaveBeenCalledWith({ type: 'set_schedule', schedule: null })
    })

    it('starts a schedule from a display that runs none', async () => {
      const wrapper = await mountSection({ run: null, schedules: [kitchen, holiday] })

      await find(wrapper, 'schedule-select').setValue('kitchen-week')

      expect(send).toHaveBeenCalledWith({ type: 'set_schedule', schedule: 'kitchen-week' })
    })

    it('keeps a run whose schedule has left the library as a Deleted schedule option, and says Starting', async () => {
      const wrapper = await mountSection({ run: run({ id: 'old-one' }), schedules: [holiday] })

      expect(options(wrapper)).toEqual([['', 'No schedule'], ['holiday', 'Holiday'], ['old-one', 'Deleted schedule']])
      expect((find(wrapper, 'schedule-select').element as HTMLSelectElement).value).toBe('old-one')
      expect(find(wrapper, 'schedule-title').text()).toBe('Starting…')
    })

    it('shows the id of the run until the library has arrived', async () => {
      const wrapper = await mountSection({ run: run(), schedules: null })

      expect(options(wrapper)).toEqual([['', 'No schedule'], ['kitchen-week', 'kitchen-week']])
    })
  })
})
