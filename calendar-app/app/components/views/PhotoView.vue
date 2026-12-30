<script setup lang="ts">
import { Camera, Droplet, ImageOff } from 'lucide-vue-next'
import { coversBox, photoResponseSchema } from '../../../shared/photos'
import type { MediaKind, PhotoInfo } from '../../../shared/photos'
import { DEFAULT_PANE_OPTIONS, PHOTO_FRAME_OPTIONS } from '../../../shared/layouts'
import { eventLocation } from '../../../shared/location'
import { currentWeather, dayForecast, formatRain, formatTemperature, weatherLabel, windOf } from '../../../shared/weather'
import { bleeds } from '~/utils/bleed'
import { browserStorage } from '~/utils/displayCache'
import { KEPT_PHOTO_DEFAULT_SECONDS, keepPhoto, keptPhotosAfter, loadKeptPhotos } from '~/utils/keptPhotos'
import { formatFullDate, formatLongDate, formatTime } from '~/utils/format'
import { isFilled } from '~/utils/eventFill'
import { eventLabel } from '~/utils/eventLabel'
import { driftSeconds, photoDrift } from '~/utils/motion'
import { nextEvent } from '~/utils/nextEvent'
import { clipRect } from '~/utils/photoClip'
import { joinedEdges, overlaySizeStyle, photoPills } from '~/utils/photoOverlay'
import type { PillEdge } from '~/utils/photoOverlay'
import { weatherIcon } from '~/utils/weather'
import type { Corner } from '~/utils/burnIn'
import type { ViewProps } from '../../utils/views'

// The photo frame (architecture §4.1, §5): one photo fullscreen at a time, and
// a small pill in a corner with the clock, the weather and the next event. The server owns the rotation: it sends `photo.next` (counted by the
// socket and handed down as `photoNext`) when it is time, and this view then
// asks `GET /api/photos/next` for the photo to show. The image is already
// rendered on the server, so it is only drawn with `cover`. The request says
// the shape of the box this view fills (`orientation`, and `width` and `height`,
// which are the pane's own and not the stage's). A photo close to the box's
// shape (`coversBox`: a 4:3 phone photo in a 16:9 box) comes as the plain photo,
// which `cover` crops a little at two edges, so no strip of blurred backdrop is
// left at the edges. One of another shape (a portrait photo in a landscape box)
// comes fitted whole over its backdrop (PR 5.11). A change of orientation
// fetches again at once, since the photo on show is the wrong shape for the new
// box; so does a change of size that turns the photo on show from close to not
// close, or the other way, since it is then the wrong kind of file.
//
// Two <img> layers are stacked. The next photo is loaded and `decode()`d off
// screen first, so the Pi never decodes in the middle of a fade, then it is put
// on the hidden layer and faded in over the old one, which stays solid beneath
// it until the fade is done (two half-transparent photos would show the
// background through). A photo that fails, or an answer of "none", leaves what
// is on show alone; with nothing on show there is a calm message and the view
// tries again now and then. A photo is shown whatever the special days say, and
// the pill has its own dark glass colours, so it reads on any photo and takes
// nothing from the theme or a palette. The pill starts top left and, unless the
// display has turned burn-in shifting off, the page walks it round the four
// corners (`photoCorner`, PR 5.3) so no corner is lit for ever. It takes a top
// corner while the overlay banner, at the bottom centre, is showing, so the two
// never meet.
//
// With `motion` on (the display's setting, while the screen is on and not dimmed
// for the night, `motionRuns`) each photo drifts slowly while it is on show: a
// few percent of scale and about one percent of pan, over the whole interval
// (`driftSeconds`, from the interval the server answers with), zooming in on
// one photo and out on the next and leaning a different way each time. It is a
// CSS animation of `transform` alone, so the browser does it off the main
// thread and there is no layout work per frame. The photo beneath a crossfade
// keeps its own drift until the fade is over, so nothing snaps back to rest. When
// `motion` goes off while a photo is on show (the screen went off or was dimmed)
// the animation is paused where it is, and carries on when it comes back. A
// photo that was shown with motion off has no drift, so the drift of one that is
// on show when motion turns on begins then, from rest, and runs the length of an
// interval as ever. Only the layers move: the pill is a sibling and never does,
// so nothing moves under the text, and with `prefers-reduced-motion` there is
// no drift at all. Burn-in shifting moves the stage as a whole, so the two add.
//
// As a pane of the week and photo view (`pane`, PR 5.14, mock 4k) it fills the
// box it is given, which is a part of the stage, and the pill is the compact
// one from the mock, 48 px in from the pane's corner. The next event is left
// off, as the week beside it already shows it. Fetching is the same: the pane's
// own shape, not the stage's, decides which rendition is asked for and whether
// the photo covers it.
//
// As a pane of a custom layout its overlays are the layout's to choose
// (`paneOptions`, PR 5.21): the time, the weather and a date, each of which can
// be left off, and the corner the time (with the weather) and the date each
// sit in, or `auto` for the walking corner. Overlays in the same corner share a
// pill (`photoPills`); with all of them off there is no pill at all. A chosen
// bottom corner moves to the top while the overlay banner shows, as the walking
// one does. Each overlay also has a size, XXS to XXL (issue 185), drawn as a
// CSS zoom on just that overlay (`overlaySizeStyle`), so the pill grows or
// shrinks round it and is measured as drawn. The pills are on
// dark glass, or on the theme's tile colour with its text colours when the
// layout says so (`overlay_style`), so they can match the Tiles pane's cards.
// The full-screen frame and the week and photo view use the defaults: the time
// and the weather in the walking corner, on glass, and no date and no forecast.
// The full-screen frame adds the next event under them (`PHOTO_FRAME_OPTIONS`).
//
// A layout shows the next event only when it asks for it (`show_next_event`, issue
// 244), whether the photo is a pane or fills the stage, with a corner and a size
// of its own, and with or without the clock. `show_next_location` adds where the
// event is, in a quieter line under its title, when it has a location worth
// showing (`eventLocation`). With no event to come, a pill that would hold only
// that is left out.
//
// The time's digits can be animated as they change (`time_animation`: fade, slide,
// roll or flip) and its colon can blink (`blink_colon`), both off unless the layout
// asks for them (`AnimatedTime.vue`). Neither waits for the display's ambient
// `motion`, since the layout asked for them by name, but like a clip they stop
// while playback is suspended (below): the digits then change at once and the
// colon stays lit.
//
// A layout can also turn on today's forecast (`show_forecast`, off unless asked
// for, with a corner of its own): a row of four columns in a pill, under the
// time's line and the date where they share its corner, one for each part of the
// day (morning, noon, afternoon, evening: `dayForecast`, from the hourly
// forecast the server polls). A column holds the part's name in small muted
// type, the condition's icon, the expected temperature and the rain, a drop
// with the chance of rain in per cent, or, where there is no chance to give, one
// word for how hard it rains in the wettest hour (`rainIntensity`: Dry, Light,
// Moderate, Heavy, Torrential); a dry part's rain is dimmed. Parts that are over are
// left out, so the row shrinks through the day, and once the evening is over it
// shows tomorrow's parts under a small "Tomorrow" heading. With no hourly
// forecast there is nothing to show, and a pill that would hold only that is
// left out, as one with only the weather and no weather is.
//
// A layout can also show the day the photo on show was taken (`show_photo_date`,
// off unless asked for, with a corner of its own), as "14 July 2019" in the
// display's time zone, after a small camera so it is not taken for today's
// date when the two share a pill. It changes with the photo. A photo whose
// source does not know when it was taken (Unsplash, or a file with no EXIF
// date) has nothing to show, and a pill that would hold only that is left out.
//
// A photo from a source that asks for it to be credited (Unsplash's terms)
// carries a `credit`, such as "Photo by Jane Doe on Unsplash". It is drawn as a short
// line of small, quiet type in the bottom right corner of the box, a few pixels
// in from the edge: lower than a pill's inset, so a pill sitting in that corner
// is never touched. It is plain text with a shadow rather than glass, so it
// asks little of the photo, and it is left out while the overlay banner is
// showing. It has no corner of its own to walk, which burn-in does not need: it
// moves with the stage's orbit, and it changes with every photo (it is gone
// between two photos that have none). It fades with the photo it belongs to.
//
// Pills in the two corners of one edge (say the time and date bottom left and
// the forecast bottom right) that sit close, or overlap, would leave only a
// sliver of photo between them. The view measures each pill's layout size (not
// its scaled one: the stage is `transform`ed) with a ResizeObserver, and when the
// gap between the two is under `PILL_JOIN_GAP` (`joinedEdges`) draws one glass
// bar from the left pill's outer edge to the right one's, as tall as the taller
// of the two, and makes both pills clear and as tall as the bar, their content
// centred, so they read as one pill. The pills stay where they are and keep
// their burn-in walking: joining is only how it looks. The bar fades like a pill.
// Without a ResizeObserver (tests) nothing is measured and nothing is joined.
//
// A video or an animation (PR 4.7, docs/photo-video-plan.md §4) is shown as a
// poster with a silent clip over it. The server answers (to `media=1`, which this
// view always sends) with `kind`, `video_url` and `loop` as well as `url`, which
// for such an item is the poster, an image drawn exactly as a photo is. The poster
// goes on the <img> layer as ever and the clip is a <video> in a `.clip` box of
// its own, the same box as the layer with the same opacity, fade and stacking, so
// it fades in and out with its layer and sits just above its own poster. The
// <video> is sized to where the poster shows the picture (`clipRect`: the whole
// layer for a poster close to the box's shape, otherwise the fitted or cropped
// picture inside the stage-shaped composite), so the poster beneath and the
// first frame of the clip agree to the pixel and the hand-over is not seen. A
// <video> that has no frame yet paints nothing, so the poster shows through until
// the clip can play. The clip is made off screen like the photo is: a muted,
// inline <video> with `preload` set is given its `src` and waited for until it
// `canplaythrough`, ten seconds at most (`CLIP_READY_MS`), after
// which the poster is shown anyway and the clip starts when it can. A clip that
// errors is let go of and its item is shown as the poster alone. A newer request
// (a skip) abandons a clip still being prepared at once.
//
// Decoding is the Pi's dearest work, so only one clip is ever playing: the
// outgoing layer's clip is paused as the fade begins and let go of (its `src`
// removed and `load()` called, so the decoder is freed) when the fade ends, and
// the new clip begins at the moment the fade ends. The first item, with nothing
// beneath it, starts at once. A video plays once and holds its last frame; an
// animation, and a short video if the settings say so, `loop`s. If the server
// hands out the same item again (a pool of one) and its clip has ended, it is
// played again from the start. Ambient motion is never applied to a video or an
// animation (they move already), and only the photos drift.
//
// Offline (docs/schedules-plan.md §4.2, PR P.7): each still the server hands
// out is kept once it is on show (`keepPhoto`, the last 40 per display, and
// the display's service worker keeps their files). When asking the server
// fails, the view shows the next kept photo of the box's shape instead
// (`keptPhotosAfter`; one whose file can't be had is passed over) and, with
// no `photo.next` to wait for, asks again itself after the server's last
// interval. As soon as the server answers again it is back in charge, and its
// own timer runs the frame. Videos and animations are not kept.
//
// Playback is suspended, and every clip let go of so no decoder runs for nobody,
// while the screen is off or dimmed to nothing (`mediaPlays`, from the page), the
// page is hidden, or the device asks for reduced motion. When it comes back the
// clip on top plays again from its start. With reduced motion an item is not even
// prepared: the poster is all there is, as it is for an answer with no `kind`.
//
// A pane on the stage's edge is given a `bleed` while burn-in shifting is on:
// the photo is drawn that far past the sides on the edge, so the strip the
// shift uncovers there is photo and not the theme's ground (utils/bleed.ts).
// Only the photo reaches out: the pills and the empty message keep to the box,
// and the box is still what the photo is asked for at. The view no longer clips
// to its box then; the pane it is in clips to the box and the bleed.
// A boolean prop that is left out is false to Vue, but a clip plays when `mediaPlays` is left out (utils/views.ts), so it is given no default instead.
const props = withDefaults(defineProps<ViewProps>(), { mediaPlays: undefined })

/** The length of the crossfade. */
const FADE_MS = 1500
/** The longest to wait for a clip to be able to play through before showing its poster and letting it start when it can. */
const CLIP_READY_MS = 10_000
/** How long to wait before asking again when there is nothing on show. */
const RETRY_MS = 15_000
/** The longest to wait for the server: the wall must not hang on one bad request. */
const REQUEST_TIMEOUT_MS = 20_000

/** Two layers; the url is what each is showing (null for nothing). */
const layers = ref<[string | null, string | null]>([null, null])
/** The layer on top and fully shown, or null before the first photo. */
const top = ref<0 | 1 | null>(null)
/** The layer being faded out beneath it, or null once the fade is over. */
const under = ref<0 | 1 | null>(null)

/** What is known of the clip on a layer, for the template: the clip itself is a <video> kept in `clipElements`, as the DOM is not reactive. */
interface ClipState {
  /** The poster's url, which is unique to the item, so a layer given another item gets a new box. */
  key: string
  kind: MediaKind
  /** The size of the original, to place the clip over the poster. */
  width: number
  height: number
}
const clips = ref<[ClipState | null, ClipState | null]>([null, null])
const clipElements: [HTMLVideoElement | null, HTMLVideoElement | null] = [null, null]
/** Where each clip's file is, kept to give it back when it has been let go of. */
const clipSources = new WeakMap<HTMLVideoElement, string>()
/** Called by a new request to abandon the clips still being prepared. */
const abandoners = new Set<() => void>()

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'
const reducedQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(REDUCED_MOTION) : null
const reducedMotion = ref(reducedQuery?.matches === true)
const pageHidden = ref(typeof document !== 'undefined' && document.visibilityState === 'hidden')
/** Whether clips may not play now: the page says so, or it is hidden, or the device wants less motion. */
const suspended = computed(() => props.mediaPlays === false || pageHidden.value || reducedMotion.value)

let latest = 0
let inflight = 0
let disposed = false
let fading: Promise<void> = Promise.resolve()
let retry: ReturnType<typeof setTimeout> | undefined
/** While the server is out of reach, when to move on to the next kept photo. */
let offlineTimer: ReturnType<typeof setTimeout> | undefined
const storage = browserStorage()
let fadeTimer: ReturnType<typeof setTimeout> | undefined
/** The decoded image of the photo on show, held so the browser keeps it decoded. */
const held = new Set<HTMLImageElement>()

/**
 * How a layer's photo drifts, or null for still. `name` picks one of two
 * identical sets of keyframes: a layer given a new photo is given the other,
 * and a changed animation name restarts the animation from its beginning.
 */
interface LayerDrift {
  from: string
  to: string
  seconds: number
  name: 'a' | 'b'
}
const drifts = ref<[LayerDrift | null, LayerDrift | null]>([null, null])
/** The keyframes each layer used last, to give it the other next. */
const lastName: ['a' | 'b', 'a' | 'b'] = ['b', 'b']
/** The photos given a drift so far: it picks the drift (`photoDrift`), so successive photos differ. */
let drifted = 0
/** The server's photo interval, as of its latest answer. Not known until the first. */
let intervalSeconds: number | undefined

/** What the two layers have, with `layer` given `value`. */
function withLayer<T>(pair: readonly [T, T], layer: 0 | 1, value: T): [T, T] {
  return layer === 0 ? [value, pair[1]] : [pair[0], value]
}

function setDrift(layer: 0 | 1, drift: LayerDrift | null) {
  drifts.value = withLayer(drifts.value, layer, drift)
}

/** Gives `layer` a drift for the photo now on it. */
function startDrift(layer: 0 | 1) {
  const name = lastName[layer] === 'a' ? 'b' : 'a'
  lastName[layer] = name
  setDrift(layer, { ...photoDrift(drifted++), seconds: driftSeconds(intervalSeconds), name })
}

/** The style of a layer's drift: its two ends and its length for the keyframes, and paused while motion is off. Nothing at all for a layer with no drift, so a wall with motion off is drawn exactly as before. */
function driftStyle(layer: 0 | 1) {
  const drift = drifts.value[layer]
  if (!drift) return undefined
  return {
    '--drift-from': drift.from,
    '--drift-to': drift.to,
    '--drift-seconds': `${drift.seconds}s`,
    ...(props.motion ? {} : { animationPlayState: 'paused' }),
  }
}

/** Whether this item has a clip to play over its poster, here and now. */
function moves(photo: PhotoInfo): boolean {
  return (photo.kind === 'video' || photo.kind === 'animation') && typeof photo.video_url === 'string' && !reducedMotion.value
}

/** Lets go of a clip: stops it and gives its decoder back. Safe to do twice. */
function release(video: HTMLVideoElement | null) {
  if (!video) return
  video.pause()
  video.removeAttribute('src')
  video.load()
}

/** Starts a clip playing, ignoring the browser's refusal (the poster stays). */
function play(video: HTMLVideoElement) {
  try {
    void Promise.resolve(video.play()).catch(() => {})
  } catch {
    // Nothing to do: the poster is on show.
  }
}

/** Starts the clip on `layer` from the beginning, giving it its file again if it was let go of. Nothing while suspended. */
function startClip(layer: 0 | 1) {
  const video = clipElements[layer]
  if (!video || suspended.value) return
  const source = clipSources.get(video)
  if (video.getAttribute('src') === null && source) video.src = source
  play(video)
}

/**
 * Makes the clip of `photo` off screen. It resolves with the element once it
 * can play through, or at `CLIP_READY_MS` anyway, or with null if it failed or
 * was abandoned (then it has been let go of). While playback is suspended the
 * element is made without a file, and is ready at once: it is given its file
 * when playback comes back.
 */
function prepareClip(photo: PhotoInfo): { ready: Promise<HTMLVideoElement | null>, abandon: () => void } {
  const source = photo.video_url!
  const video = document.createElement('video')
  video.muted = true
  video.defaultMuted = true
  video.setAttribute('muted', '')
  video.playsInline = true
  video.setAttribute('playsinline', '')
  video.setAttribute('disablepictureinpicture', '')
  video.preload = 'auto'
  video.loop = photo.loop === true
  video.setAttribute('data-testid', 'photo-video')
  clipSources.set(video, source)
  // One that fails while it is on show leaves the poster in its place. One let go of has no file and so no error to hear.
  video.addEventListener('error', () => {
    if (video.getAttribute('src') !== null) release(video)
  })
  if (suspended.value) return { ready: Promise.resolve(video), abandon: () => {} }
  let finish: (clip: HTMLVideoElement | null) => void = () => {}
  let done = false
  const ready = new Promise<HTMLVideoElement | null>((resolve) => {
    const timer = setTimeout(() => finish(video), CLIP_READY_MS)
    finish = (clip) => {
      if (done) return
      done = true
      clearTimeout(timer)
      abandoners.delete(abandon)
      video.removeEventListener('canplaythrough', onReady)
      video.removeEventListener('error', onError)
      resolve(clip)
    }
    const onReady = () => finish(video)
    const onError = () => {
      release(video)
      finish(null)
    }
    video.addEventListener('canplaythrough', onReady)
    video.addEventListener('error', onError)
  })
  function abandon() {
    if (done) return
    release(video)
    finish(null)
  }
  abandoners.add(abandon)
  video.src = source
  return { ready, abandon }
}

/** Puts a clip's element in its box once the box is in the DOM. */
function mountClip(layer: 0 | 1, element: unknown) {
  const video = clipElements[layer]
  if (element instanceof HTMLElement && video && video.parentElement !== element) element.appendChild(video)
}

/** The size of the box to ask for: whole pixels, at least 1 and at most 99999, which the server accepts. */
function boxOf() {
  const clamp = (value: number) => Math.min(99_999, Math.max(1, Math.round(value) || 1))
  return { width: clamp(props.stage.width), height: clamp(props.stage.height) }
}

/** Whether the photo, asked for with `box`, is the wrong kind of file for the box as it is now. */
function stale(photo: PhotoInfo, box: { width: number, height: number }): boolean {
  return coversBox(photo, boxOf()) !== coversBox(photo, box)
}

/** What the photo on show was asked for: its info and the box it was asked for, to tell when a new size makes it the wrong kind of file. */
let shownFor: { photo: PhotoInfo, box: { width: number, height: number } } | null = null

/** The credit of the photo on show, if its source asks for one. It changes with the photo. */
const credit = ref<string | null>(null)
/** When the photo on show was taken, if its source knows. It changes with the photo. */
const takenAt = ref<Date | null>(null)

const shownUrl = computed(() => top.value === null ? null : layers.value[top.value])

/** Loads and decodes `url` off screen. Resolves false if it can't be had. */
async function preload(url: string): Promise<HTMLImageElement | null> {
  const image = new Image()
  image.src = url
  try {
    await image.decode()
    return image
  } catch {
    return null
  }
}

/** Whether the answer to request `id` is still wanted: no newer one has been made, and the view is still there. */
const isCurrent = (id: number) => id === latest && !disposed

/** The decoded poster of `photo` and its clip, if it has one to play here. Null when the poster can't be had or request `id` is out of date. */
async function load(photo: PhotoInfo, id: number): Promise<{ image: HTMLImageElement, clip: HTMLVideoElement | null } | null> {
  // The clip is made while the poster loads, so the two are ready together.
  const preparing = moves(photo) ? prepareClip(photo) : null
  const image = await preload(photo.url)
  if (!image || !isCurrent(id)) {
    preparing?.abandon()
    return null
  }
  const clip = preparing ? await preparing.ready : null
  if (isCurrent(id)) return { image, clip }
  release(clip)
  return null
}

/** The time `photo` was taken, if its source knows it and it is one. */
function takenTime(photo: PhotoInfo): Date | null {
  const taken = photo.taken_at ? new Date(photo.taken_at) : null
  return taken && !Number.isNaN(taken.getTime()) ? taken : null
}

/** Puts `photo` and its clip on `layer`, with its drift. */
function fill(layer: 0 | 1, photo: PhotoInfo, clip: HTMLVideoElement | null) {
  layers.value = withLayer(layers.value, layer, photo.url)
  clipElements[layer] = clip
  clips.value = withLayer(clips.value, layer, clip ? { key: photo.url, kind: photo.kind as MediaKind, width: photo.width, height: photo.height } : null)
  // A clip never drifts: it moves already.
  if (props.motion && !clip) startDrift(layer)
  // Playback may have been suspended while it was being prepared.
  if (clip && suspended.value) release(clip)
}

/** Lets go of a layer's picture, and with it its drift and its clip. */
function empty(layer: 0 | 1) {
  setDrift(layer, null)
  layers.value = withLayer(layers.value, layer, null)
  release(clipElements[layer])
  clipElements[layer] = null
  clips.value = withLayer(clips.value, layer, null)
}

/** Puts `photo` on the hidden layer and fades it in, if request `id` is still the latest by then. */
async function show(photo: PhotoInfo, id: number) {
  const loaded = await load(photo, id)
  if (!loaded) return
  const { image, clip } = loaded
  // A fade still under way finishes first, so a quick run of skips shows each change as a fade.
  await fading
  if (!isCurrent(id)) {
    release(clip)
    return
  }

  const previous = top.value
  const target = previous === 0 ? 1 : 0
  // The outgoing clip stops as the fade starts; it is let go of when the fade ends.
  if (previous !== null) clipElements[previous]?.pause()
  fill(target, photo, clip)
  under.value = previous
  top.value = target
  credit.value = photo.credit ?? null
  takenAt.value = takenTime(photo)
  held.clear()
  held.add(image)
  // The first photo has nothing beneath it to protect, so a skip straight after it need not wait.
  if (previous === null) {
    startClip(target)
    return
  }
  fading = new Promise<void>((resolve) => {
    fadeTimer = setTimeout(() => {
      under.value = null
      // Out of sight now.
      empty(previous)
      startClip(target)
      resolve()
    }, FADE_MS)
  })
}

function scheduleRetry() {
  clearTimeout(retry)
  if (disposed || top.value !== null) return
  retry = setTimeout(() => void fetchNext(), RETRY_MS)
}

/** The server handed out the item on show again (a pool of one): a clip that has played to its end plays again. */
function replay(layer: 0 | 1) {
  const video = clipElements[layer]
  if (!video || !video.ended || suspended.value) return
  video.currentTime = 0
  play(video)
}

/** What a photo is asked for with: the box, and which way up it is. */
interface Asked {
  display: string
  orientation: 'landscape' | 'portrait'
  box: { width: number, height: number }
}

/** The server's answer: a photo, null for none, or undefined when it is out of reach or busy. */
async function ask({ display, orientation, box }: Asked): Promise<PhotoInfo | null | undefined> {
  try {
    const answer = photoResponseSchema.parse(await $fetch('/api/photos/next', { query: { display, orientation, ...box, media: 1 }, timeout: REQUEST_TIMEOUT_MS }))
    intervalSeconds = answer.interval_seconds
    return answer.photo
  } catch {
    return undefined
  }
}

/** Shows the photo the server gave for request `id`, and keeps it for when the server is away. */
async function showAnswer(photo: PhotoInfo, asked: Asked, id: number) {
  // The only photo there is, or the same again: no use fading to itself.
  if (photo.url !== shownUrl.value) await show(photo, id)
  else if (top.value !== null) replay(top.value)
  if (!isCurrent(id) || photo.url !== shownUrl.value) return
  const { display, orientation, box } = asked
  shownFor = { photo, box }
  keepPhoto(storage, display, { orientation, photo }, intervalSeconds)
  // The pane may have been resized while this was being asked for or shown.
  if (stale(photo, box)) void fetchNext()
}

/** Goes on without the server: a kept photo takes its turn, or what is on show stays. */
async function goOnOffline({ display, orientation }: Asked, id: number) {
  await showKept(display, orientation, id)
  // No `photo.next` comes while the server is away, so the view moves on by itself.
  if (isCurrent(id) && top.value !== null) offlineTimer = setTimeout(() => void fetchNext(), offlineSeconds(display) * 1000)
}

/** Asks the server for the display's next photo and shows it. A newer request makes an older answer void. */
async function fetchNext() {
  const display = props.displayId
  if (!display || disposed) return
  clearTimeout(retry)
  const asked: Asked = { display, orientation: props.stage.orientation, box: boxOf() }
  const id = ++latest
  // A clip still being prepared for an older request will never be shown.
  for (const abandon of [...abandoners]) abandon()
  inflight++
  try {
    const photo = await ask(asked)
    if (!isCurrent(id)) return
    clearTimeout(offlineTimer)
    offlineTimer = undefined
    if (photo === undefined) await goOnOffline(asked, id)
    else if (photo) await showAnswer(photo, asked, id)
    if (isCurrent(id)) scheduleRetry()
  } finally {
    inflight--
  }
}

/** Shows the next kept photo of this shape that can still be had, if there is one. */
async function showKept(display: string, orientation: 'landscape' | 'portrait', id: number) {
  for (const photo of keptPhotosAfter(loadKeptPhotos(storage, display).photos, orientation, shownUrl.value)) {
    await show(photo, id)
    if (!isCurrent(id) || shownUrl.value === photo.url) return
  }
}

/** How long a kept photo stays up: the server's interval, as last heard. */
function offlineSeconds(display: string): number {
  return intervalSeconds ?? loadKeptPhotos(storage, display).interval_seconds ?? KEPT_PHOTO_DEFAULT_SECONDS
}

onMounted(() => void fetchNext())

onBeforeUnmount(() => {
  disposed = true
  clearTimeout(retry)
  clearTimeout(offlineTimer)
  clearTimeout(fadeTimer)
  held.clear()
  for (const abandon of [...abandoners]) abandon()
  for (const layer of [0, 1] as const) {
    release(clipElements[layer])
    clipElements[layer] = null
  }
})

function onVisibility() {
  pageHidden.value = document.visibilityState === 'hidden'
}
function onReducedMotion(event: { matches: boolean }) {
  reducedMotion.value = event.matches
}
onMounted(() => {
  document.addEventListener('visibilitychange', onVisibility)
  reducedQuery?.addEventListener?.('change', onReducedMotion)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  reducedQuery?.removeEventListener?.('change', onReducedMotion)
})

// Suspended: every clip is let go of, so no decoder runs while nobody can see. Back again: the clip on top, if its fade is over, plays from its start; one beneath stays let go of and goes with its fade.
watch(suspended, (now) => {
  if (now) {
    release(clipElements[0])
    release(clipElements[1])
    return
  }
  if (top.value !== null && under.value === null) startClip(top.value)
})

watch(() => props.displayId, () => void fetchNext())
// The photo on show was rendered for the other shape. Asking bumps `latest`, so an answer to the old question is dropped.
watch(() => [props.stage.orientation, props.stage.width, props.stage.height] as const, ([orientation], [before]) => {
  if (orientation !== before) {
    void fetchNext()
    return
  }
  // A new size matters only if the photo on show is now close to the box where it wasn't, or the reverse: it was sent as the plain photo or as a composite accordingly.
  // With nothing on show yet, the answer to a fetch in flight is checked when it arrives.
  if (shownFor && stale(shownFor.photo, shownFor.box)) void fetchNext()
})
watch(() => props.photoNext, (next, before) => {
  if ((next ?? 0) > (before ?? 0)) void fetchNext()
})
// A reconnect is the chance to recover from a start with the server out of reach. A photo on show needs nothing.
watch(() => props.socketOpens, () => {
  if (top.value === null && inflight === 0) void fetchNext()
})

// Motion coming on with a photo on show that has no drift (it was shown while the screen was off or dimmed, or before the settings arrived): it begins now, from rest.
watch(() => props.motion, (on) => {
  if (on && top.value !== null && drifts.value[top.value] === null && clips.value[top.value] === null) startDrift(top.value)
})

const options = computed(() => props.paneOptions ?? (props.pane ? DEFAULT_PANE_OPTIONS : PHOTO_FRAME_OPTIONS))

/** The bleed as the layers' offsets, or nothing at all for a frame that keeps to its box. */
const bleedStyle = computed(() => {
  const bleed = props.bleed
  if (!bleeds(bleed)) return undefined
  return {
    '--photo-bleed-top': `${bleed.top}px`,
    '--photo-bleed-right': `${bleed.right}px`,
    '--photo-bleed-bottom': `${bleed.bottom}px`,
    '--photo-bleed-left': `${bleed.left}px`,
  }
})

/** Where a layer's clip lies in the layer, as the <video>'s CSS variables: over where the poster shows the picture (`clipRect`). The layer is the box and the bleed around it. */
function clipStyle(layer: 0 | 1) {
  const clip = clips.value[layer]
  if (!clip) return undefined
  const box = boxOf()
  const bleed = bleeds(props.bleed) ? props.bleed : { top: 0, right: 0, bottom: 0, left: 0 }
  const size = { width: box.width + bleed.left + bleed.right, height: box.height + bleed.top + bleed.bottom }
  const rect = clipRect({ width: clip.width, height: clip.height }, box, props.stage.orientation, size)
  // Four decimals of a per cent is far finer than a pixel, and keeps rounding noise out of the style.
  const percent = (value: number) => `${Math.round(value * 10_000) / 10_000}%`
  return {
    '--clip-left': percent(rect.left),
    '--clip-top': percent(rect.top),
    '--clip-width': percent(rect.width),
    '--clip-height': percent(rect.height),
  }
}

const time = computed(() => formatTime(props.now, props.timezone))
const date = computed(() => formatLongDate(props.now, props.timezone))

const weatherNow = computed(() => {
  if (!options.value.show_weather) return null
  const current = currentWeather(props.weather, props.now)
  if (!current) return null
  const icon = weatherIcon(current.condition)
  const temperature = current.temperature === null ? null : formatTemperature(current.temperature)
  return icon || temperature ? { icon, temperature, label: weatherLabel(current.condition) } : null
})

/** Today's forecast by part of the day, or null when it is off or there is nothing to show. */
const forecast = computed(() => options.value.show_forecast ? dayForecast(props.weather, props.now, props.timezone) : null)

/** The forecast's columns, with what each shows already formatted. */
const forecastParts = computed(() => (forecast.value?.parts ?? []).map(part => ({
  id: part.id,
  label: part.label,
  icon: weatherIcon(part.condition),
  temperature: part.temperature === null ? null : formatTemperature(part.temperature),
  rain: formatRain(part),
  wind: windOf(props.weather, part.wind_speed),
  // Nothing to carry: no chance, or no rain either.
  dry: part.precipitation_probability === 0 || (part.precipitation_probability === null && part.wettest_hour === 0),
})))

/** The day the photo on show was taken, or null when it is off or not known. */
const photoDate = computed(() => options.value.show_photo_date && takenAt.value ? formatFullDate(takenAt.value, props.timezone) : null)

/** The next event, or null when it is off or there is none to come. */
const upcoming = computed(() => options.value.show_next_event ? nextEvent(props.events, props.now, props.timezone) : null)
/** Where the next event is, or null when the layout doesn't ask for it or there is nothing worth showing. */
const upcomingLocation = computed(() => options.value.show_next_location ? eventLocation(upcoming.value?.event.location) : null)

/** The pills to draw, each in its corner. One with only the weather, and no weather to show, or only a forecast, a photo date or a next event with nothing to show, is left out. */
const pills = computed(() => photoPills(options.value, props.photoCorner ?? 'top-left', props.overlayShowing ?? false)
  .map(pill => ({ ...pill, time: pill.time && (options.value.show_time || weatherNow.value !== null), forecast: pill.forecast && forecast.value !== null, photoDate: pill.photoDate && photoDate.value !== null, nextEvent: pill.nextEvent && upcoming.value !== null }))
  .filter(pill => pill.time || pill.date || pill.forecast || pill.photoDate || pill.nextEvent))

/** What a pill measures in layout pixels: its width, and the height its content wants (without any height given to join it to its neighbour). */
interface PillSize {
  width: number
  height: number
}

const root = ref<HTMLElement | null>(null)
/** The pane's width and each pill's size by corner, as last measured. */
const paneWidth = ref(0)
const sizes = ref<Partial<Record<Corner, PillSize>>>({})
let observer: ResizeObserver | undefined

/** The pills now in the DOM, not counting any that are fading out. */
function pillElements(): HTMLElement[] {
  return Array.from(root.value?.querySelectorAll<HTMLElement>('.pill[data-corner]') ?? []).filter(element => !element.classList.contains('pill-move-leave-active'))
}

/** Measures the pane and the pills. Layout sizes: the stage is scaled with a transform, so `getBoundingClientRect` would be wrong. */
function measure() {
  const section = root.value
  if (!section) return
  paneWidth.value = section.clientWidth
  const next: Partial<Record<Corner, PillSize>> = {}
  for (const element of pillElements()) {
    const corner = element.dataset.corner as Corner
    const body = element.firstElementChild as HTMLElement | null
    const style = getComputedStyle(element)
    const padding = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
    // The body's height is what the content wants; the pill's own may have been stretched to join its neighbour.
    next[corner] = { width: element.offsetWidth, height: (body ? body.offsetHeight : element.offsetHeight) + (body ? padding : 0) }
  }
  const before = sizes.value
  const same = paneWidth.value === lastPane && Object.keys(next).length === Object.keys(before).length
    && (Object.keys(next) as Corner[]).every(corner => before[corner]?.width === next[corner]?.width && before[corner]?.height === next[corner]?.height)
  lastPane = paneWidth.value
  if (!same) sizes.value = next
}
let lastPane = -1

/** Watches the pane and the pills that are there now, and measures. */
function observe() {
  if (typeof ResizeObserver === 'undefined') return
  observer ??= new ResizeObserver(() => measure())
  observer.disconnect()
  if (root.value) observer.observe(root.value)
  for (const element of pillElements()) observer.observe(element)
  measure()
}

onMounted(() => void nextTick(observe))
onBeforeUnmount(() => {
  observer?.disconnect()
  observer = undefined
})
// A pill that is new, gone or different holds other things, so measure again once the DOM has it.
watch(pills, () => void nextTick(observe), { flush: 'post' })
// The pills' padding and inset change with `pane`.
watch(() => props.pane, () => void nextTick(observe), { flush: 'post' })

/** How far in from the pane's edge the pills sit: as in the CSS for `.pill` and `.pill.compact`. */
const inset = computed(() => props.pane ? 48 : 64)

/** The edges drawn as one bar, each with the height of the taller pill. */
const bridges = computed(() => {
  const measured = pills.value.flatMap(pill => sizes.value[pill.corner] ? [{ corner: pill.corner, width: sizes.value[pill.corner]!.width }] : [])
  if (paneWidth.value <= 0) return []
  return joinedEdges(measured, paneWidth.value, inset.value).map((edge: PillEdge) => ({
    edge,
    height: Math.max(sizes.value[`${edge}-left`]?.height ?? 0, sizes.value[`${edge}-right`]?.height ?? 0),
  }))
})

/** The height both pills of a joined edge are given, or undefined for a pill on its own. */
function joinedHeight(corner: Corner): number | undefined {
  return bridges.value.find(bridge => corner.startsWith(bridge.edge))?.height
}
</script>

<template>
  <section ref="root" class="view" :class="{ pane, 'bleeding': !!bleedStyle, 'theme-overlays': options.overlay_style === 'theme' }" :style="bleedStyle" data-testid="photo-view">
    <template v-for="(url, index) in layers" :key="index">
      <img
        class="layer"
        :class="[{ top: top === index, under: under === index }, drifts[index] && `drift-${drifts[index].name}`]"
        :style="driftStyle(index as 0 | 1)"
        :src="url ?? undefined"
        alt=""
        draggable="false"
        :data-testid="`photo-layer-${index}`"
      >
      <!-- The clip of a video or an animation, over its poster; the <video> is put in it by `mountClip`. -->
      <div
        v-if="clips[index]"
        :key="clips[index].key"
        :ref="(element) => mountClip(index as 0 | 1, element)"
        class="clip"
        :class="{ top: top === index, under: under === index }"
        :style="clipStyle(index as 0 | 1)"
        :data-kind="clips[index].kind"
        :data-testid="`photo-clip-${index}`"
      />
    </template>

    <div v-if="top === null" class="empty" data-testid="photo-empty">
      <AppIcon :icon="ImageOff" :size="pane ? 96 : 140" />
      <p class="calm">
        No photos yet
      </p>
    </div>

    <!-- One glass bar behind the two pills of an edge that sit close; the pills themselves are clear then. -->
    <TransitionGroup name="pill-move">
      <div
        v-for="bridge in bridges"
        :key="bridge.edge"
        class="bridge"
        :class="[`edge-${bridge.edge}`, { compact: pane }]"
        :style="{ height: `${bridge.height}px` }"
        :data-edge="bridge.edge"
        data-testid="photo-pill-bridge"
      />
    </TransitionGroup>

    <!-- Keyed by the corner and what is in it, so a move fades a pill out where it was and in where it goes. Not by the next event, which comes and goes through the day and must not make the clock above it fade. -->
    <TransitionGroup name="pill-move">
      <div
        v-for="pill in pills"
        :key="`${pill.corner}:${pill.time}:${pill.date}:${pill.forecast}:${pill.photoDate}`"
        class="pill"
        :class="[`corner-${pill.corner}`, { compact: pane, joined: joinedHeight(pill.corner) !== undefined }]"
        :style="joinedHeight(pill.corner) === undefined ? undefined : { minHeight: `${joinedHeight(pill.corner)}px` }"
        :data-corner="pill.corner"
        :data-joined="joinedHeight(pill.corner) !== undefined ? 'true' : undefined"
        data-testid="photo-pill"
      >
        <div class="pill-body">
        <div v-if="pill.time" class="line">
          <span v-if="options.show_time" class="clock" :style="overlaySizeStyle(options.time_size)" data-testid="photo-clock"><AnimatedTime :time="time" :animation="options.time_animation" :blink="options.blink_colon" :still="suspended" /></span>
          <span v-if="weatherNow" class="weather" :style="overlaySizeStyle(options.weather_size)" :title="weatherNow.label ?? undefined" data-testid="photo-weather">
            <AppIcon v-if="weatherNow.icon" :icon="weatherNow.icon" :size="pane ? 48 : 64" />
            <span v-if="weatherNow.temperature">{{ weatherNow.temperature }}</span>
          </span>
        </div>

        <div v-if="pill.date" class="date" :style="overlaySizeStyle(options.date_size)" data-testid="photo-date">
          {{ date }}
        </div>

        <div v-if="pill.photoDate && photoDate" class="taken" :style="overlaySizeStyle(options.photo_date_size)" data-testid="photo-taken">
          <AppIcon :icon="Camera" :size="pane ? 36 : 48" />
          <span data-testid="photo-taken-date">{{ photoDate }}</span>
        </div>

        <div v-if="pill.forecast && forecast" class="forecast" :style="overlaySizeStyle(options.forecast_size)" data-testid="photo-forecast">
          <div v-if="forecast.tomorrow" class="tomorrow" data-testid="photo-forecast-tomorrow">
            Tomorrow
          </div>
          <div class="parts">
            <div v-for="part in forecastParts" :key="part.id" class="part" :data-part="part.id" data-testid="photo-forecast-part">
              <span class="part-label">{{ part.label }}</span>
              <AppIcon v-if="part.icon" :icon="part.icon" :size="pane ? 48 : 64" />
              <span v-if="part.temperature" class="part-temp" data-testid="photo-forecast-temp">{{ part.temperature }}</span>
              <span v-if="part.rain" class="part-rain" :class="{ dry: part.dry }" data-testid="photo-forecast-rain">
                <AppIcon :icon="Droplet" :size="pane ? 24 : 32" />
                {{ part.rain }}
              </span>
              <WindMark v-if="part.wind" class="part-wind" :wind="part.wind" />
            </div>
          </div>
        </div>

        <div v-if="pill.nextEvent && upcoming" class="next" :class="{ placed: upcomingLocation }" :style="overlaySizeStyle(options.next_event_size)" data-testid="photo-next-event">
          <span class="marker" :style="{ background: (isFilled(upcoming.event) ? upcoming.event.style_colour : undefined) ?? upcoming.event.people[0]?.colour ?? 'var(--pill-marker)' }" />
          <span class="when" data-testid="photo-next-time">{{ upcoming.time }}</span>
          <span class="details">
            <span class="what" data-testid="photo-next-title">{{ eventLabel(upcoming.event) }}</span>
            <span v-if="upcomingLocation" class="where" data-testid="photo-next-location">{{ upcomingLocation }}</span>
          </span>
        </div>
        </div>
      </div>
    </TransitionGroup>
    <Transition name="credit">
      <p v-if="credit && top !== null && !overlayShowing" :key="credit" class="credit" :class="{ compact: pane }" data-testid="photo-credit">
        {{ credit }}
      </p>
    </Transition>
  </section>
</template>

<style scoped>
.view {
  position: absolute;
  inset: 0;
  overflow: hidden;
  /* Its own stacking context, so the layers' and the pill's z-indexes stay inside it and the overlay banner and the dimmer, which come after it in the stage, still paint over all of it. */
  isolation: isolate;
  /* So the pane's sizes could be asked of the box it is in rather than of the stage. */
  container-type: size;
  /* What the overlay pills are drawn on: glass, unless the layout puts them on the theme's tile colour (`overlay_style`). */
  --pill-bg: var(--glass);
  --pill-text: var(--glass-text);
  --pill-quiet: var(--glass-quiet);
  --pill-faint: var(--glass-faint);
  --pill-marker: rgba(255, 255, 255, 0.6);
  --pill-text-shadow: var(--glass-text-shadow);
  /* The cards of the flip clock (`time_animation`): opaque, whatever the pill is, so a falling flap hides what is behind it. */
  --flip-card: #2b2826;
  --flip-hinge: rgba(0, 0, 0, 0.55);
}

/* The overlays on the theme's tile colour, with its text colours, as the Tiles pane draws its cards: no blur and no shadow on the text. */
.view.theme-overlays {
  --pill-bg: var(--tile);
  --pill-text: var(--text);
  --pill-quiet: var(--muted);
  --pill-faint: color-mix(in srgb, var(--muted) 70%, transparent);
  --pill-marker: var(--muted);
  --pill-text-shadow: none;
  --flip-card: color-mix(in srgb, var(--text) 10%, var(--tile));
  --flip-hinge: var(--tile);
}

/* Drawn past the box on the sides it bleeds over, and clipped by the pane it is in. */
.view.bleeding {
  overflow: visible;
}

/* Every layer fills the box, and the bleed if there is one. A photo of another shape was made the box's shape by the server, so `cover` crops nothing worth having; one close to its shape comes plain and `cover` crops it a little, centrally. */
.layer {
  position: absolute;
  top: calc(-1 * var(--photo-bleed-top, 0px));
  left: calc(-1 * var(--photo-bleed-left, 0px));
  width: calc(100% + var(--photo-bleed-left, 0px) + var(--photo-bleed-right, 0px));
  height: calc(100% + var(--photo-bleed-top, 0px) + var(--photo-bleed-bottom, 0px));
  object-fit: cover;
  opacity: 0;
  transition: opacity 1.5s ease-in-out;
}

/* The slow drift (see the header). Linear over a long time reads as a steady creep, where an ease would be a pause at each end that the eye catches. `both` holds the end if a photo outstays its interval. The two names are the same keyframes, so a layer given a new photo can restart by changing name. The compositor is told about the transform only while there is one to do. */
.layer.drift-a {
  animation: photo-drift-a var(--drift-seconds) linear both;
  will-change: transform;
}

.layer.drift-b {
  animation: photo-drift-b var(--drift-seconds) linear both;
  will-change: transform;
}

@keyframes photo-drift-a {
  from {
    transform: var(--drift-from);
  }

  to {
    transform: var(--drift-to);
  }
}

@keyframes photo-drift-b {
  from {
    transform: var(--drift-from);
  }

  to {
    transform: var(--drift-to);
  }
}

/* No drift at all for someone who has asked their device for less motion. */
@media (prefers-reduced-motion: reduce) {
  .layer.drift-a,
  .layer.drift-b {
    animation: none;
    will-change: auto;
  }
}

/* The new photo fades in over the old one, which stays solid until the fade is over. */
.layer.top {
  z-index: 2;
  opacity: 1;
}

.layer.under {
  z-index: 1;
  opacity: 1;
  transition: none;
}

/* The clip of a video or an animation: the layer's box, with its opacity, fade and stacking, so it goes with its layer and sits just above its own poster (the same z-index, later in the page). It clips the <video>, which a poster that is cropped makes larger than the box. */
.clip {
  position: absolute;
  top: calc(-1 * var(--photo-bleed-top, 0px));
  left: calc(-1 * var(--photo-bleed-left, 0px));
  width: calc(100% + var(--photo-bleed-left, 0px) + var(--photo-bleed-right, 0px));
  height: calc(100% + var(--photo-bleed-top, 0px) + var(--photo-bleed-bottom, 0px));
  overflow: hidden;
  pointer-events: none;
  opacity: 0;
  transition: opacity 1.5s ease-in-out;
}

.clip.top {
  z-index: 2;
  opacity: 1;
}

.clip.under {
  z-index: 1;
  opacity: 1;
  transition: none;
}

/* Where the poster shows the picture, as `clipRect` worked it out. Stretched to that box, which has the picture's own shape, so nothing is squashed. */
.clip :deep(video) {
  position: absolute;
  left: var(--clip-left, 0%);
  top: var(--clip-top, 0%);
  width: var(--clip-width, 100%);
  height: var(--clip-height, 100%);
  object-fit: fill;
  pointer-events: none;
}

.empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 32px;
  color: var(--muted);
}

.calm {
  margin: 0;
  font-family: var(--font-display);
  font-size: 96px;
}

/* Smaller in a pane of the hybrid view (mock 4k): less to give up of a photo that is only 1000 px high or 1100 px wide. */
.pane .empty {
  gap: 20px;
}

.pane .calm {
  font-size: 64px;
}

/* Dark glass in white, not the theme's colours, unless the layout asks for them: it has to read on a snowfield as well as a night sky. It sits in a corner, never the bottom centre where the overlay banner is or the top centre where the preview badge is. */
.pill {
  position: absolute;
  z-index: 3;
  display: flex;
  flex-direction: column;
  /* Centres the body when a joined pill is given the height of its taller neighbour. */
  justify-content: center;
  box-sizing: border-box;
  /* The stage's width less a 64 px margin each side, which is 1312 px on the portrait stage. */
  max-width: min(1400px, calc(100% - 128px));
  padding: 28px 52px 28px 44px;
  border-radius: var(--radius-md);
  background: var(--pill-bg);
  -webkit-backdrop-filter: blur(var(--glass-blur));
  backdrop-filter: blur(var(--glass-blur));
  box-shadow: var(--glass-shadow);
  color: var(--pill-text);
  text-shadow: var(--pill-text-shadow);
}

/* The pill's content: a column, whose height is what the pill wants before it is stretched to join its neighbour (measured in the script). */
.pill-body {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

/* The glass of a pill, on its own: one bar behind the two pills of an edge that sit close. Same look as `.pill`, spanning from the left pill's outer edge to the right one's (inset on both sides), under the pills. */
.bridge {
  position: absolute;
  z-index: 2;
  box-sizing: border-box;
  left: 64px;
  right: 64px;
  border-radius: var(--radius-md);
  background: var(--pill-bg);
  -webkit-backdrop-filter: blur(var(--glass-blur));
  backdrop-filter: blur(var(--glass-blur));
  box-shadow: var(--glass-shadow);
  pointer-events: none;
}

/* An opaque card has nothing behind it to blur. */
.theme-overlays .pill,
.theme-overlays .bridge {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}

.bridge.edge-top {
  top: 64px;
}

.bridge.edge-bottom {
  bottom: 64px;
}

.bridge.compact {
  left: 48px;
  right: 48px;
  border-radius: 32px;
}

.bridge.compact.edge-top {
  top: 48px;
}

.bridge.compact.edge-bottom {
  bottom: 48px;
}

/* The pills of a joined edge give their glass to the bar behind them, so the two read as one pill. */
.pill.joined {
  background: transparent;
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  box-shadow: none;
}

/* The photo's credit: small, quiet and legible on a light or dark photo by its shadow alone. Below any pill's inset, so a pill in the bottom right corner is never under it. */
.credit {
  position: absolute;
  z-index: 3;
  right: 28px;
  bottom: 18px;
  max-width: calc(100% - 56px);
  margin: 0;
  overflow: hidden;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: rgba(255, 255, 255, 0.72);
  font-size: 26px;
  font-weight: 500;
  line-height: 1.2;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.65);
  pointer-events: none;
}
.credit.compact {
  right: 20px;
  bottom: 12px;
  max-width: calc(100% - 40px);
  font-size: 22px;
}
.credit-enter-active,
.credit-leave-active {
  transition: opacity 1.5s ease-in-out;
}
.credit-enter-from,
.credit-leave-to {
  opacity: 0;
}

/* Which corner the page has chosen for it (utils/burnIn.ts). */
.corner-top-left {
  top: 64px;
  left: 64px;
}

.corner-top-right {
  top: 64px;
  right: 64px;
}

.corner-bottom-right {
  right: 64px;
  bottom: 64px;
}

.corner-bottom-left {
  bottom: 64px;
  left: 64px;
}

.line {
  display: flex;
  align-items: center;
  gap: 48px;
}

/* The compact pill of the hybrid view, from the mock: one line, 48 px in from the pane's corner. */
.pill.compact {
  max-width: calc(100% - 96px);
  padding: 22px 40px 22px 34px;
  border-radius: 32px;
}

.pill.compact.corner-top-left {
  top: 48px;
  left: 48px;
}

.pill.compact.corner-top-right {
  top: 48px;
  right: 48px;
}

.pill.compact.corner-bottom-right {
  right: 48px;
  bottom: 48px;
}

.pill.compact.corner-bottom-left {
  bottom: 48px;
  left: 48px;
}

.compact .line {
  gap: 36px;
}

.compact .clock {
  font-size: 96px;
}

.compact .weather {
  gap: 12px;
  font-size: 54px;
}

.compact .date {
  font-size: 54px;
}

.compact .taken {
  gap: 12px;
  font-size: 44px;
}

.clock {
  font-family: var(--font-clock, var(--font-display));
  font-size: 128px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.weather {
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 72px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.weather svg {
  flex: none;
}

.date {
  overflow: hidden;
  font-size: 72px;
  font-weight: 700;
  line-height: 1.1;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The day the photo was taken: quieter than today's date, after a camera, so the two are not mixed up when they share a pill. */
.taken {
  display: flex;
  align-items: center;
  gap: 16px;
  overflow: hidden;
  font-size: 56px;
  font-weight: 600;
  line-height: 1.1;
  white-space: nowrap;
  opacity: 0.85;
}

.taken svg {
  flex: none;
}

.taken span {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Today's forecast: a row of equal columns, one per part of the day, the numbers in tabular figures so they line up from one part to the next. */
.forecast {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.tomorrow {
  color: var(--pill-quiet);
  font-size: 40px;
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 1;
  text-transform: uppercase;
}

.parts {
  display: flex;
  gap: 16px;
}

.part {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  min-width: 200px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.part-label {
  color: var(--pill-quiet);
  font-size: 36px;
  font-weight: 600;
}

.part svg {
  flex: none;
}

.part-temp {
  font-size: 60px;
  font-weight: 700;
}

.part-rain,
.part-wind {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 38px;
  font-weight: 600;
}

/* Nothing coming down: still said, but quietly. */
.part-rain.dry {
  color: var(--pill-faint);
}

.compact .forecast {
  gap: 12px;
}

.compact .tomorrow {
  font-size: 30px;
}

.compact .parts {
  gap: 8px;
}

.compact .part {
  gap: 8px;
  min-width: 150px;
}

.compact .part-label {
  font-size: 28px;
}

.compact .part-temp {
  font-size: 44px;
}

.compact .part-rain,
.compact .part-wind {
  gap: 6px;
  font-size: 28px;
}

.next {
  display: flex;
  align-items: center;
  gap: 24px;
  min-width: 0;
  font-size: 52px;
  line-height: 1.2;
}

/* The person's colour as a short upright bar, as in the agenda. */
.marker {
  flex: none;
  width: 14px;
  height: 64px;
  border-radius: var(--radius-pill);
}

.when {
  flex: none;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

/* The title, and under it where the event is when the layout asks for that. */
.details {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* The time stays beside the title, and the marker runs down both lines. */
.next.placed {
  align-items: flex-start;
}

.next.placed .marker {
  align-self: stretch;
  height: auto;
}

.where {
  overflow: hidden;
  color: var(--pill-quiet);
  font-size: 0.75em;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.compact .next {
  gap: 18px;
  font-size: 44px;
}

.compact .marker {
  width: 12px;
  height: 54px;
}

/* One line, cut with an ellipsis. */
.what {
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

<style>
.pill-move-enter-active,
.pill-move-leave-active {
  transition: opacity 0.8s ease;
}

.pill-move-enter-from,
.pill-move-leave-to {
  opacity: 0;
}
</style>
