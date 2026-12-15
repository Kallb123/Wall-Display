import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import RemoteSchedule from '~/components/remote/RemoteSchedule.vue'
import type { CommandInput, ScheduleRun, ScheduleUntil } from '../../shared/display'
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
  scene: null,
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

type Props = { run: ScheduleRun | null, schedules: readonly Schedule[] | null, overrideDays?: Record<string, readonly string[]>, scheduleUntil?: ScheduleUntil | null, ownSchedule?: string | null }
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

  describe('For', () => {
    // Wednesday 16 December 2026, 07:02 GMT.
    const SUNDAY_END = '2026-12-21T00:00:00.000Z'
    const untilOf = (until: string): ScheduleUntil => ({ schedule: 'holiday', until })
    const forOptions = (wrapper: Awaited<ReturnType<typeof mountSection>>) => find(wrapper, 'schedule-until-select').findAll('option').map(option => [option.attributes('value'), option.text()])
    const forValue = (wrapper: Awaited<ReturnType<typeof mountSection>>) => (find(wrapper, 'schedule-until-select').element as HTMLSelectElement).value

    it('offers From now on and the ends of the days, From now on selected', async () => {
      const wrapper = await mountSection({ run: run(), schedules: [kitchen, holiday] })

      const list = forOptions(wrapper)
      expect(list[0]).toEqual(['', 'From now on'])
      expect(list.slice(1, 3)).toEqual([['2026-12-17T00:00:00.000Z', 'Rest of today'], ['2026-12-18T00:00:00.000Z', 'Until end of tomorrow']])
      expect(list.map(option => option[1]).slice(-2)).toEqual(['For 2 weeks', 'For 4 weeks'])
      expect(find(wrapper, 'schedule-until-select').attributes('aria-label')).toBe('For how long')
      expect(forValue(wrapper)).toBe('')
      expect(find(wrapper, 'schedule-until').exists()).toBe(false)
      expect(find(wrapper, 'schedule-until-end').exists()).toBe(false)
    })

    it('is off with No schedule', async () => {
      const wrapper = await mountSection({ run: null, schedules: [kitchen] })

      expect(disabled(wrapper, 'schedule-until-select')).toBe(true)
    })

    it('sends set_schedule with the chosen until and the schedule that runs', async () => {
      const wrapper = await mountSection({ run: run(), schedules: [kitchen, holiday] })

      await find(wrapper, 'schedule-until-select').setValue('2026-12-18T00:00:00.000Z')

      expect(send).toHaveBeenCalledWith({ type: 'set_schedule', schedule: 'kitchen-week', until: '2026-12-18T00:00:00.000Z' })
    })

    it('sends set_schedule without until for From now on', async () => {
      const wrapper = await mountSection({ run: run({ id: 'holiday' }), schedules: [kitchen, holiday], scheduleUntil: untilOf(SUNDAY_END), ownSchedule: 'kitchen-week' })

      await find(wrapper, 'schedule-until-select').setValue('')

      expect(send).toHaveBeenCalledWith({ type: 'set_schedule', schedule: 'holiday' })
    })

    it('keeps the until when the schedule is changed, and sends none when there is none', async () => {
      const withUntil = await mountSection({ run: run({ id: 'holiday' }), schedules: [kitchen, holiday], scheduleUntil: untilOf(SUNDAY_END) })
      await find(withUntil, 'schedule-select').setValue('kitchen-week')
      expect(send).toHaveBeenLastCalledWith({ type: 'set_schedule', schedule: 'kitchen-week', until: SUNDAY_END })

      const without = await mountSection({ run: run(), schedules: [kitchen, holiday] })
      await find(without, 'schedule-select').setValue('holiday')
      expect(send).toHaveBeenLastCalledWith({ type: 'set_schedule', schedule: 'holiday' })
    })

    it('does not send an until with No schedule', async () => {
      const wrapper = await mountSection({ run: run({ id: 'holiday' }), schedules: [kitchen, holiday], scheduleUntil: untilOf(SUNDAY_END) })

      await find(wrapper, 'schedule-select').setValue('')

      expect(send).toHaveBeenCalledWith({ type: 'set_schedule', schedule: null })
    })

    it('selects a choice that is the until, with the hint and the way back', async () => {
      const wrapper = await mountSection({ run: run({ id: 'holiday' }), schedules: [kitchen, holiday], scheduleUntil: untilOf('2026-12-18T00:00:00.000Z'), ownSchedule: 'kitchen-week' })

      expect(forValue(wrapper)).toBe('2026-12-18T00:00:00.000Z')
      expect(forOptions(wrapper).filter(option => option[0] === '2026-12-18T00:00:00.000Z')).toHaveLength(1)
      expect(find(wrapper, 'schedule-until').text()).toBe('Until the end of tomorrow, then back to Kitchen week')
    })

    it('adds an option for an until that is not a choice', async () => {
      const wrapper = await mountSection({ run: run({ id: 'holiday' }), schedules: [kitchen, holiday], scheduleUntil: untilOf('2026-12-25T14:30:00.000Z'), ownSchedule: 'kitchen-week' })

      expect(forValue(wrapper)).toBe('2026-12-25T14:30:00.000Z')
      expect(forOptions(wrapper).at(-1)).toEqual(['2026-12-25T14:30:00.000Z', 'Until Fri 25 Dec 14:30'])
      expect(find(wrapper, 'schedule-until').text()).toBe('Until Fri 25 Dec 14:30, then back to Kitchen week')
    })

    it('says the end of Sunday in the hint', async () => {
      const wrapper = await mountSection({ run: run({ id: 'holiday' }), schedules: [kitchen, holiday], scheduleUntil: untilOf(SUNDAY_END), ownSchedule: 'kitchen-week' })

      expect(find(wrapper, 'schedule-until').text()).toBe('Until the end of Sun 20 Dec, then back to Kitchen week')
      expect(find(wrapper, 'schedule-until-end').text()).toBe('Back to Kitchen week')
    })

    it('says back to no schedule when the own schedule is none', async () => {
      const wrapper = await mountSection({ run: run({ id: 'holiday' }), schedules: [kitchen, holiday], scheduleUntil: untilOf(SUNDAY_END), ownSchedule: null })

      expect(find(wrapper, 'schedule-until').text()).toContain('then back to no schedule')
      expect(find(wrapper, 'schedule-until-end').text()).toBe('Back to no schedule')
    })

    it('says its own schedule when that is not known, and offers no way back', async () => {
      const wrapper = await mountSection({ run: run({ id: 'holiday' }), schedules: [kitchen, holiday], scheduleUntil: untilOf(SUNDAY_END) })

      expect(find(wrapper, 'schedule-until').text()).toBe('Until the end of Sun 20 Dec, then back to its own schedule')
      expect(find(wrapper, 'schedule-until-end').exists()).toBe(false)
    })

    it('says its own schedule when it has left the library', async () => {
      const wrapper = await mountSection({ run: run({ id: 'holiday' }), schedules: [holiday], scheduleUntil: untilOf(SUNDAY_END), ownSchedule: 'kitchen-week' })

      expect(find(wrapper, 'schedule-until').text()).toContain('then back to its own schedule')
      expect(find(wrapper, 'schedule-until-end').text()).toBe('Back to its own schedule')
    })

    it('sends the own schedule, with no until, from the way back, and says so', async () => {
      const wrapper = await mountSection({ run: run({ id: 'holiday' }), schedules: [kitchen, holiday], scheduleUntil: untilOf(SUNDAY_END), ownSchedule: 'kitchen-week' })

      await find(wrapper, 'schedule-until-end').trigger('click')
      await flushPromises()

      expect(send).toHaveBeenCalledWith({ type: 'set_schedule', schedule: 'kitchen-week' })
      expect(wrapper.emitted('ownSchedule')).toEqual([['kitchen-week']])
    })

    it('does not say a schedule is the own one when it was sent with an until', async () => {
      const wrapper = await mountSection({ run: run(), schedules: [kitchen, holiday] })

      await find(wrapper, 'schedule-until-select').setValue('2026-12-18T00:00:00.000Z')
      await flushPromises()

      expect(wrapper.emitted('ownSchedule')).toBeUndefined()
    })
  })
})
