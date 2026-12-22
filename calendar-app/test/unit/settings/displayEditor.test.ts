import { describe, expect, it } from 'vitest'
import {
  blankDisplayDraft,
  displayBodyFrom,
  displayCreateFrom,
  displayDraftDirty,
  displayDraftFrom,
  displayProblems,
  displaySetupSummary,
  displayWithName,
  photoSourceChoices,
  viewChoices,
} from '../../../app/utils/displayEditor'
import type { DisplaySetup } from '../../../shared/settings'

// The Displays tab's setup forms: drafts, bodies, checks and choices.

const bare: DisplaySetup = { name: 'Kitchen', initial_state: null, monitor: null }
const full: DisplaySetup = {
  name: 'Hallway',
  initial_state: { view: 'week', photo_source: 'immich', auto_presence: false },
  monitor: { entity_id: 'media_player.hall', wall_source: 'HDMI 1', power: true, track_input: false },
}

describe('drafts and bodies', () => {
  it('makes a draft with every choice at the usual default for a display with no initial state', () => {
    const draft = displayDraftFrom(bare)
    expect(draft).toMatchObject({ name: 'Kitchen', view: 'default', photoSource: 'default', autoPresence: 'default', autoBrightness: 'default', monitor: false })
  })

  it('reads initial_state keys and the monitor into the draft', () => {
    expect(displayDraftFrom(full)).toMatchObject({ view: 'week', photoSource: 'immich', autoPresence: 'off', autoBrightness: 'default', monitor: true, entityId: 'media_player.hall', wallSource: 'HDMI 1', power: true, trackInput: false })
  })

  it('sends null for no initial state and no monitor', () => {
    expect(displayBodyFrom(displayDraftFrom(bare))).toEqual({ name: 'Kitchen', initial_state: null, monitor: null })
  })

  it('leaves out the initial_state keys that are at the usual default', () => {
    expect(displayBodyFrom(displayDraftFrom(full))).toEqual({
      name: 'Hallway',
      initial_state: { view: 'week', photo_source: 'immich', auto_presence: false },
      monitor: { entity_id: 'media_player.hall', wall_source: 'HDMI 1', power: true, track_input: false },
    })
  })

  it('sends a false choice, which is not the same as leaving it out', () => {
    const draft = { ...displayDraftFrom(bare), autoBrightness: 'off' as const, autoPresence: 'on' as const }
    expect(displayBodyFrom(draft).initial_state).toEqual({ auto_presence: true, auto_brightness: false })
  })

  it('trims, and drops the monitor fields when the monitor is off', () => {
    const draft = { ...displayDraftFrom(full), name: '  Hall  ', entityId: ' media_player.hall ', monitor: false }
    expect(displayBodyFrom(draft)).toMatchObject({ name: 'Hall', monitor: null })
  })

  it('adds the id, and copy_preferences_from only when one is chosen', () => {
    const draft = { ...blankDisplayDraft(), name: 'Porch', id: ' porch ' }
    expect(displayCreateFrom(draft)).toEqual({ id: 'porch', name: 'Porch', initial_state: null, monitor: null })
    expect(displayCreateFrom({ ...draft, copyFrom: 'kitchen' }).copy_preferences_from).toBe('kitchen')
  })

  it('is dirty only when the body would change', () => {
    const draft = displayDraftFrom(full)
    expect(displayDraftDirty(full, draft)).toBe(false)
    expect(displayDraftDirty(full, { ...draft, name: 'Hall' })).toBe(true)
    expect(displayDraftDirty(full, { ...draft, view: 'default' })).toBe(true)
    // A monitor that is off has fields that are not sent: editing them is no change.
    expect(displayDraftDirty(bare, { ...displayDraftFrom(bare), entityId: 'x' })).toBe(false)
  })
})

describe('the id', () => {
  it('follows the name until it is typed in', () => {
    let draft = displayWithName(blankDisplayDraft(), 'Grandma Jo')
    expect(draft.id).toBe('grandma-jo')
    draft = { ...draft, id: 'gj', idEdited: true }
    expect(displayWithName(draft, 'Grandma Joan').id).toBe('gj')
  })
})

describe('displayProblems', () => {
  const ok = { ...blankDisplayDraft(), name: 'Porch', id: 'porch' }

  it('has none for a good new display', () => {
    expect(displayProblems(ok, ['kitchen'])).toEqual({})
  })

  it('wants a name', () => {
    expect(displayProblems({ ...ok, name: '  ' }, null)).toEqual({ name: 'is needed' })
  })

  it('checks the id of a new display only', () => {
    expect(displayProblems({ ...ok, id: '' }, [])).toHaveProperty('id', 'is needed')
    expect(displayProblems({ ...ok, id: 'Porch!' }, [])).toHaveProperty('id')
    expect(displayProblems({ ...ok, id: '-porch' }, [])).toHaveProperty('id')
    expect(displayProblems({ ...ok, id: 'kitchen' }, ['kitchen'])).toHaveProperty('id', 'is already used by another display')
    expect(displayProblems({ ...ok, id: 'Porch!' }, null)).toEqual({})
  })

  it('checks the monitor only while it is on', () => {
    expect(displayProblems({ ...ok, entityId: 'nope' }, null)).toEqual({})
    const on = { ...ok, monitor: true }
    expect(displayProblems(on, null)).toEqual({ 'monitor.entity_id': expect.any(String), 'monitor.wall_source': 'is needed' })
    expect(displayProblems({ ...on, entityId: 'light.kitchen', wallSource: 'HDMI' }, null)).toHaveProperty('monitor.entity_id')
    expect(displayProblems({ ...on, entityId: 'media_player.kitchen_tv', wallSource: 'HDMI' }, null)).toEqual({})
  })
})

describe('the choices', () => {
  it('offers only the pre-made layouts, by name', () => {
    expect(viewChoices(true).map(choice => choice.value)).not.toContain('custom')
    expect(viewChoices(true)).toContainEqual({ value: 'week_parts', label: 'Day parts' })
  })

  it('leaves out the photo views without photos, unless one is saved', () => {
    const values = (photos: boolean, current?: string) => viewChoices(photos, current).map(choice => choice.value)
    expect(values(true)).toContain('photo')
    expect(values(false)).not.toContain('photo')
    expect(values(false)).not.toContain('week_photo')
    expect(values(false)).toContain('month')
    expect(values(false, 'photo')).toContain('photo')
    expect(viewChoices(true)[0]).toEqual({ value: 'default', label: 'Usual default' })
  })

  it('offers the sources on offer, and keeps a saved one that is not, marked', () => {
    expect(photoSourceChoices(['immich', 'shared']).map(choice => choice.label)).toEqual(['Usual default', 'Immich', 'Shared'])
    expect(photoSourceChoices(['immich'], 'google').map(choice => choice.label)).toEqual(['Usual default', 'Immich', 'Google Photos (not set up)'])
    expect(photoSourceChoices(['immich'], 'immich')).toHaveLength(2)
  })
})

describe('displaySetupSummary', () => {
  it('says the usual defaults and no monitor', () => {
    expect(displaySetupSummary(bare)).toBe('Starts with the usual defaults. No monitor.')
  })

  it('lists what is set, and the monitor', () => {
    expect(displaySetupSummary(full)).toBe('Starts on Week, photos from Immich, auto presence off. Monitor media_player.hall.')
  })
})
