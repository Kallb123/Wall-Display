import type { CustomLayout, LayoutArrangement, LayoutOptions } from '../../shared/layouts'
import type { PhotoInfo } from '../../shared/photos'
import type { Weekday } from '../../shared/schedule-windows'
import type { Schedule } from '../../shared/schedules'
import type { StarChart } from '../../shared/stars'
import { tileSchema } from '../../shared/tiles'
import type { WallTiles } from '../../shared/tiles'
import type { CalendarEvent, EventPerson } from '../../shared/types/events'
import type { WeatherSnapshot } from '../../shared/weather'
import { addDays, dayOfWeek } from '../../shared/dates'

// The made-up family in the README's pictures. Everybody and everything here is
// invented: the names, the places, the events and the readings.

/** Wed 10 June 2026, 08:12 in London, which is an hour ahead of UTC in June. */
export const DEMO_NOW = new Date('2026-06-10T07:12:00Z')
export const DEMO_TODAY = '2026-06-10'

const PEOPLE = {
  mum: { id: 'mum', name: 'Mum', initial: 'M', colour: '#C67139' },
  dad: { id: 'dad', name: 'Dad', initial: 'D', colour: '#7A8A5E' },
  isla: { id: 'isla', name: 'Isla', initial: 'I', colour: '#D27FA0' },
  theo: { id: 'theo', name: 'Theo', initial: 'T', colour: '#5F94C4' },
  poppy: { id: 'poppy', name: 'Poppy', initial: 'P', colour: '#9A7BC4' },
  home: { id: 'home', name: 'Household', initial: 'H', colour: '#D9A93F' },
} satisfies Record<string, EventPerson>
type Who = keyof typeof PEOPLE

const FIRST = '2026-05-25'
const LAST = '2026-07-12'
const MON = 1, TUE = 2, WED = 3, THU = 4, FRI = 5, SAT = 6, SUN = 0

function buildEvents(): CalendarEvent[] {
  const events: CalendarEvent[] = []
  const add = (title: string, who: Who[], startDate: string, start: string | null, end: string | null, location: string | null = null, icon: string | null = null, days = 1) => {
    // British Summer Time, but for the few events in December.
    const instant = (time: string) => new Date(`${startDate}T${time}:00${startDate.slice(5, 7) === '12' ? 'Z' : '+01:00'}`).toISOString()
    const endDate = addDays(startDate, days)
    events.push({
      id: events.length + 1,
      calendar_id: 'family',
      title,
      display_title: title,
      icon,
      location,
      start: start ? instant(start) : `${startDate}T00:00:00.000Z`,
      end: end ? instant(end) : `${endDate}T00:00:00.000Z`,
      all_day: !start,
      start_date: start ? null : startDate,
      end_date: start ? null : endDate,
      people: who.map(id => PEOPLE[id]),
    })
  }

  for (let date = FIRST; date <= LAST; date = addDays(date, 1)) {
    const day = dayOfWeek(date)
    const week = Math.floor((Date.parse(date) - Date.parse(FIRST)) / 604_800_000)
    if (day === MON) add('Nursery', ['poppy'], date, '09:00', '12:00')
    if (day === MON) add('Piano lesson', ['isla'], date, '16:30', '17:15', 'Music Room', '🎹')
    if (day === TUE) add('Team stand-up', ['dad'], date, '09:30', '10:00')
    if (day === TUE && week % 2 === 0) add('Book club', ['mum'], date, '19:30', '21:30', 'The Old Bakery')
    if (day === WED) add('Swimming', ['theo'], date, '16:30', '17:30', 'Riverside Pool', '🏊')
    if (day === WED) add('Pilates', ['mum'], date, '19:00', '20:00', 'The Studio')
    if (day === THU) add(week % 2 ? 'Recycling' : 'General waste', ['home'], date, null, null, null, week % 2 ? '♻️' : '🗑️')
    if (day === THU) add('Brownies', ['isla'], date, '17:30', '19:00', 'Village Hall')
    if (day === FRI) add('Playgroup', ['poppy'], date, '09:30', '11:00', 'Community Centre')
    if (day === FRI && week % 2) add('Pizza night', ['home'], date, '18:00', '19:30', null, '🍕')
    if (day === SAT) add('Football', ['theo'], date, '10:00', '11:30', 'Memorial Field', '⚽')
    if (day === SAT) add('Ballet', ['isla'], date, '12:15', '13:15', 'St Anne\'s Hall', '🩰')
    if (day === SUN && week % 2 === 0) add('Long run', ['dad'], date, '08:00', '09:30')
  }

  add('School trip', ['isla'], '2026-06-08', '08:30', '10:30', 'Science Museum')
  add('Dentist', ['theo', 'poppy'], '2026-06-09', '15:15', '16:00', 'High Street Dental')
  add('Garden centre', ['mum', 'poppy'], '2026-06-10', '10:30', '11:45', 'Green Lane')
  add('Lunch with Priya', ['dad'], '2026-06-10', '12:45', '13:45', 'The Corner Café')
  add('Dress rehearsal', ['isla'], '2026-06-11', '14:00', '15:30', 'School Hall')
  add('Client review', ['dad'], '2026-06-12', '14:00', '15:30')
  add('Summer fair', ['home'], '2026-06-13', '14:30', '17:00', 'Oakfield School', '🎪')
  add('Barbecue at Grandma\'s', ['home'], '2026-06-14', '13:00', '16:30', 'Grandma\'s house', '🍔')
  add('Camping in the hills', ['home'], '2026-06-19', null, null, null, '⛺', 3)
  add('Sports day', ['isla', 'theo'], '2026-06-25', '13:00', '15:00', 'Oakfield School', '🏅')
  add('Conference', ['mum'], '2026-06-16', null, null, null, null, 2)
  add('Car service', ['dad'], '2026-06-23', '08:30', '09:00', 'Mill Garage')
  add('School concert', ['isla'], '2026-06-30', '18:00', '19:30', 'School Hall', '🎻')
  add('Haircuts', ['isla', 'theo'], '2026-06-06', '15:00', '16:00')

  add('Carol concert', ['isla', 'theo'], '2026-12-17', '18:00', '19:00', 'St Anne\'s Church', '🎶')
  add('Nativity play', ['poppy'], '2026-12-15', '10:00', '11:00', 'Nursery')
  add('Last day of term', ['isla', 'theo'], '2026-12-18', null, null)
  add('Collect the tree', ['dad'], '2026-12-05', '11:00', '12:00', null, '🎄')
  add('Ice skating', ['home'], '2026-12-20', '14:00', '15:30', null, '⛸️')
  add('Christmas dinner', ['home'], '2026-12-25', '14:00', '16:00', null, '🍽️')
  add('Walk with Grandma', ['home'], '2026-12-26', '11:00', '12:30')
  return events
}
export const demoEvents = buildEvents()

export const demoWeather: WeatherSnapshot = {
  current: { condition: 'partlycloudy', temperature: 17 },
  daily: ([
    ['2026-06-10', 'partlycloudy', 21, 12],
    ['2026-06-11', 'sunny', 23, 12],
    ['2026-06-12', 'rainy', 17, 11],
    ['2026-06-13', 'sunny', 22, 11],
    ['2026-06-14', 'sunny', 24, 13],
    ['2026-06-15', 'partlycloudy', 21, 13],
    ['2026-06-16', 'cloudy', 19, 12],
    ['2026-06-17', 'rainy', 16, 10],
  ] as const).map(([date, condition, high, low]) => ({ date, condition, high, low })),
  hourly: Array.from({ length: 14 }, (_, i) => ({
    time: new Date(Date.parse('2026-06-10T07:00:00Z') + i * 3_600_000).toISOString(),
    condition: i < 4 ? 'partlycloudy' as const : i < 10 ? 'sunny' as const : 'cloudy' as const,
    temperature: [16, 17, 18, 19, 20, 20, 21, 21, 21, 20, 19, 18, 16, 15][i]!,
    precipitation: 0,
    precipitation_probability: 5,
  })),
  temperature_unit: '°C',
  updated_at: DEMO_NOW.toISOString(),
}

export const demoStars: StarChart = {
  people: [
    { ...PEOPLE.isla, period: 'week', goal: 10 },
    { ...PEOPLE.theo, period: 'week', goal: 8 },
    { ...PEOPLE.poppy, period: 'week', goal: 5 },
  ],
  counts: {
    isla: { '2026-06-08': 3, '2026-06-09': 2, '2026-06-10': 2 },
    theo: { '2026-06-08': 2, '2026-06-09': 1, '2026-06-10': 1 },
    poppy: { '2026-06-08': 2, '2026-06-09': 2, '2026-06-10': 1 },
  },
}

const tile = (input: Record<string, unknown>) => tileSchema.parse(input)
const reading = (state: string, unit: string | null = null) => ({ state, unit, attributes: {}, stale: false })
export const demoTiles: WallTiles = {
  tiles: [
    tile({ id: 'outside', label: 'Garden', entity_id: 'sensor.garden_temperature', icon: 'thermometer', colour: '#5F94C4', decimals: 1 }),
    tile({ id: 'washing', label: 'Washing', entity_id: 'sensor.washing_machine', icon: 'washing-machine', colour: '#7A8A5E' }),
    tile({ id: 'bins', label: 'Bins', entity_id: 'sensor.bins', icon: '♻️' }),
    tile({ id: 'solar', label: 'Solar', entity_id: 'sensor.solar_energy_today', icon: 'sun', colour: '#C67139', decimals: 1, underline: { entity_id: 'sensor.solar_power', min: 0, max: 4 } }),
  ],
  readings: {
    'sensor.garden_temperature': reading('16.8', '°C'),
    'sensor.washing_machine': reading('Running'),
    'sensor.bins': reading('Tomorrow'),
    'sensor.solar_energy_today': reading('8.6', 'kWh'),
    'sensor.solar_power': reading('2.4', 'kW'),
  },
}

const STAMP = '2026-06-01T09:00:00.000Z'
const layout = (id: string, name: string, landscape: LayoutArrangement, portrait: LayoutArrangement, options: LayoutOptions = {}): CustomLayout =>
  ({ id, name, landscape, portrait, options, photo_feed: null, created_at: STAMP, updated_at: STAMP })

export const demoLayouts: CustomLayout[] = [
  layout('family-board', 'Family board',
    { rows: [{ size: 3, panes: [{ component: 'photo', size: 2 }, { component: 'week', size: 3 }] }, { size: 1, panes: [{ component: 'tiles', size: 1 }] }] },
    { rows: [{ size: 2, panes: [{ component: 'photo', size: 1 }] }, { size: 3, panes: [{ component: 'week', size: 1 }] }, { size: 1, panes: [{ component: 'tiles', size: 1 }] }] },
    { photo: { show_date: true, date_corner: 'bottom-left' } }),
  layout('stars-and-days', 'Stars and days',
    { rows: [{ size: 3, panes: [{ component: 'days', size: 1, grid: { rows: 1, columns: 5, start: 'today' } }] }, { size: 2, panes: [{ component: 'stars', size: 1, star_grid: { rows: 1, columns: 3 } }] }] },
    { rows: [{ size: 3, panes: [{ component: 'days', size: 1, grid: { rows: 2, columns: 2, start: 'today' } }] }, { size: 2, panes: [{ component: 'stars', size: 1, star_grid: { rows: 3, columns: 1 } }] }] },
    { days: { fill_events: true } }),
  layout('hallway', 'Hallway',
    { rows: [{ size: 1, panes: [{ component: 'photo', size: 2 }, { component: 'agenda', size: 1 }] }] },
    { rows: [{ size: 2, panes: [{ component: 'photo', size: 1 }] }, { size: 3, panes: [{ component: 'agenda', size: 1 }] }] },
    { photo: { show_date: true } }),
  layout('photo-clock', 'Photo and clock',
    { rows: [{ size: 1, panes: [{ component: 'photo', size: 1 }] }] },
    { rows: [{ size: 1, panes: [{ component: 'photo', size: 1 }] }] },
    { photo: { show_date: true, time_size: 'xl', show_forecast: true, forecast_corner: 'top-right', show_next_event: true, show_next_location: true, next_event_corner: 'bottom-right' } }),
]

const weekdays: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']
const everyDay: Weekday[] = [...weekdays, 'sat', 'sun']
export const demoSchedules: Schedule[] = [
  {
    id: 'every-day',
    name: 'Every day',
    overrides: [],
    entries: [
      { days: weekdays, from: '06:30', to: '09:00', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 300 }] } },
      { days: weekdays, from: '09:00', to: '16:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 1200 }, { view: 'custom', layout: 'family-board', seconds: 600 }] } },
      { days: ['sat', 'sun'], from: '07:30', to: '16:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 900 }] } },
      { days: everyDay, from: '16:00', to: '22:30', action: { type: 'playlist', steps: [{ view: 'custom', layout: 'family-board', seconds: 600 }] } },
      { days: ['mon', 'tue', 'wed', 'thu', 'sun'], from: '22:30', to: '06:30', action: { type: 'screen_off', wake_on_presence: false } },
      { days: ['fri', 'sat'], from: '22:30', to: '07:30', action: { type: 'screen_off', wake_on_presence: false } },
    ],
  },
  { id: 'holiday', name: 'Holiday', overrides: [], entries: [{ days: everyDay, from: '08:00', to: '22:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 900 }] } }] },
]

/** Where the spec serves a picture of test/demo/photos from. */
export const PHOTO_PATH = '/demo-photos/'
export const demoPhoto = (name: 'lake' | 'forest' | 'dusk'): PhotoInfo => ({
  id: `local:${name}.jpg`,
  url: `${PHOTO_PATH}${name}.jpg`,
  ...(name === 'forest' ? { width: 1600, height: 2000, orientation: 'portrait' as const } : { width: 2560, height: 1440, orientation: 'landscape' as const }),
  taken_at: null,
  provider: 'local',
})
