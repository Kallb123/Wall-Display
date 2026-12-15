import { describe, expect, it, vi } from 'vitest'
import { resolvePreview } from '../../../shared/special-days'
import type { SpecialDay, SpecialDayScene } from '../../../shared/special-days'
import type { Schedule } from '../../../shared/schedules'
import { sceneIdsShown, sceneLooksOfLibrary } from '../../../server/schedules/sceneLooks'

const NOW = new Date('2026-03-02T12:00:00Z')

function scene(id: string, name: string): SpecialDayScene {
  return { id, name, lead: 'day', lead_days: null, tile_art: null, takeover: true, takeover_lead: 'day', takeover_lead_days: null, full_art: null, full_art_portrait: null, backdrop_art: null, backdrop_art_portrait: null, greeting: 'Happy birthday', palette: 'warm', updated_at: '2026-01-01T00:00:00.000Z' }
}

function day(id: string, sceneId: string): SpecialDay {
  return { id, name: id, month: 4, day: 10, year: null, repeat: 'yearly', scene_id: sceneId, who: null, person_id: null, since_year: null, lead: null, lead_days: null, tile_art: null, takeover: null, takeover_lead: null, takeover_lead_days: null, full_art: null, full_art_portrait: null, backdrop_art: null, backdrop_art_portrait: null, greeting: null, palette: null, updated_at: '2026-01-01T00:00:00.000Z' }
}

function schedule(id: string, steps: Record<string, unknown>[], overrideSteps: Record<string, unknown>[] = []): Schedule {
  const entry = (list: Record<string, unknown>[]) => ({ from: '09:00', to: '10:00', action: { type: 'playlist', steps: list.map(step => ({ seconds: 60, ...step })) } })
  return {
    id,
    name: id,
    entries: [{ days: ['mon'], ...entry(steps) }],
    overrides: overrideSteps.length === 0 ? [] : [{ id: 'o', name: 'O', dates: { type: 'date', date: '2026-12-25' }, mode: 'replace_day', entries: [entry(overrideSteps)] }],
  } as unknown as Schedule
}

describe('sceneIdsShown', () => {
  it('lists each scene a step shows, in the week and in overrides, once', () => {
    const library = [schedule('a', [{ view: 'scene', scene: 'one' }, { view: 'week' }], [{ view: 'scene', scene: 'two' }]), schedule('b', [{ view: 'scene', scene: 'one' }])]
    expect(sceneIdsShown(library)).toEqual(['one', 'two'])
  })
})

describe('sceneLooksOfLibrary', () => {
  const scenes = [scene('one', 'Birthday'), scene('two', 'Christmas')]
  const days = [day('mum', 'one')]
  const read = () => ({ days, scenes, people: [] })

  it('is the name and the preview resolution for each scene shown', () => {
    const looks = sceneLooksOfLibrary([schedule('a', [{ view: 'scene', scene: 'one' }], [{ view: 'scene', scene: 'two' }])], read, 'Europe/London', NOW)

    expect(Object.keys(looks)).toEqual(['one', 'two'])
    expect(looks.one).toEqual({ name: 'Birthday', special_days: resolvePreview(days, scenes, { scene: 'one' }, '2026-03-02', []) })
    expect(looks.one!.special_days).not.toBeNull()
    expect(looks.two!.name).toBe('Christmas')
  })

  it('leaves out a scene that does not exist', () => {
    expect(sceneLooksOfLibrary([schedule('a', [{ view: 'scene', scene: 'gone' }])], read, 'Europe/London', NOW)).toEqual({})
  })

  it('reads nothing when no step shows a scene', () => {
    const reader = vi.fn(read)
    expect(sceneLooksOfLibrary([schedule('a', [{ view: 'week' }])], reader, 'Europe/London', NOW)).toEqual({})
    expect(reader).not.toHaveBeenCalled()
  })

  it('works out today in the time zone', () => {
    // 23:30 UTC on 1 March is already 2 March in Auckland.
    const late = new Date('2026-03-01T23:30:00Z')
    const looks = sceneLooksOfLibrary([schedule('a', [{ view: 'scene', scene: 'one' }])], read, 'Pacific/Auckland', late)
    expect(looks.one!.special_days).toEqual(resolvePreview(days, scenes, { scene: 'one' }, '2026-03-02', []))
  })
})
