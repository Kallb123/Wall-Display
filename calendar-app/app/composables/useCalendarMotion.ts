import { dateSlide } from '../utils/calendarMotion'
import type { DateBox, DateSlide } from '../utils/calendarMotion'

/** How long the dates take to slide, an event to move to its new place, and one to come or go (ms). */
const SLIDE_MS = 900
const MOVE_MS = 500
const ENTER_MS = 450
const LEAVE_MS = 300
/** A view that has only just appeared is still being told what to show (a pinned month, this week's events), which is not a change anyone made. */
const SETTLE_MS = 1000
const EASE = 'cubic-bezier(0.4, 0, 0.2, 1)'
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

interface Place { x: number, y: number, width: number, height: number }

/** An element as it was drawn before a change. */
interface Drawn {
  place: Place
  /** What `place` is measured from. */
  offsetParent: Element | null
  /** Its ancestors up to the view's root, nearest first: a removed row may have taken its list with it. */
  ancestors: HTMLElement[]
}

interface Snapshot {
  events: Map<HTMLElement, Drawn>
  texts: Map<HTMLElement, Drawn & { text: string, copy: HTMLElement }>
  regions: Map<HTMLElement, { dates: DateBox[], copy: HTMLElement }>
}

/** A slide that is running in a region. */
interface Slide { x: number, y: number, startTime: number }

interface Sliding { slides: Slide[], ghosts: Set<HTMLElement> }

export interface CalendarMotionSource {
  events: unknown
  month: string
  weekOf: string
  daysFrom?: string
  now: Date
  mediaPlays?: boolean
}

/**
 * Animates what changes in a calendar view: events that are added, removed or
 * moved, and the dates themselves when the view starts from another one. The
 * views stay plain templates that draw what is; they only mark up:
 *
 * - `data-motion="event"` on each event (and on rows that come and go beside
 *   them, such as "+2 more"). A new one fades in, a removed one fades out and
 *   one that has moved glides there. The element must be keyed by its event. The
 *   week's hours have it too, as they move when the all-day strip above grows.
 * - `data-motion="text"` on a heading that names the dates. It cross-fades when
 *   its text changes.
 * - `data-motion-dates="x"` (or `"y"`) on the element that holds the dates, each
 *   marked `data-date`. When the first date changes, its children slide along
 *   that axis as a copy of the old ones slides out ahead of them (`dateSlide`).
 *
 * It takes a snapshot just before Vue patches the view and compares after, by
 * element, so it needs nothing from the layout engines. The comparison waits
 * for the next frame, after `useWrapFit` has settled the rows' heights and still
 * before anything is painted. Everything is measured with `offsetLeft` and the
 * like, which are the stage's own px whatever it is scaled or turned by, and
 * which a running animation does not affect. Slides are additive, so one that
 * starts while another is running carries on from where that has got to.
 *
 * Nothing moves with `prefers-reduced-motion`, while the screen is off, or in the
 * first second of a view.
 */
export function useCalendarMotion(root: Ref<HTMLElement | null>, props: CalendarMotionSource) {
  const sliding = new Map<HTMLElement, Sliding>()
  let snapshot: Snapshot | null = null
  let frame = 0
  let mountedAt = Infinity
  onMounted(() => { mountedAt = now() })

  // The minute is there for what the clock changes: an event that is over leaves the agenda, and midnight.
  const changes = () => [props.events, props.month, props.weekOf, props.daysFrom, Math.floor(props.now.getTime() / 60_000)]

  const mayMove = () => props.mediaPlays !== false
    && typeof root.value?.animate === 'function'
    && now() - mountedAt >= SETTLE_MS
    && document.visibilityState === 'visible'
    && !window.matchMedia(REDUCED_MOTION).matches

  // Before the patch. A change that comes before the last one was compared is part of the same move, so the first snapshot stands.
  watch(changes, () => {
    if (!snapshot && root.value && mayMove()) snapshot = take(root.value)
  }, { flush: 'pre' })

  watch(changes, async () => {
    if (!snapshot || frame) return
    // After every `updated` hook, so this frame callback is behind the one that fits the titles.
    await nextTick()
    if (!snapshot || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const before = snapshot
      snapshot = null
      if (before && root.value && mayMove()) play(root.value, before)
    })
  }, { flush: 'post' })

  onBeforeUnmount(() => {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    snapshot = null
  })

  function play(view: HTMLElement, before: Snapshot) {
    const slid = slideRegions(view, before.regions)
    moveEvents(view, before.events, slid)
    changeTexts(view, before.texts)
  }

  /** Slides the regions whose dates have moved on, and returns them. */
  function slideRegions(view: HTMLElement, regions: Snapshot['regions']): HTMLElement[] {
    const slid: HTMLElement[] = []
    for (const [region, { dates, copy }] of regions) {
      if (!view.contains(region)) continue
      const axis = region.dataset.motionDates === 'x' ? 'x' : 'y'
      const slide = dateSlide(dates, datesIn(region), { width: region.offsetWidth, height: region.offsetHeight, gap: gapOf(region, axis), axis })
      if (slide) {
        slideDates(region, copy, slide)
        slid.push(region)
      } else if (sliding.has(region)) {
        carryChildren(region)
      }
    }
    return slid
  }

  /** Slides a region's new dates in as a copy of its old ones goes out. */
  function slideDates(region: HTMLElement, copy: HTMLElement, { x, y, clip }: DateSlide) {
    const state = sliding.get(region) ?? { slides: [], ghosts: new Set() }
    sliding.set(region, state)
    const slide: Slide = { x, y, startTime: now() }

    placeGhost(copy, { x: 0, y: 0, width: region.offsetWidth, height: region.offsetHeight })
    copy.style.clipPath = `inset(${clip.top}px ${clip.right}px ${clip.bottom}px ${clip.left}px)`
    region.append(copy)
    // The old dates may still have been arriving, and older ones leaving: they all go on doing so, and leave by this slide as well.
    for (const running of state.slides) travel(copy, running, 'in')
    state.ghosts.add(copy)
    for (const ghost of state.ghosts) {
      const leaving = travel(ghost, slide, 'out')
      if (ghost === copy) whenDone(leaving, () => {
        copy.remove()
        state.ghosts.delete(copy)
        state.slides = state.slides.filter(running => running !== slide)
        if (state.slides.length) return
        region.style.overflow = ''
        sliding.delete(region)
      })
    }

    state.slides.push(slide)
    region.style.overflow = 'clip'
    carryChildren(region)
  }

  /** Puts the running slides on each of a region's children, some of which may be new since a slide began. */
  function carryChildren(region: HTMLElement) {
    for (const child of region.children) {
      if (!(child instanceof HTMLElement) || child.dataset.motionGhost !== undefined) continue
      for (const animation of child.getAnimations()) if (animation.id === 'date-slide') animation.cancel()
      for (const slide of sliding.get(region)!.slides) travel(child, slide, 'in')
    }
  }
}

const now = () => Number(document.timeline?.currentTime ?? 0)

/** One element's part in a slide: arriving at its place, or leaving it. */
function travel(element: HTMLElement, slide: Slide, way: 'in' | 'out'): Animation {
  const rest = { translate: '0px 0px' }
  const animation = element.animate(
    way === 'in' ? [{ translate: `${-slide.x}px ${-slide.y}px` }, rest] : [rest, { translate: `${slide.x}px ${slide.y}px` }],
    { id: 'date-slide', duration: SLIDE_MS, easing: EASE, composite: 'add', fill: way === 'in' ? 'backwards' : 'both' },
  )
  animation.startTime = slide.startTime
  return animation
}

function fadeIn(element: HTMLElement) {
  // No last keyframe: it ends at whatever the element's own opacity is, which is less for an event that is over.
  element.animate([{ opacity: 0, scale: '0.92', offset: 0 }], { id: 'calendar-change', duration: ENTER_MS, easing: EASE })
}

/** Glides, fades out and fades in the events that moved, went and came. What is in a region that `slid` goes with it. */
function moveEvents(view: HTMLElement, events: Snapshot['events'], slid: readonly HTMLElement[]) {
  const travels = (element: HTMLElement) => slid.some(region => region.contains(element))
  for (const [element, was] of events) {
    if (view.contains(element)) {
      if (!travels(element)) move(element, was)
    } else if (!was.ancestors.some(ancestor => slid.includes(ancestor))) {
      leave(element, was)
    }
  }
  for (const element of marked(view, 'event')) {
    if (!events.has(element) && !travels(element)) fadeIn(element)
  }
}

/** Cross-fades the headings whose text changed. */
function changeTexts(view: HTMLElement, texts: Snapshot['texts']) {
  for (const [element, was] of texts) {
    if (!view.contains(element) || element.textContent === was.text) continue
    leave(was.copy, was, '1')
    element.animate([{ opacity: 0, offset: 0 }], { id: 'calendar-change', duration: ENTER_MS, easing: EASE })
  }
}

/** Glides an event from where it was. */
function move(element: HTMLElement, was: Drawn) {
  if (element.offsetParent !== was.offsetParent) return
  const x = was.place.x - element.offsetLeft
  const y = was.place.y - element.offsetTop
  if (x || y) element.animate([{ translate: `${x}px ${y}px` }, { translate: '0px 0px' }], { id: 'calendar-change', duration: MOVE_MS, easing: EASE, composite: 'add' })
}

/** Puts something that has gone back where it was, to fade out. */
function leave(element: HTMLElement, was: Drawn, scale = '0.92') {
  const host = was.ancestors.find(ancestor => ancestor.isConnected)
  if (!host || !was.offsetParent?.isConnected) return
  const ghost = ghostOf(element)
  placeGhost(ghost, was.place)
  host.append(ghost)
  whenDone(ghost.animate([{ opacity: 0, scale, offset: 1 }], { id: 'calendar-change', duration: LEAVE_MS, easing: EASE, fill: 'forwards' }), () => ghost.remove())
}

/** Runs `done` when an animation ends, or is cancelled with its element. */
function whenDone(animation: Animation, done: () => void) {
  animation.finished.then(done, done)
}

/** A copy that is only a picture: nothing finds it as an event, a date or a box to fit. */
function ghostOf(element: HTMLElement): HTMLElement {
  const copy = element.cloneNode(true) as HTMLElement
  for (const old of copy.querySelectorAll('[data-motion-ghost]')) old.remove()
  for (const part of [copy, ...copy.querySelectorAll<HTMLElement>('*')]) {
    for (const name of ['id', 'data-testid', 'data-date', 'data-motion', 'data-motion-dates', 'data-wrap-box', 'data-wrap-item']) part.removeAttribute(name)
  }
  copy.dataset.motionGhost = ''
  copy.setAttribute('aria-hidden', 'true')
  return copy
}

function placeGhost(ghost: HTMLElement, { x, y, width, height }: Place) {
  Object.assign(ghost.style, {
    position: 'absolute',
    boxSizing: 'border-box',
    inset: 'auto',
    left: `${x}px`,
    top: `${y}px`,
    width: `${width}px`,
    height: `${height}px`,
    maxHeight: 'none',
    margin: '0',
    gridArea: 'auto',
    pointerEvents: 'none',
  })
}

const marked = (view: HTMLElement, kind: 'event' | 'text') => view.querySelectorAll<HTMLElement>(`[data-motion="${kind}"]`)

function drawn(element: HTMLElement, view: HTMLElement): Drawn {
  const ancestors: HTMLElement[] = []
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    ancestors.push(parent)
    if (parent === view) break
  }
  return {
    place: { x: element.offsetLeft, y: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight },
    offsetParent: element.offsetParent,
    ancestors,
  }
}

function take(view: HTMLElement): Snapshot {
  const regions = [view, ...view.querySelectorAll<HTMLElement>('[data-motion-dates]')].filter(element => element.dataset.motionDates !== undefined)
  return {
    events: new Map([...marked(view, 'event')].map(element => [element, drawn(element, view)])),
    texts: new Map([...marked(view, 'text')].map(element => [element, { ...drawn(element, view), text: element.textContent ?? '', copy: ghostOf(element) }])),
    regions: new Map(regions.map(region => [region, { dates: datesIn(region), copy: regionCopy(region) }])),
  }
}

/** A region's copy. On a subgrid the tracks are the parent's, which a copy out of the flow has lost, so they are written out. */
function regionCopy(region: HTMLElement): HTMLElement {
  const copy = ghostOf(region)
  const style = getComputedStyle(region)
  if (region.parentElement && style.gridTemplateRows.startsWith('subgrid')) {
    const parent = getComputedStyle(region.parentElement)
    const tracks = (all: string, start: string) => all.split(' ').slice(Number(start) - 1).join(' ')
    copy.style.gridTemplateColumns = tracks(parent.gridTemplateColumns, style.gridColumnStart)
    copy.style.gridTemplateRows = tracks(parent.gridTemplateRows, style.gridRowStart)
    copy.style.columnGap = parent.columnGap
    copy.style.rowGap = parent.rowGap
  }
  return copy
}

/** The gap between a region's dates along an axis. A subgrid's is its parent's. */
function gapOf(region: HTMLElement, axis: 'x' | 'y'): number {
  const own = getComputedStyle(region)
  const style = region.parentElement && own.gridTemplateRows.startsWith('subgrid') ? getComputedStyle(region.parentElement) : own
  return Number.parseFloat(axis === 'x' ? style.columnGap : style.rowGap) || 0
}

/** Each date in a region and where it is, in the order drawn. The first element with a date is its tile; anything inside may repeat it. */
function datesIn(region: HTMLElement): DateBox[] {
  const boxes = new Map<string, DateBox>()
  for (const element of region.querySelectorAll<HTMLElement>('[data-date]')) {
    const date = element.dataset.date!
    if (boxes.has(date)) continue
    let x = 0
    let y = 0
    for (let at: HTMLElement | null = element; at && at !== region; at = at.offsetParent as HTMLElement | null) {
      x += at.offsetLeft
      y += at.offsetTop
    }
    boxes.set(date, { date, x, y, width: element.offsetWidth, height: element.offsetHeight })
  }
  return [...boxes.values()]
}
