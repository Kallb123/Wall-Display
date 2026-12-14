import { describe, expect, it } from 'vitest'
import type { ScheduleInput } from '../../../shared/schedules'
import { checkScheduleSteps } from '../../../server/schedules/checks'

const context = { layoutIds: ['kitchen'], photosConfigured: true, feeds: ['local', 'mountains'] }

function withSteps(...steps: Record<string, unknown>[]): ScheduleInput {
  return {
    name: 'Test',
    entries: [
      { days: ['mon'], from: '01:00', to: '02:00', action: { type: 'screen_off', wake_on_presence: false } },
      { days: ['tue'], from: '07:00', to: '09:00', action: { type: 'playlist', steps: steps.map(step => ({ seconds: 60, ...step })) } },
    ],
  } as ScheduleInput
}

describe('checkScheduleSteps', () => {
  it('is null when everything the steps name is there', () => {
    expect(checkScheduleSteps(withSteps({ view: 'custom', layout: 'kitchen' }, { view: 'photo', photo_feed: 'local' }, { view: 'week' }), context)).toBeNull()
    expect(checkScheduleSteps({ name: 'Empty', entries: [] }, context)).toBeNull()
  })

  it('refuses a layout that is not in the library', () => {
    expect(checkScheduleSteps(withSteps({ view: 'week' }, { view: 'custom', layout: 'hall' }), context)).toBe('entries.1.action.steps.1.layout "hall" is not a layout')
  })

  it('refuses a photo view when no photos are set up', () => {
    const none = { ...context, photosConfigured: false, feeds: [] }
    expect(checkScheduleSteps(withSteps({ view: 'photo' }), none)).toBe('entries.1.action.steps.0.view photo needs a photo source, and none is set up')
    expect(checkScheduleSteps(withSteps({ view: 'week_photo' }), none)).toContain('week_photo needs a photo source')
    expect(checkScheduleSteps(withSteps({ view: 'week' }), none)).toBeNull()
  })

  it('refuses a photo feed that is not set up, listing the ones that are', () => {
    expect(checkScheduleSteps(withSteps({ view: 'photo', photo_feed: 'nope' }), context)).toBe('entries.1.action.steps.0.photo_feed "nope" is not a photo feed that is set up (use local, mountains), or leave it out for the layout\'s or the display\'s own choice')
    expect(checkScheduleSteps(withSteps({ view: 'month', photo_feed: 'nope' }), { ...context, feeds: [] })).toContain('there is no photos block in the config')
  })

  it('reports the first problem', () => {
    expect(checkScheduleSteps(withSteps({ view: 'custom', layout: 'hall' }, { view: 'photo', photo_feed: 'nope' }), context)).toContain('steps.0.layout')
  })
})
