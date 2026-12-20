import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultDisplayState } from '../../../server/control/commands'
import { createEventBus } from '../../../server/events/bus'
import { startPhotoRotation } from '../../../server/photos/rotation'
import type { PhotoRotation } from '../../../server/photos/rotation'
import type { View } from '../../../shared/display'
import type { LayoutSummary } from '../../../shared/layouts'

// The rotation timers with a real bus and fake timers. The views are a table
// the test changes, announced with `state.updated` as the control service does.

const INTERVAL = 60
const SECOND = 1000

// eslint-disable-next-line @typescript-eslint/no-invalid-void-type
type BeforeTick = (displayId: string) => boolean | void

function setup(views: Record<string, View> = { hallway: 'month', kitchen: 'month' }, intervalSeconds = INTERVAL, beforeTick?: BeforeTick) {
  const bus = createEventBus()
  const emitted: string[] = []
  bus.on('photo.next', ({ displayId }) => emitted.push(displayId))
  const log = { warn: vi.fn(), error: vi.fn() }
  const rotation = startPhotoRotation({
    bus,
    displayIds: Object.keys(views),
    getState: (id) => {
      if (!(id in views)) throw new Error(`Unknown display "${id}"`)
      return { view: views[id]!, layout: null }
    },
    intervalSeconds,
    ...(beforeTick ? { beforeTick } : {}),
    log,
  })
  running.push(rotation)
  /** Moves a display to `view`, announcing it as the control service does. */
  const setView = (id: string, view: View) => {
    views[id] = view
    bus.emit('state.updated', { displayId: id, state: { ...defaultDisplayState(), view } })
  }
  return { bus, emitted, rotation, setView, views, log }
}

const running: PhotoRotation[] = []

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const rotation of running.splice(0)) rotation.stop()
  vi.useRealTimers()
})

describe('the photo rotation', () => {
  it('does nothing while no display is on the photo view', () => {
    const { emitted, rotation } = setup()

    vi.advanceTimersByTime(10 * INTERVAL * SECOND)

    expect(emitted).toEqual([])
    expect(rotation.isRunning('hallway')).toBe(false)
  })

  it('emits photo.next every interval once the display is on the photo view', () => {
    const { emitted, setView } = setup()

    setView('hallway', 'photo')
    vi.advanceTimersByTime(INTERVAL * SECOND - 1)
    expect(emitted).toEqual([])

    vi.advanceTimersByTime(1)
    expect(emitted).toEqual(['hallway'])

    vi.advanceTimersByTime(INTERVAL * SECOND)
    vi.advanceTimersByTime(INTERVAL * SECOND)
    expect(emitted).toEqual(['hallway', 'hallway', 'hallway'])
  })

  it('starts at once for a display that is already on the photo view', () => {
    const { emitted, rotation } = setup({ hallway: 'photo', kitchen: 'agenda' })

    expect(rotation.isRunning('hallway')).toBe(true)
    expect(rotation.isRunning('kitchen')).toBe(false)
    vi.advanceTimersByTime(INTERVAL * SECOND)
    expect(emitted).toEqual(['hallway'])
  })

  it('keeps a timer for each display', () => {
    const { emitted, setView } = setup()

    setView('hallway', 'photo')
    vi.advanceTimersByTime(20 * SECOND)
    setView('kitchen', 'photo')
    vi.advanceTimersByTime(40 * SECOND)
    expect(emitted).toEqual(['hallway'])

    vi.advanceTimersByTime(20 * SECOND)
    expect(emitted).toEqual(['hallway', 'kitchen'])
  })

  it('stops when the display leaves the photo view, and starts afresh when it comes back', () => {
    const { emitted, rotation, setView } = setup()
    setView('hallway', 'photo')
    vi.advanceTimersByTime(50 * SECOND)

    setView('hallway', 'agenda')
    expect(rotation.isRunning('hallway')).toBe(false)
    vi.advanceTimersByTime(10 * INTERVAL * SECOND)
    expect(emitted).toEqual([])

    setView('hallway', 'photo')
    vi.advanceTimersByTime(INTERVAL * SECOND - 1)
    expect(emitted).toEqual([])
    vi.advanceTimersByTime(1)
    expect(emitted).toEqual(['hallway'])
  })

  it('runs on the week and photo view too, and keeps its timer when moving between the two photo views', () => {
    const { emitted, rotation, setView } = setup()
    setView('hallway', 'week_photo')
    expect(rotation.isRunning('hallway')).toBe(true)
    vi.advanceTimersByTime(50 * SECOND)

    setView('hallway', 'photo')
    setView('hallway', 'week_photo')
    vi.advanceTimersByTime(10 * SECOND)
    expect(emitted).toEqual(['hallway'])

    setView('hallway', 'week')
    expect(rotation.isRunning('hallway')).toBe(false)
    vi.advanceTimersByTime(10 * INTERVAL * SECOND)
    expect(emitted).toEqual(['hallway'])
  })

  it('starts at once for a display that is already on the week and photo view', () => {
    const { emitted } = setup({ hallway: 'week_photo' })
    vi.advanceTimersByTime(INTERVAL * SECOND)

    expect(emitted).toEqual(['hallway'])
  })

  it('is not pushed back by other changes to a display on the photo view', () => {
    const { emitted, setView } = setup()
    setView('hallway', 'photo')
    vi.advanceTimersByTime(50 * SECOND)

    setView('hallway', 'photo')
    setView('hallway', 'photo')
    vi.advanceTimersByTime(10 * SECOND)

    expect(emitted).toEqual(['hallway'])
  })

  it('restarts a display\'s timer when a photo.next comes from elsewhere', () => {
    const { bus, emitted } = setup({ hallway: 'photo', kitchen: 'photo' })
    vi.advanceTimersByTime(50 * SECOND)

    // The photo_next command: emitted at once, and the next change is a whole interval away.
    bus.emit('photo.next', { displayId: 'hallway' })
    expect(emitted).toEqual(['hallway'])
    vi.advanceTimersByTime(10 * SECOND)
    // The other display was not restarted.
    expect(emitted).toEqual(['hallway', 'kitchen'])

    vi.advanceTimersByTime(40 * SECOND)
    expect(emitted).toEqual(['hallway', 'kitchen'])
    vi.advanceTimersByTime(10 * SECOND)
    expect(emitted).toEqual(['hallway', 'kitchen', 'hallway'])
  })

  it('starts no timer for a photo.next on a display that is not on the photo view', () => {
    const { bus, emitted, rotation } = setup()

    bus.emit('photo.next', { displayId: 'hallway' })
    vi.advanceTimersByTime(10 * INTERVAL * SECOND)

    expect(rotation.isRunning('hallway')).toBe(false)
    expect(emitted).toEqual(['hallway'])
  })

  it('ignores a display that is not in the config', () => {
    const { bus, emitted, rotation } = setup()

    bus.emit('state.updated', { displayId: 'attic', state: { ...defaultDisplayState(), view: 'photo' } })
    bus.emit('photo.next', { displayId: 'attic' })
    vi.advanceTimersByTime(10 * INTERVAL * SECOND)

    expect(rotation.isRunning('attic')).toBe(false)
    expect(emitted).toEqual(['attic'])
  })

  it('uses the interval it is given', () => {
    const { emitted } = setup({ hallway: 'photo' }, 5)

    vi.advanceTimersByTime(12 * SECOND)

    expect(emitted).toEqual(['hallway', 'hallway'])
  })

  it('stops everything, and hears the bus no more', () => {
    const { bus, emitted, rotation, setView } = setup({ hallway: 'photo', kitchen: 'month' })

    rotation.stop()
    setView('kitchen', 'photo')
    bus.emit('photo.next', { displayId: 'hallway' })
    vi.advanceTimersByTime(10 * INTERVAL * SECOND)

    expect(emitted).toEqual(['hallway'])
    expect(rotation.isRunning('hallway')).toBe(false)
    expect(rotation.isRunning('kitchen')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('logs a state it cannot read and does not run for that display', () => {
    const { bus, log, rotation, views } = setup({ hallway: 'photo' })
    delete views.hallway

    bus.emit('photo.next', { displayId: 'hallway' })

    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('could not read the state'))
    expect(rotation.isRunning('hallway')).toBe(false)
  })
})

describe('setIntervalSeconds', () => {
  it('restarts a running timer with a whole new interval from now', () => {
    const { emitted, setView, rotation } = setup()
    setView('hallway', 'photo')
    vi.advanceTimersByTime(50 * SECOND)

    rotation.setIntervalSeconds(30)
    vi.advanceTimersByTime(30 * SECOND - 1)
    expect(emitted).toEqual([])
    vi.advanceTimersByTime(1)
    expect(emitted).toEqual(['hallway'])

    // And the one after that is 30 seconds on, too.
    vi.advanceTimersByTime(30 * SECOND)
    expect(emitted).toEqual(['hallway', 'hallway'])
  })

  it('can lengthen the interval, pushing the next photo back', () => {
    const { emitted, setView, rotation } = setup()
    setView('hallway', 'photo')
    vi.advanceTimersByTime(50 * SECOND)

    rotation.setIntervalSeconds(120)
    vi.advanceTimersByTime(119 * SECOND)
    expect(emitted).toEqual([])
    vi.advanceTimersByTime(SECOND)
    expect(emitted).toEqual(['hallway'])
  })

  it('applies to timers started later, and leaves displays off the photo view without one', () => {
    const { emitted, setView, rotation } = setup()

    rotation.setIntervalSeconds(10)
    expect(rotation.isRunning('hallway')).toBe(false)
    setView('hallway', 'photo')
    vi.advanceTimersByTime(10 * SECOND)

    expect(emitted).toEqual(['hallway'])
    expect(rotation.isRunning('kitchen')).toBe(false)
  })

  it('restarts every running display', () => {
    const { emitted, setView, rotation } = setup()
    setView('hallway', 'photo')
    setView('kitchen', 'photo')
    vi.advanceTimersByTime(40 * SECOND)

    rotation.setIntervalSeconds(20)
    vi.advanceTimersByTime(20 * SECOND)

    expect(emitted.sort()).toEqual(['hallway', 'kitchen'])
  })

  it('does not start timers once stopped', () => {
    const { rotation, setView } = setup()
    setView('hallway', 'photo')
    rotation.stop()

    rotation.setIntervalSeconds(10)

    expect(vi.getTimerCount()).toBe(0)
  })
})

// PR 5.17: a custom layout with a photo pane keeps the photos moving.
describe('the photo rotation with custom layouts', () => {
  const withPhoto: LayoutSummary = { id: 'board', name: 'Board', components: ['month', 'photo'] }
  const withoutPhoto: LayoutSummary = { id: 'plain', name: 'Plain', components: ['week', 'agenda'] }

  function setupLayouts(library: LayoutSummary[], state: { view: View, layout: string | null }) {
    const bus = createEventBus()
    const emitted: string[] = []
    bus.on('photo.next', ({ displayId }) => emitted.push(displayId))
    const current = { ...state }
    const rotation = startPhotoRotation({
      bus,
      displayIds: ['hallway'],
      getState: () => ({ ...current }),
      layouts: () => library,
      intervalSeconds: INTERVAL,
      log: { warn: vi.fn(), error: vi.fn() },
    })
    running.push(rotation)
    const show = (view: View, layout: string | null) => {
      Object.assign(current, { view, layout })
      bus.emit('state.updated', { displayId: 'hallway', state: { ...defaultDisplayState(), view, layout } })
    }
    /** The library changes as the layouts service announces it. */
    const replace = (next: LayoutSummary[]) => {
      library.splice(0, library.length, ...next)
      bus.emit('layouts.updated', { layouts: [] })
    }
    return { emitted, rotation, show, replace }
  }

  it('runs while a custom layout with a photo pane is up', () => {
    const { emitted, rotation, show } = setupLayouts([withPhoto, withoutPhoto], { view: 'month', layout: null })

    show('custom', 'board')
    expect(rotation.isRunning('hallway')).toBe(true)
    vi.advanceTimersByTime(INTERVAL * SECOND)
    expect(emitted).toEqual(['hallway'])
  })

  it('does not run for a custom layout without a photo pane, or one that is not in the library', () => {
    const { rotation, show } = setupLayouts([withPhoto, withoutPhoto], { view: 'month', layout: null })

    show('custom', 'plain')
    expect(rotation.isRunning('hallway')).toBe(false)
    show('custom', 'deleted')
    expect(rotation.isRunning('hallway')).toBe(false)
  })

  it('starts at once when the display is already on such a layout', () => {
    const { rotation } = setupLayouts([withPhoto], { view: 'custom', layout: 'board' })

    expect(rotation.isRunning('hallway')).toBe(true)
  })

  it('stops when the display moves to a layout with no photo pane, and keeps going between two that have one', () => {
    const second: LayoutSummary = { id: 'slides', name: 'Slides', components: ['photo'] }
    const { rotation, show } = setupLayouts([withPhoto, withoutPhoto, second], { view: 'month', layout: null })

    show('custom', 'board')
    vi.advanceTimersByTime(30 * SECOND)
    show('custom', 'slides')
    expect(vi.getTimerCount()).toBe(1)
    show('custom', 'plain')
    expect(rotation.isRunning('hallway')).toBe(false)
  })

  it('looks again when a layout gains a photo pane, and when it loses it', () => {
    const library = [{ ...withoutPhoto }]
    const { rotation, replace } = setupLayouts(library, { view: 'custom', layout: 'plain' })
    expect(rotation.isRunning('hallway')).toBe(false)

    replace([{ ...withoutPhoto, components: ['week', 'photo'] }])
    expect(rotation.isRunning('hallway')).toBe(true)

    replace([{ ...withoutPhoto }])
    expect(rotation.isRunning('hallway')).toBe(false)
  })

  it('does not restart a running timer when the layouts change but the photo pane stays', () => {
    const { emitted, replace } = setupLayouts([withPhoto], { view: 'custom', layout: 'board' })
    vi.advanceTimersByTime(40 * SECOND)

    replace([{ ...withPhoto, name: 'Renamed' }])
    vi.advanceTimersByTime(20 * SECOND)

    expect(emitted).toEqual(['hallway'])
  })

  it('stops when the layout on show is deleted', () => {
    const { rotation, replace } = setupLayouts([withPhoto], { view: 'custom', layout: 'board' })

    replace([])

    expect(rotation.isRunning('hallway')).toBe(false)
  })
})

describe('holding a display on a video', () => {
  it('moves the next photo back to the length of the video', () => {
    const { emitted, rotation } = setup({ hallway: 'photo', kitchen: 'photo' })
    vi.advanceTimersByTime(30 * SECOND)

    // The video is 100 s long: the timer is re-armed from now, not from when it started.
    rotation.hold('hallway', 100 * SECOND)
    vi.advanceTimersByTime(100 * SECOND - 1)
    // The kitchen was not held, and has moved on twice meanwhile.
    expect(emitted.filter(id => id === 'hallway')).toEqual([])
    expect(emitted.filter(id => id === 'kitchen')).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(emitted.filter(id => id === 'hallway')).toEqual(['hallway'])
  })

  it('goes back to the normal interval after the held photo', () => {
    const { emitted, rotation } = setup({ hallway: 'photo' })
    rotation.hold('hallway', 100 * SECOND)
    vi.advanceTimersByTime(100 * SECOND)
    expect(emitted).toEqual(['hallway'])

    vi.advanceTimersByTime(INTERVAL * SECOND - 1)
    expect(emitted).toEqual(['hallway'])
    vi.advanceTimersByTime(1)
    expect(emitted).toEqual(['hallway', 'hallway'])
  })

  it('never shortens the interval: a short video waits for the interval', () => {
    const { emitted, rotation } = setup({ hallway: 'photo' })
    vi.advanceTimersByTime(10 * SECOND)

    rotation.hold('hallway', 5 * SECOND)
    // A whole interval from now, as a new photo would have.
    vi.advanceTimersByTime(INTERVAL * SECOND - 1)
    expect(emitted).toEqual([])
    vi.advanceTimersByTime(1)
    expect(emitted).toEqual(['hallway'])
  })

  it('does nothing for a display with no timer running', () => {
    const { emitted, rotation } = setup({ hallway: 'agenda' })

    rotation.hold('hallway', 100 * SECOND)
    rotation.hold('attic', 100 * SECOND)

    expect(rotation.isRunning('hallway')).toBe(false)
    vi.advanceTimersByTime(200 * SECOND)
    expect(emitted).toEqual([])
  })

  it('is replaced by a skip, which starts a normal interval', () => {
    const { bus, emitted, rotation } = setup({ hallway: 'photo' })
    rotation.hold('hallway', 300 * SECOND)

    bus.emit('photo.next', { displayId: 'hallway' })
    emitted.length = 0
    vi.advanceTimersByTime(INTERVAL * SECOND)

    expect(emitted).toEqual(['hallway'])
  })
})

describe('beforeTick', () => {
  it('is called for a display just before its timer emits photo.next, and only then', () => {
    const order: string[] = []
    const beforeTick = vi.fn((displayId: string) => order.push(`tick ${displayId}`))
    const { bus, setView, emitted } = setup({ hallway: 'month', kitchen: 'month' }, INTERVAL, beforeTick)
    bus.on('photo.next', ({ displayId }) => order.push(`next ${displayId}`))
    setView('hallway', 'photo')

    vi.advanceTimersByTime(INTERVAL * SECOND - 1)
    expect(beforeTick).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)

    expect(beforeTick.mock.calls).toEqual([['hallway']])
    expect(order).toEqual(['tick hallway', 'next hallway'])
    expect(emitted).toEqual(['hallway'])

    vi.advanceTimersByTime(INTERVAL * SECOND)
    expect(beforeTick).toHaveBeenCalledTimes(2)
  })

  it('keeps the wall as it is when it returns false: no photo.next, and a whole interval before the next tick', () => {
    const beforeTick = vi.fn<BeforeTick>(() => false)
    const { bus, setView, emitted, rotation } = setup({ hallway: 'month' }, INTERVAL, beforeTick)
    const nexts = vi.fn()
    bus.on('photo.next', nexts)
    setView('hallway', 'photo')

    vi.advanceTimersByTime(INTERVAL * SECOND)
    expect(beforeTick).toHaveBeenCalledTimes(1)
    expect(emitted).toEqual([])
    expect(rotation.isRunning('hallway')).toBe(true)

    vi.advanceTimersByTime(INTERVAL * SECOND - 1)
    expect(beforeTick).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(beforeTick).toHaveBeenCalledTimes(2)
    // Once it says so, the next tick goes out as usual.
    beforeTick.mockReturnValue(undefined)
    vi.advanceTimersByTime(INTERVAL * SECOND)
    expect(emitted).toEqual(['hallway'])
    expect(nexts).toHaveBeenCalledTimes(1)
  })

  it('does not arm the timer again for a display that left the photo view while it said false', () => {
    const views: Record<string, View> = { hallway: 'photo' }
    const { rotation } = setup(views, INTERVAL, () => {
      views.hallway = 'month'
      return false
    })

    vi.advanceTimersByTime(INTERVAL * SECOND)

    expect(rotation.isRunning('hallway')).toBe(false)
  })

  it('is not called for a photo.next from anywhere else', () => {
    const beforeTick = vi.fn()
    const { bus, setView, emitted } = setup({ hallway: 'month' }, INTERVAL, beforeTick)
    setView('hallway', 'photo')

    bus.emit('photo.next', { displayId: 'hallway' })
    vi.advanceTimersByTime(INTERVAL * SECOND - 1)

    expect(emitted).toEqual(['hallway'])
    expect(beforeTick).not.toHaveBeenCalled()
  })

  it('is not called for a display that is not on a photo view', () => {
    const beforeTick = vi.fn()
    setup({ hallway: 'month' }, INTERVAL, beforeTick)

    vi.advanceTimersByTime(10 * INTERVAL * SECOND)

    expect(beforeTick).not.toHaveBeenCalled()
  })

  it('logs a throw and still emits photo.next and carries on', () => {
    const beforeTick = vi.fn(() => { throw new Error('database is locked') })
    const { setView, emitted, log } = setup({ hallway: 'month' }, INTERVAL, beforeTick)
    setView('hallway', 'photo')

    vi.advanceTimersByTime(2 * INTERVAL * SECOND)

    expect(emitted).toEqual(['hallway', 'hallway'])
    expect(log.error).toHaveBeenCalledWith('[photos] hallway: could not move the shared photos on: database is locked')
  })

  it('follows the display ids: a display added on a photo view starts its timer, one removed loses it', () => {
    const { emitted, rotation, views } = setup({ hallway: 'photo' })
    expect(rotation.isRunning('hallway')).toBe(true)

    views.kitchen = 'photo'
    rotation.setDisplayIds(['kitchen'])

    expect(rotation.isRunning('hallway')).toBe(false)
    expect(rotation.isRunning('kitchen')).toBe(true)
    vi.advanceTimersByTime(INTERVAL * SECOND)
    expect(emitted).toEqual(['kitchen'])
  })

  it('ignores a display that is no longer in the config', () => {
    const { bus, rotation, setView } = setup({ hallway: 'month' })
    rotation.setDisplayIds([])

    setView('hallway', 'photo')
    bus.emit('photo.next', { displayId: 'hallway' })

    expect(rotation.isRunning('hallway')).toBe(false)
  })
})
