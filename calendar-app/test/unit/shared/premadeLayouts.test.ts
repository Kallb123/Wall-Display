import { describe, expect, it } from 'vitest'
import { VIEWS } from '../../../shared/display'
import { customLayoutInputSchema, layoutShowsCalendar, layoutSummary, viewShowsDays, viewShowsMonth, viewShowsPhotos, viewShowsWeek } from '../../../shared/layouts'
import { choiceIdOf, isPremadeName, layoutChoices, PREMADE_LAYOUTS, premadeById, premadeLayoutFor, showLayoutCommand, shownLayout } from '../../../shared/premade-layouts'
import { isCalendarView } from '../../../app/utils/views'

const kitchen = { id: 'kitchen', name: 'Kitchen' }

describe('the pre-made layouts', () => {
  it('are one for every view, so none is lost', () => {
    expect(PREMADE_LAYOUTS.map(layout => layout.view).sort()).toEqual(VIEWS.filter(view => view !== 'custom').sort())
  })

  it.each(PREMADE_LAYOUTS.map(layout => [layout.view, layout] as const))('%s is a layout the editor could have made', (_view, { name, landscape, portrait, options, photo_feed }) => {
    expect(customLayoutInputSchema.safeParse({ name, landscape, portrait, options, photo_feed }).error).toBeUndefined()
  })

  it.each(PREMADE_LAYOUTS.map(layout => [layout.view, layout] as const))('%s shows what the server takes its view to show', (view, layout) => {
    const summary = layoutSummary(layout)
    for (const shows of [viewShowsMonth, viewShowsWeek, viewShowsDays, viewShowsPhotos]) expect(shows(view, null)).toBe(shows('custom', summary))
    expect(isCalendarView(view)).toBe(layoutShowsCalendar(summary))
  })

  it('follow the display\'s settings for the weather on dates and the locations', () => {
    const settings = { weather_on_dates: { month: true, week: false, week_parts: true, agenda: true }, show_locations: false }
    expect(premadeLayoutFor('week_photo', settings).options).toEqual({ week: { weather_on_dates: false, show_locations: false } })
    expect(premadeLayoutFor('month', {}).options).toEqual({ month: { weather_on_dates: true, show_locations: true } })
    expect(premadeLayoutFor('photo', settings).options).toEqual({ photo: { show_next_event: true } })
  })
})

describe('shownLayout', () => {
  it('is the pre-made layout of a view, or the user\'s own, or null for one that has gone', () => {
    expect(shownLayout({ view: 'agenda', layout: 'kitchen' }, [kitchen])).toMatchObject({ name: 'Agenda' })
    expect(shownLayout({ view: 'custom', layout: 'kitchen' }, [kitchen])).toBe(kitchen)
    expect(shownLayout({ view: 'custom', layout: 'gone' }, [kitchen])).toBeNull()
  })
})

describe('layoutChoices', () => {
  it('has the pre-made layouts and then the user\'s', () => {
    expect(layoutChoices([kitchen]).map(choice => choice.name)).toEqual(['Month', 'Agenda', 'Week', 'Day parts', 'Week and photo', 'Photo frame', 'Night', 'Kitchen'])
  })

  it('tells a pre-made layout from a user\'s of the same name, which keeps it', () => {
    const choices = layoutChoices([{ id: 'month', name: 'month' }])
    expect(choices[0]).toMatchObject({ id: 'premade:month', name: 'Month (pre-made)' })
    expect(choices.at(-1)).toEqual({ id: 'month', name: 'month', view: 'custom', layout: 'month' })
  })

  it('gives each choice the command that shows it, and finds it again from the state', () => {
    for (const choice of layoutChoices([kitchen])) {
      const command = showLayoutCommand(choice.id)
      const state = command.type === 'set_view' ? { view: command.view, layout: 'kitchen' } : { view: 'custom' as const, layout: command.layout }
      expect(choiceIdOf(state)).toBe(choice.id)
    }
  })
})

it('knows a pre-made layout by its id and by its name', () => {
  expect(premadeById('premade:night')?.name).toBe('Night')
  expect(premadeById('night')).toBeUndefined()
  expect(isPremadeName(' photo FRAME ')).toBe(true)
  expect(isPremadeName('Kitchen')).toBe(false)
})
