import type { H3Event } from 'h3'
import { boxQuery, renditionQuery } from '../../../shared/photos'
import type { PhotoInfo, PhotoResponse } from '../../../shared/photos'
import { photoFeedPreferences } from '../../control/photoFeed'

const badRequest = (message: string) => createError({ statusCode: 400, statusMessage: 'Bad Request', message })

/** What the request asks for. Throws a 400 when it can't be read. */
function readRequest(event: H3Event) {
  const { display, orientation, width, height, media } = getQuery(event)
  if (typeof display !== 'string' || display === '') throw badRequest('display is required')
  const rendition = orientation === undefined ? 'landscape' : renditionQuery(orientation)
  if (!rendition) throw badRequest('orientation must be landscape or portrait')
  const box = boxQuery(width, height)
  if (box === null) throw badRequest('width and height must be given together, as whole numbers of pixels')
  return { display, rendition, box, withMedia: media === '1' }
}

/** The photo as it is answered: with what a clip needs, holding the display's timer for a video's length, or without those fields as a still. */
function handOut(photo: PhotoInfo, display: string, withMedia: boolean): PhotoInfo {
  if (!withMedia) {
    const { kind: _kind, video_url: _videoUrl, duration_ms: _duration, loop: _loop, ...stillOnly } = photo
    return stillOnly
  }
  if (photo.kind === 'video' && photo.duration_ms) usePhotoRotation()?.hold(display, photo.duration_ms + 1000)
  return photo
}

// Moves a display on to its next photo and answers it (architecture §5.1):
// `{ photo: { id, url, width, height, orientation, taken_at, provider }, interval_seconds }`, or
// `{ photo: null }` when there is nothing to show (no photos block, an empty
// pool, or a provider that is down with nothing cached; there is no interval then
// either). `interval_seconds` is the interval in force now, read from the
// settings, which follow the settings page, so the frame can pace its slow drift
// to the time the photo will be on show. The image is loaded
// from `url`, rendered for the shape of the display's stage:
// `?orientation=landscape|portrait`, landscape if it is left out (an older page
// or a cached app shell doesn't send it). `?width=&height=` say the size of the box
// the photo is drawn in, which for a pane is the pane's own and not the stage's;
// a photo close to that shape is sent as the plain photo to be cropped to the
// box, not as a composite over a backdrop (render.ts, `coversBox`). Without them
// the answer is as it always was. A GET that changes something, like the playlist's position,
// because the display calls it on its own; the PIN guards the commands that
// make it happen from outside.
//
// With `?media=1` the answer also says what the item is (PR 4.6): `kind`
// (`photo`, `animation` or `video`), `video_url` (the clip, null for a photo),
// `duration_ms` (how long a video plays) and `loop`; `url` is then the clip's
// poster. Without it the answer has exactly the fields it always had, because the
// page validates the answer strictly and one loaded before an upgrade would
// reject a field it doesn't know. A video then arrives as its poster. A video that is handed out holds the
// display's timer for its length, so the next photo doesn't cut it off.
//
// While the display has a share (`state.shared`, PR W.1) the answer is the share's photo
// on show, `shared.photos[index]`, and the playlist doesn't move; the caption is its
// `credit`. The photo rotation's tick moves the share's index on before the display asks.
// If that photo has gone (deleted a moment ago) the answer falls through to the normal feed.
// With `?media=1` a shared video or animation is answered as such, and a video holds the
// display's timer for its length, as in the feed. Without it a shared item is its still. With no `photos`
// block the photo service runs on the Shared feed alone, and an empty one answers `{ photo: null }`.
export default defineEventHandler(async (event): Promise<PhotoResponse> => {
  const { display, rendition, box, withMedia } = readRequest(event)
  const control = useDisplayControl()
  if (!control.hasDisplay(display)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown display "${display}"` })

  // Never cached: every request is a new photo.
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const photos = usePhotos()
  if (!photos) return { photo: null }
  const state = control.getState(display)
  const configuredInterval = useSettings().config().photos?.interval_seconds
  const interval_seconds = configuredInterval ?? 60

  const shown = state.shared?.photos[state.shared.index]
  const sharedPhoto = shown === undefined ? null : await photos.showShared(display, `shared:${shown}`, rendition, box)
  // The feed to show: the schedule window's, then the layout's, then the display's own choice (control/photoFeed.ts). The service uses the first that is set up.
  const photo = sharedPhoto ?? await photos.next(display, photoFeedPreferences(state, useLayouts().summaries()), rendition, box)
  if (photo) return { photo: handOut(photo, display, withMedia), interval_seconds }
  // With no `photos` block the interval is the default one, though an answer with no photo only gives it with `?media=1`.
  return { photo: null, interval_seconds: withMedia ? interval_seconds : configuredInterval }
})
