import { describe, expect, it } from 'vitest'
import type { ConnectionsStatus } from '../../../shared/settings'
import {
  buttonActionLabel,
  bytesLabel,
  commandLabel,
  daysLabel,
  displayNames,
  lengthLabel,
  triggerWhenLabel,
  cachePercent,
  canOfferInstall,
  detectionIsOff,
  detectionLabel,
  displayLink,
  discoveryBlockedReason,
  fallbackDateLabel,
  fullDateTime,
  homeAssistantChip,
  lastSyncLabel,
  mediaCountsLabel,
  listNames,
  mqttChip,
  mqttLinkChip,
  occurrencesLabel,
  photoCount,
  photoSourceLabel,
  providerChip,
  providerDetail,
  transcodingLabel,
  pollLabel,
  relativeTime,
  remotesChip,
  screenLabel,
  shownMonthLabel,
  sourceLabel,
  viewLabel,
  wallPageChip,
} from '../../../app/utils/settings'

// Wed 28 Oct 2026, 09:41 in London (the clocks went back on the 25th, so that is 09:41Z).
const NOW = new Date('2026-10-28T09:41:00Z')
const LONDON = 'Europe/London'

describe('detectionLabel', () => {
  it('says Off when detection is off, whatever it would search', () => {
    expect(detectionLabel(false, ['title', 'description'])).toBe('Off')
    expect(detectionLabel(false, [])).toBe('Off')
  })

  it('names where a name is looked for when it has to start the text', () => {
    expect(detectionLabel(true, ['title', 'description'])).toBe('Title and description')
    expect(detectionLabel(true, ['description', 'title'])).toBe('Title and description')
    expect(detectionLabel(true, ['title'])).toBe('Title only')
    expect(detectionLabel(true, ['description'])).toBe('Description only')
  })

  it('says "Anywhere in" for a name that may be anywhere in the text', () => {
    expect(detectionLabel('anywhere', ['title', 'description'])).toBe('Anywhere in title and description')
    expect(detectionLabel('anywhere', ['title'])).toBe('Anywhere in title')
    expect(detectionLabel('anywhere', ['description'])).toBe('Anywhere in description')
  })

  it('is Off when there is nowhere to look', () => {
    expect(detectionLabel(true, [])).toBe('Off')
  })
})

describe('detectionIsOff', () => {
  it('is true only when the label says Off', () => {
    expect(detectionIsOff({ detect_people: false, detect_in: ['title'] })).toBe(true)
    expect(detectionIsOff({ detect_people: true, detect_in: [] })).toBe(true)
    expect(detectionIsOff({ detect_people: true, detect_in: ['title'] })).toBe(false)
    expect(detectionIsOff({ detect_people: 'anywhere', detect_in: ['description'] })).toBe(false)
  })
})

describe('sourceLabel', () => {
  it('names each source type', () => {
    expect(sourceLabel('ics')).toBe('ICS feed')
    expect(sourceLabel('homeassistant')).toBe('Home Assistant')
  })
})

describe('pollLabel', () => {
  it('uses the biggest whole unit', () => {
    expect(pollLabel(900)).toBe('Every 15 minutes')
    expect(pollLabel(60)).toBe('Every minute')
    expect(pollLabel(3600)).toBe('Every hour')
    expect(pollLabel(7200)).toBe('Every 2 hours')
  })

  it('falls back to seconds when the time is not a whole number of minutes', () => {
    expect(pollLabel(90)).toBe('Every 90 seconds')
    expect(pollLabel(30)).toBe('Every 30 seconds')
    expect(pollLabel(1)).toBe('Every second')
  })
})

describe('relativeTime', () => {
  const ago = (seconds: number) => relativeTime(new Date(NOW.getTime() - seconds * 1000).toISOString(), NOW)

  it('says Just now for under a minute, and for a time a little in the future', () => {
    expect(ago(0)).toBe('Just now')
    expect(ago(59)).toBe('Just now')
    expect(ago(-20)).toBe('Just now')
  })

  it('counts minutes, hours and days, rounding down', () => {
    expect(ago(60)).toBe('1 minute ago')
    expect(ago(120)).toBe('2 minutes ago')
    expect(ago(59 * 60 + 59)).toBe('59 minutes ago')
    expect(ago(3600)).toBe('1 hour ago')
    expect(ago(5 * 3600 + 1800)).toBe('5 hours ago')
    expect(ago(24 * 3600)).toBe('1 day ago')
    expect(ago(3 * 24 * 3600)).toBe('3 days ago')
  })
})

describe('fullDateTime', () => {
  it('is the weekday, date and 24-hour time in the zone given', () => {
    expect(fullDateTime('2026-10-28T09:39:00Z', LONDON)).toBe('Wed 28 Oct 2026, 09:39')
  })

  it('does not use the process time zone (the unit tests run in Auckland)', () => {
    expect(fullDateTime('2026-10-28T23:30:00Z', LONDON)).toBe('Wed 28 Oct 2026, 23:30')
    expect(fullDateTime('2026-10-28T23:30:00Z', 'Pacific/Auckland')).toBe('Thu 29 Oct 2026, 12:30')
  })
})

describe('lastSyncLabel', () => {
  it('says how long ago the last success was', () => {
    expect(lastSyncLabel({ syncing: true, last_success_at: '2026-10-28T09:39:00Z' }, NOW)).toBe('2 minutes ago')
  })

  it('says Never when there has been no success', () => {
    expect(lastSyncLabel({ syncing: true, last_success_at: null }, NOW)).toBe('Never')
  })

  it('says why a source that is never synced has no time', () => {
    expect(lastSyncLabel({ syncing: false, last_success_at: null }, NOW)).toBe('Not synced: this source type has no sync yet')
  })
})

describe('fallbackDateLabel', () => {
  const timed = (start: string) => ({ start, all_day: false, start_date: null })
  const allDay = (date: string) => ({ start: `${date}T00:00:00Z`, all_day: true, start_date: date })

  it('says Today, Tomorrow and Yesterday for an all-day event by its own date', () => {
    expect(fallbackDateLabel(allDay('2026-10-28'), NOW, LONDON)).toBe('Today')
    expect(fallbackDateLabel(allDay('2026-10-29'), NOW, LONDON)).toBe('Tomorrow')
    expect(fallbackDateLabel(allDay('2026-10-27'), NOW, LONDON)).toBe('Yesterday')
  })

  it('writes any other day as weekday, day and month', () => {
    expect(fallbackDateLabel(allDay('2026-10-31'), NOW, LONDON)).toBe('Sat 31 Oct')
    expect(fallbackDateLabel(allDay('2026-11-02'), NOW, LONDON)).toBe('Mon 2 Nov')
    expect(fallbackDateLabel(allDay('2027-01-01'), NOW, LONDON)).toBe('Fri 1 Jan')
  })

  it('puts a timed event on the day it starts in the wall\'s zone', () => {
    // 23:30 UTC on the 28th is already the 29th in Auckland, but still the 28th in London.
    expect(fallbackDateLabel(timed('2026-10-28T23:30:00Z'), NOW, LONDON)).toBe('Today')
    expect(fallbackDateLabel(timed('2026-10-28T23:30:00Z'), NOW, 'Pacific/Auckland')).toBe('Tomorrow')
    expect(fallbackDateLabel(timed('2026-10-31T14:00:00Z'), NOW, LONDON)).toBe('Sat 31 Oct')
  })

  it('judges "today" in the wall\'s zone too, not the process\'s', () => {
    const lateInLondon = new Date('2026-10-28T23:30:00Z')
    expect(fallbackDateLabel(allDay('2026-10-28'), lateInLondon, LONDON)).toBe('Today')
    expect(fallbackDateLabel(allDay('2026-10-28'), lateInLondon, 'Pacific/Auckland')).toBe('Yesterday')
  })
})

describe('occurrencesLabel', () => {
  it('is empty for one occurrence and counts more', () => {
    expect(occurrencesLabel(1)).toBe('')
    expect(occurrencesLabel(2)).toBe('· 2 times')
    expect(occurrencesLabel(4)).toBe('· 4 times')
  })
})

describe('mqttChip', () => {
  const mqtt = (changes: Partial<ConnectionsStatus['mqtt']>): ConnectionsStatus['mqtt'] =>
    ({ configured: true, broker: 'mqtt://mosquitto:1883', discovery: true, connected: 2, total: 2, ...changes })

  it('is Off, quietly, when there is no mqtt block', () => {
    expect(mqttChip(mqtt({ configured: false, broker: null, connected: 0 }))).toEqual({ label: 'Off', tone: 'off', detail: null })
  })

  it('is Connected when every display is', () => {
    expect(mqttChip(mqtt({}))).toEqual({ label: 'Connected', tone: 'ok', detail: null })
  })

  it('counts the displays when only some are connected', () => {
    expect(mqttChip(mqtt({ connected: 1 }))).toEqual({ label: '1 of 2 connected', tone: 'warn', detail: null })
  })

  it('is Disconnected when none are', () => {
    expect(mqttChip(mqtt({ connected: 0 }))).toEqual({ label: 'Disconnected', tone: 'bad', detail: null })
  })
})

describe('homeAssistantChip', () => {
  it('is Not set up without a Home Assistant in the config', () => {
    expect(homeAssistantChip({ configured: false, state: 'off', error: null, checked_at: null })).toEqual({ label: 'Not set up', tone: 'off', detail: null })
  })

  it('is Connected when Home Assistant answered', () => {
    expect(homeAssistantChip({ configured: true, state: 'ok', error: null, checked_at: '2026-10-28T09:40:00Z' })).toEqual({ label: 'Connected', tone: 'ok', detail: null })
  })

  it('is Unreachable with the reason when it did not', () => {
    expect(homeAssistantChip({ configured: true, state: 'error', error: 'Home Assistant refused the token', checked_at: '2026-10-28T09:40:00Z' }))
      .toEqual({ label: 'Unreachable', tone: 'bad', detail: 'Home Assistant refused the token' })
  })
})

describe('mqttLinkChip', () => {
  it('names each state, with a tone, and passes the error on', () => {
    expect(mqttLinkChip('connected', null)).toEqual({ label: 'Connected', tone: 'ok', detail: null })
    expect(mqttLinkChip('connecting', null)).toEqual({ label: 'Connecting', tone: 'warn', detail: null })
    expect(mqttLinkChip('disconnected', 'Connection refused')).toEqual({ label: 'Disconnected', tone: 'bad', detail: 'Connection refused' })
    expect(mqttLinkChip('off', null)).toEqual({ label: 'Off', tone: 'off', detail: null })
  })
})

describe('shownMonthLabel', () => {
  it('says This month while the display follows the calendar', () => {
    expect(shownMonthLabel(null)).toBe('This month')
  })

  it('names a pinned month in British English, whatever the process time zone', () => {
    expect(shownMonthLabel('2026-11')).toBe('November 2026')
    expect(shownMonthLabel('2027-01')).toBe('January 2027')
  })
})

describe('the display state labels', () => {
  it('names the views, the photo sources and the screen', () => {
    expect(viewLabel('agenda')).toBe('Agenda')
    expect(viewLabel('photo')).toBe('Photo frame')
    expect(viewLabel('week_parts')).toBe('Week by part of day')
    expect(photoSourceLabel('google')).toBe('Google Photos')
    expect(photoSourceLabel('immich')).toBe('Immich')
    expect(screenLabel('on')).toBe('On')
    expect(screenLabel('off')).toBe('Off (standby)')
  })

})

describe('wallPageChip', () => {
  it('says whether the wall\'s page is connected', () => {
    expect(wallPageChip(1)).toEqual({ label: 'Connected', tone: 'ok', detail: null })
    expect(wallPageChip(0)).toEqual({ label: 'Not connected', tone: 'bad', detail: null })
  })

  it('counts them if there are several, which is worth noticing', () => {
    expect(wallPageChip(2)).toEqual({ label: '2 connected', tone: 'ok', detail: null })
  })
})

describe('remotesChip', () => {
  it('counts the remotes, and treats none as quiet, not broken', () => {
    expect(remotesChip(0)).toEqual({ label: 'None connected', tone: 'off', detail: null })
    expect(remotesChip(3)).toEqual({ label: '3 connected', tone: 'ok', detail: null })
  })
})

describe('listNames', () => {
  it('reads as a sentence', () => {
    expect(listNames([])).toBe('')
    expect(listNames(['Hallway'])).toBe('Hallway')
    expect(listNames(['Hallway', 'Kitchen'])).toBe('Hallway and Kitchen')
    expect(listNames(['Hallway', 'Kitchen', 'Attic'])).toBe('Hallway, Kitchen and Attic')
  })
})

describe('discoveryBlockedReason', () => {
  const connections = (mqtt: Partial<ConnectionsStatus['mqtt']>): ConnectionsStatus => ({
    mqtt: { configured: true, broker: 'mqtt://mosquitto:1883', discovery: true, connected: 1, total: 1, ...mqtt },
    homeassistant: { configured: false, state: 'off', error: null, checked_at: null },
  })

  it('has no reason before the connections are known, as the server will say if it cannot', () => {
    expect(discoveryBlockedReason(null)).toBeNull()
  })

  it('has none when MQTT and discovery are on, even with the broker down', () => {
    expect(discoveryBlockedReason(connections({}))).toBeNull()
    expect(discoveryBlockedReason(connections({ connected: 0 }))).toBeNull()
  })

  it('says when MQTT is off, which comes before discovery', () => {
    expect(discoveryBlockedReason(connections({ configured: false, broker: null, discovery: false }))).toMatch(/^MQTT is off/)
  })

  it('says when discovery is off', () => {
    expect(discoveryBlockedReason(connections({ discovery: false }))).toMatch(/^Discovery is off/)
  })
})

describe('bytesLabel', () => {
  it.each([
    [0, '0 B'],
    [900, '900 B'],
    [1024, '1 KB'],
    [1536, '1.5 KB'],
    [5 * 1024 * 1024, '5 MB'],
    [250 * 1024 * 1024, '250 MB'],
    [Math.round(1.25 * 1024 ** 3), '1.3 GB'],
    [2 * 1024 ** 3, '2 GB'],
    [1.5 * 1024 ** 4, '1.5 TB'],
    [-5, '0 B'],
  ])('writes %d bytes as %s', (bytes, label) => {
    expect(bytesLabel(bytes)).toBe(label)
  })
})

describe('cachePercent', () => {
  it('is how much of the cap is used, as a whole percentage', () => {
    expect(cachePercent(0, 100)).toBe(0)
    expect(cachePercent(1, 3)).toBe(33)
    expect(cachePercent(50, 100)).toBe(50)
  })

  it('stays within the bar when the cache is over its cap, and a cap of nothing is full', () => {
    expect(cachePercent(250, 100)).toBe(100)
    expect(cachePercent(5, 0)).toBe(100)
  })
})

describe('mediaCountsLabel', () => {
  it('splits by kind and leaves out the kinds with none', () => {
    expect(mediaCountsLabel({ photo: 1240, animation: 3, video: 12 })).toBe('1,240 photos, 3 animations, 12 videos')
    expect(mediaCountsLabel({ photo: 1, animation: 0, video: 1 })).toBe('1 photo, 1 video')
    expect(mediaCountsLabel({ photo: 0, animation: 2, video: 0 })).toBe('2 animations')
    expect(mediaCountsLabel({ photo: 0, animation: 0, video: 0 })).toBe('0 photos')
  })
})

describe('transcodingLabel', () => {
  const current = { id: 'immich:a', kind: 'video' as const, name: 'IMG_1.mov', feed: 'immich', feed_name: 'Immich' }

  it('says what is being made and how many are waiting', () => {
    expect(transcodingLabel({ available: true, waiting: 0, current: null })).toBe('Nothing waiting')
    expect(transcodingLabel({ available: true, waiting: 2, current: null })).toBe('2 waiting')
    expect(transcodingLabel({ available: true, waiting: 0, current })).toBe('Making a clip of IMG_1.mov (Immich)')
    expect(transcodingLabel({ available: true, waiting: 1200, current })).toBe('Making a clip of IMG_1.mov (Immich) · 1,200 waiting')
  })
})

describe('photoCount', () => {
  it('counts photos', () => {
    expect([photoCount(0), photoCount(1), photoCount(2), photoCount(1240)]).toEqual(['0 photos', '1 photo', '2 photos', '1,240 photos'])
  })
})

describe('providerDetail', () => {
  it('gives Immich\'s mode and host', () => {
    expect(providerDetail({ source: 'immich', name: 'Immich', mode: 'albums', where: 'immich.local:2283' })).toBe('Albums · immich.local:2283')
    expect(providerDetail({ source: 'immich', name: 'Immich', mode: 'random', where: 'immich.local' })).toBe('Random from the library · immich.local')
    expect(providerDetail({ source: 'immich', name: 'Immich', mode: 'memories', where: null })).toBe('Memories (on this day)')
  })

  it('gives the folder\'s path', () => {
    expect(providerDetail({ source: 'local', name: 'Local folder', mode: null, where: '/photos' })).toBe('/photos')
  })

  it('names the source of a feed that has a name of its own', () => {
    expect(providerDetail({ source: 'unsplash', name: 'Mountains', mode: null, where: 'mountain lake' })).toBe('Unsplash · mountain lake')
    expect(providerDetail({ source: 'immich', name: 'Holidays', mode: 'albums', where: 'immich.local' })).toBe('Immich · Albums · immich.local')
  })
})

describe('providerChip', () => {
  it('says Working after a listing, Not listed yet before one, and Not working when it never worked', () => {
    expect(providerChip({ last_success_at: '2026-10-28T09:00:00.000Z', last_error: null })).toMatchObject({ label: 'Working', tone: 'ok' })
    expect(providerChip({ last_success_at: null, last_error: null })).toMatchObject({ label: 'Not listed yet', tone: 'warn' })
    expect(providerChip({ last_success_at: null, last_error: 'Immich refused the API key (HTTP 401)' })).toMatchObject({ label: 'Not working', tone: 'bad' })
  })

  it('says Out of reach when it has worked and now fails: its cached photos still show', () => {
    expect(providerChip({ last_success_at: '2026-10-28T09:00:00.000Z', last_error: 'Immich could not be reached (ECONNREFUSED)' })).toMatchObject({ label: 'Out of reach', tone: 'bad' })
  })
})

describe('displayLink', () => {
  it('is the display page of that display on this origin', () => {
    expect(displayLink('https://wall.example.com', 'hallway')).toBe('https://wall.example.com/display?id=hallway')
    expect(displayLink('http://192.168.1.20:3000', 'kitchen')).toBe('http://192.168.1.20:3000/display?id=kitchen')
  })

  it('escapes an id that needs it', () => {
    expect(displayLink('http://localhost:3000', 'a b&c')).toBe('http://localhost:3000/display?id=a%20b%26c')
  })
})

describe('canOfferInstall', () => {
  it('is true over HTTPS', () => {
    expect(canOfferInstall({ protocol: 'https:', hostname: 'wall.home.example' })).toBe(true)
  })

  it('is true on localhost and the loopback addresses, even over HTTP', () => {
    for (const hostname of ['localhost', '127.0.0.1', '[::1]']) {
      expect(canOfferInstall({ protocol: 'http:', hostname })).toBe(true)
    }
  })

  it('is false over plain HTTP to any other host', () => {
    expect(canOfferInstall({ protocol: 'http:', hostname: '192.168.1.20' })).toBe(false)
    expect(canOfferInstall({ protocol: 'http:', hostname: 'wall.local' })).toBe(false)
    expect(canOfferInstall({ protocol: 'http:', hostname: 'localhost.example.com' })).toBe(false)
  })
})

describe('the Setup tab\'s labels', () => {
  it('words a length of time in its largest whole unit', () => {
    expect(lengthLabel(1)).toBe('1 second')
    expect(lengthLabel(90)).toBe('90 seconds')
    expect(lengthLabel(300)).toBe('5 minutes')
    expect(lengthLabel(7200)).toBe('2 hours')
  })

  it('names the usual sets of days, a run of days and a scattering', () => {
    expect(daysLabel(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])).toBe('Every day')
    expect(daysLabel(['mon', 'tue', 'wed', 'thu', 'fri'])).toBe('Weekdays')
    expect(daysLabel(['sat', 'sun'])).toBe('Weekends')
    expect(daysLabel(['mon', 'tue', 'wed', 'thu'])).toBe('Mon to Thu')
    expect(daysLabel(['mon', 'wed', 'fri'])).toBe('Mon, Wed and Fri')
    expect(daysLabel(['tue'])).toBe('Tue')
  })

  it('says what a button gesture does', () => {
    expect(buttonActionLabel('toggle_screen')).toBe('Screen on or off')
    expect(buttonActionLabel('show_wall')).toBe('Show the wall')
    expect(buttonActionLabel('none')).toBe('Nothing')
  })

  it('words what a trigger waits for', () => {
    expect(triggerWhenLabel({ kind: 'state', entity_ids: ['binary_sensor.door'], from: ['off'], to: ['on', 'open'] })).toBe('binary_sensor.door changes from “off” to “on” or “open”')
    expect(triggerWhenLabel({ kind: 'state', entity_ids: ['a.b', 'c.d'], from: null, to: null })).toBe('a.b or c.d changes state')
    expect(triggerWhenLabel({ kind: 'event', event_type: 'doorbell_pressed', event_data: null })).toBe('Event doorbell_pressed')
    expect(triggerWhenLabel({ kind: 'event', event_type: 'bus', event_data: { stop: 12 } })).toBe('Event bus with {"stop":12}')
  })

  it('names displays, or says every display', () => {
    const displays = [{ id: 'hallway', name: 'Hallway' }, { id: 'kitchen', name: 'Kitchen' }]
    expect(displayNames(null, displays)).toBe('Every display')
    expect(displayNames(['hallway', 'kitchen'], displays)).toBe('Hallway and Kitchen')
    expect(displayNames(['attic'], displays)).toBe('attic')
  })

  it('words a trigger\'s commands', () => {
    expect(commandLabel({ type: 'set_camera', camera: 'door', seconds: 60, wake: false }, () => 'Front door')).toBe('Show the camera Front door for 1 minute')
    expect(commandLabel({ type: 'set_camera', camera: null, seconds: 60, wake: true })).toBe('Take the camera down')
    expect(commandLabel({ type: 'set_presence_camera', on: true })).toBe('Switch the presence camera on')
    expect(commandLabel({ type: 'set_presence_camera', on: false })).toBe('Switch the presence camera off')
    expect(commandLabel({ type: 'set_kiosk', mode: 'console' })).toBe('Show a command-line login on the Pi\'s screen')
    expect(commandLabel({ type: 'set_kiosk', mode: 'kiosk' })).toBe('Bring the kiosk back on the Pi\'s screen')
    expect(commandLabel({ type: 'show_wall' })).toBe('Show the wall (switch the monitor back to the Pi)')
    expect(commandLabel({ type: 'reload' })).toBe('Hard reload the wall\'s page')
    expect(commandLabel({ type: 'set_view', view: 'week_parts' })).toBe('Switch to the Week by part of day view')
    expect(commandLabel({ type: 'set_screen', screen: 'on' })).toBe('Turn the screen on')
    expect(commandLabel({ type: 'set_overlay', overlay: null })).toBe('Clear the message')
    expect(commandLabel({ type: 'set_schedule', schedule: 'nights' })).toBe('Run the schedule nights')
    expect(commandLabel({ type: 'set_schedule', schedule: null })).toBe('Run no schedule')
    expect(commandLabel({ type: 'pause_schedule', minutes: null })).toBe('Pause the schedule until its next entry')
    expect(commandLabel({ type: 'pause_schedule', minutes: 30 })).toBe('Pause the schedule for 30 minutes')
    expect(commandLabel({ type: 'resume_schedule' })).toBe('Resume the schedule')
    expect(commandLabel({ type: 'next_step' })).toBe('Move the schedule on to its next step')
    expect(commandLabel({ type: 'set_month', month: '2026-11' })).toBe('Show November 2026')
  })
})
