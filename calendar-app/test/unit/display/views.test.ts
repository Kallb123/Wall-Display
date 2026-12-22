import { describe, expect, it } from 'vitest'
import { DEFAULT_PANE_OPTIONS } from '../../../shared/layouts'
import { ALL_SOFT, STYLED_COMPONENTS } from '../../../shared/styles'
import { hasPortraitLayout, PORTRAIT_VIEWS, showsLocations, showsWeatherOnDates, stageFor, styleOf } from '../../../app/utils/views'

describe('the views with a portrait layout', () => {
  it('are all of them: the night, agenda, photo, month, week, week by part of day and week and photo views', () => {
    expect([...PORTRAIT_VIEWS].sort()).toEqual(['agenda', 'custom', 'month', 'night', 'photo', 'week', 'week_parts', 'week_photo'])
    expect(hasPortraitLayout('week')).toBe(true)
    expect(hasPortraitLayout('week_parts')).toBe(true)
    expect(hasPortraitLayout('week_photo')).toBe(true)
  })

  it('give a portrait device the portrait stage, and a landscape one the landscape stage', () => {
    expect(stageFor('agenda', 'portrait')).toEqual({ width: 1440, height: 2560, orientation: 'portrait' })
    expect(stageFor('photo', 'portrait').orientation).toBe('portrait')
    expect(stageFor('week', 'portrait')).toEqual({ width: 1440, height: 2560, orientation: 'portrait' })
    expect(stageFor('week', 'landscape')).toEqual({ width: 2560, height: 1440, orientation: 'landscape' })
    expect(stageFor('agenda', 'landscape').orientation).toBe('landscape')
  })
})

describe('showsWeatherOnDates', () => {
  const all = { month: true, week: true, week_parts: true, agenda: true }

  it('is on when neither the preference nor a pane option says otherwise', () => {
    expect(showsWeatherOnDates({}, 'month')).toBe(true)
    expect(showsWeatherOnDates({ weatherOnDates: all }, 'agenda')).toBe(true)
  })

  it('goes by the display preference for the view asked about', () => {
    const weatherOnDates = { ...all, week: false }
    expect(showsWeatherOnDates({ weatherOnDates }, 'week')).toBe(false)
    expect(showsWeatherOnDates({ weatherOnDates }, 'month')).toBe(true)
  })

  it('lets a pane option win over the preference, either way', () => {
    const paneOptions = { ...DEFAULT_PANE_OPTIONS, weather_on_dates: false }
    expect(showsWeatherOnDates({ paneOptions, weatherOnDates: all }, 'month')).toBe(false)
    expect(showsWeatherOnDates({ paneOptions: { ...DEFAULT_PANE_OPTIONS, weather_on_dates: true }, weatherOnDates: { ...all, month: false } }, 'month')).toBe(true)
  })
})

describe('showsLocations', () => {
  it('is on when nothing is given', () => {
    expect(showsLocations({})).toBe(true)
  })

  it('goes by the display preference', () => {
    expect(showsLocations({ showLocations: false })).toBe(false)
    expect(showsLocations({ showLocations: true })).toBe(true)
  })

  it('lets a pane option win over the preference, either way', () => {
    expect(showsLocations({ paneOptions: { ...DEFAULT_PANE_OPTIONS, show_locations: false }, showLocations: true })).toBe(false)
    expect(showsLocations({ paneOptions: { ...DEFAULT_PANE_OPTIONS, show_locations: true }, showLocations: false })).toBe(true)
  })
})

describe('styleOf', () => {
  it('is Soft for every component when the page gave no styles', () => {
    for (const component of STYLED_COMPONENTS) expect(styleOf({}, component)).toBe('soft')
  })

  it('reads the component\'s own entry', () => {
    const styles = { ...ALL_SOFT, week: 'classic' as const }

    expect(styleOf({ styles }, 'week')).toBe('classic')
    expect(styleOf({ styles }, 'month')).toBe('soft')
  })
})
