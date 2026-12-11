# Videos and animations in the photo views

Today the photo frame, the `week_photo` view and a custom layout's photo pane only show still images. Immich skips every video (`type: 'IMAGE'` in its searches), and the local folder reads a GIF as a still: `sharp` renders its first frame to WebP. This plan lets those three places also show **videos** (clips from Immich or a local folder, and the moving part of a Live Photo) and **animations** (animated GIF, WebP and PNG files), with as little extra work for the Pi as possible.

It changes the app (`calendar-app/`) and adds one hardware probe. Nothing changes for the Pi agent, the MQTT contract or Home Assistant. This plan adds PR H.5 to the [hardware track](implementation-plan.md#hardware-track--standalone-test-kit) and PRs 4.6 to 4.9 to [Milestone 4](implementation-plan.md#milestone-4--photo-frame-mode).

---

## 1. What a photo view shows

The photo views show **media items**, and each one is of one of three kinds:

| Kind | Comes from | How it plays |
|---|---|---|
| `photo` | Any still image, as now. | As now: on show for `photos.interval_seconds`, with the crossfade. |
| `animation` | An animated GIF, WebP or PNG (APNG) in a local folder, or a GIF in Immich (Immich lists it as an image). A file counts as animated when `sharp` reports more than one frame. | Loops silently for the interval, like a photo that moves. |
| `video` | A video file in a local folder (`.mp4`, `.m4v`, `.mov`, `.webm`), a video in Immich, or the moving part of an Immich Live Photo when `live_photos: motion`. | Plays once, silently. The next item comes when the clip ends or when the interval is up, whichever is later. A clip shorter than the interval then holds its last frame, unless `photos.video.loop_short` is on, which loops it until the interval is up. |

Sound is never played. The wall is in a family room, and a clip starting to talk on its own would be unwelcome. The transcoded files have no audio track at all, so a browser setting can't turn it on either. Sound could be added later (see the backlog in the main plan).

Unsplash only has photos, so it stays as it is. Google Photos is still deferred (PR 4.4).

---

## 2. Config

Videos are **opt-in** for each source, because they take far more disk space and server work than photos, and a large video library shouldn't suddenly fill the cache after an upgrade. Animations are **on** by default, because they are small and anyone who puts an animated GIF in the photo folder wants it to move.

```yaml
photos:
  interval_seconds: 60
  cache_max_mb: 2000
  video:                     # optional; these are the defaults
    max_seconds: 60          # a longer clip plays only its first max_seconds (1-600)
    long: trim               # trim | skip: what to do with a clip longer than max_seconds
    loop_short: false        # true: a clip shorter than the interval loops until the interval is up
    max_height: 1080         # the transcoded height of a landscape clip (width for portrait). Set from H.5's findings
  local:
    path: /photos
    videos: false            # default false: also show the folder's video files
    animations: true         # default true: animated GIF, WebP and PNG files move
  immich:
    url: http://immich:2283
    api_key: !secret immich_key
    videos: false            # default false: also show the album's or the search's videos
    live_photos: still       # still (default) | motion: show a Live Photo's moving part as a video
    animations: true
  feeds:
    - id: holidays
      name: Holiday clips
      immich: { album_ids: [ ... ], videos: true }
```

- `videos`, `animations` and `live_photos` can be set on a source block and on any `photos.feeds` entry (which, as now, holds only what differs from its source's block). A pool's Immich album source gets the same three options on the Photos tab (PR 4.9).
- With `animations: false`, an animated file is shown as a still of its first frame, which is what happens today.
- `photos.video.max_height` is the one setting that depends on the Pi. Its default is chosen from what PR H.5 measures. 1080 is the working guess, since Chromium on a Pi 4 plays 1080p H.264 far more easily than 1440p.

---

## 3. Server pipeline

### 3.1 ffmpeg in the image

The app image gets Debian's `ffmpeg` package (`node:24-bookworm-slim` already has it in its archive), which brings `ffprobe` too. It is the only practical way to read and transcode every container and codec a phone produces. It adds about 100 MB to the image. That is checked in PR 4.6 and noted in the README. The dev setup and CI install `ffmpeg` too (it is on the GitHub runners already). Tests that run it are skipped with a clear message where it is missing.

`ffmpeg` is always run with an argument array (never a shell), with `-nostdin`, a time limit on each job, `nice`, and `-threads 2`, so a transcode can't stall the server or slow the Node process badly. Its input is always a file the app already downloaded into its cache folder. The app never passes a URL to `ffmpeg`, so no provider address or API key ever reaches its command line.

### 3.2 Listing

- `PhotoListing` gains `kind` (`photo` | `animation` | `video`) and, for videos, `duration_ms`. The listing table `photo_assets` gains the two columns in a migration. A row stored before it is a `photo`.
- **Local:** a file with a video extension is a `video` (when `videos` is on). Its duration and size come from `ffprobe`, run once when the file is first listed and kept in the table, and re-run only when the file's size or modification time changes. A GIF, WebP or PNG is an `animation` when `sharp` says it has more than one frame. The date comes from the container's `creation_time` tag, else the file's modification time.
- **Immich:** with `videos: true`, the album and random searches send no `type` filter, which is one request and one paging pass rather than two typed ones, and the provider keeps only `IMAGE` and `VIDEO` assets (decided in PR 4.8; with `videos: false` the searches still send `type: 'IMAGE'`, so existing requests don't change). A video's duration is Immich's `duration`. With `live_photos: motion`, a photo that has a `livePhotoVideoId` is listed as a `video` under the photo's own id, using that id's file and the photo's own details; the hidden motion asset is never listed on its own. A GIF is an `animation` unless `animations: false`. Archived and binned assets, and any asset whose id is not a UUID, stay out as now.

### 3.3 Renditions

A video is never sent to the display as it was uploaded. Each one is transcoded once into a form that is cheap for a Pi to decode:

- **H.264** (High profile, `yuv420p`) in **MP4** with `+faststart`, so playback can start before the whole file has arrived. At most 30 fps. **No audio track** (`-an`).
- Scaled to just cover the stage of its own orientation at `max_height`, and never enlarged. This is the video's equivalent of the photo `cover` rendition. One file per item serves every box: a landscape clip on a portrait display is shown whole over its backdrop (below), just as a landscape photo is.
- Cut to `max_seconds` when `long: trim`. With `long: skip` a longer clip is left out of the pool.
- An **animation** is transcoded the same way into a looping MP4, which is much lighter for Chromium on a Pi than an animated GIF. An animation shorter than a second is repeated in the file until it lasts at least two seconds, so the loop point isn't a constant flicker.
- A **poster**: one frame (from 10% of the way in, or Immich's own thumbnail), rendered with `sharp` into exactly the renditions a photo has today (the composite for each stage shape, and `cover`). It is what an older page shows, what a display shows until the video can play, what the remote's photo history shows, and the blurred backdrop behind a clip that isn't the shape of its box.

`photo_renditions` gains a `video` rendition kind. The file name is a hash of what was rendered, as now, so the same clip in two feeds is stored once. `photos.cache_max_mb` counts every file. Eviction stays least-recently-used, and never takes the file on show or the one prepared next. The default cap stays where it is, and the README says to raise it when videos are on.

**Transcoding queue.** One job at a time, in the background, in the order the items are due. The next item in the playlist is prepared ahead, as photos are today. A video whose rendition isn't ready yet is passed over for one that is, and keeps its place for next time, so a display never waits on a transcode. A transcode that fails or times out marks the item `unplayable`, with the reason, and it is left out until the source file changes. The settings Photos tab lists those items.

### 3.4 Serving and the API

- Video files are served from `/photos/<hash>.mp4`, like the photos, with `Content-Type: video/mp4`, `Cache-Control: public, max-age=31536000, immutable` and **HTTP Range** support, which `<video>` needs to seek and to start quickly. The route is tested with ranges at the start, the middle, the end, and past the end (a 416).
- `GET /api/photos/next` keeps every field it has and adds `kind`, `video_url` (null for a photo), `duration_ms` (null for a photo or an animation) and `loop` (true for an animation, and for a short video with `loop_short`). `url` stays the image: the poster for a video or an animation. **The new fields are sent only with `?media=1`.** The display validates the answer with a strict schema, so a page loaded before the upgrade would reject a field it doesn't know and show nothing; without `media=1` the answer has exactly the fields it had, and a video arrives as its poster. The 4.6 display didn't send `media=1`, so nothing on the wall changed in 4.6; the 4.7 display does.
- **Timing.** The server still owns the clock. When it hands a display a video, it sets that display's next `photo.next` to `max(interval, duration + 1 s)` rather than the interval. `photo_next` still skips at once, as now, so the remote's Next photo and the button stop a clip.
- **History** stores the kind and the duration with each entry, and points `image_url` at the poster.

---

## 4. Display

All three photo places use the same photo component, so this is one change:

- The crossfading pair of `<img>` layers becomes a pair of layers that each hold an `<img>` or a `<video muted playsinline disablepictureinpicture preload="auto">`. A video layer shows the poster until it can play. The incoming item is prepared off screen, as photos are today: an image with `decode()`, and a video until it fires `canplaythrough` (or 10 seconds pass, after which the poster is shown and the clip starts when it can). Then the layers crossfade, and the new video starts playing as the fade ends.
- **One decoder at a time.** The outgoing video is paused when the fade starts, and its source is released (`removeAttribute('src')` and `load()`) when the fade ends, so a Pi never decodes two clips at once.
- **Shape.** As for photos: a clip close to its box's shape (`coversBox`) fills the box with `object-fit: cover`. Any other clip is drawn whole (`object-fit: contain`) over its poster composite, whose blurred copy is the backdrop.
- **Pausing.** A video pauses and releases its decoder when the screen is `off`, when the dimming is at 0, when the view stops showing photos, and when the page is hidden. It starts again from the beginning when it is back. The `night` view never shows photos anyway.
- **Ambient motion** (`motion: subtle`) is not applied to videos, because a transform on a playing video costs a Pi far more than one on an image. An animation could get it if H.5 shows that it's cheap; until then (PR 4.7) it doesn't either. Burn-in shifting still moves the whole stage, videos included.
- **`prefers-reduced-motion`** shows the poster for videos and animations. A kiosk doesn't set it, but a phone or tablet showing the wall might.
- The overlays (time, date, weather, credit) and the overlay banner are unchanged and sit over a video as they do over a photo.

---

## 5. Remote and settings

- **Photo history** on the remote (`RemotePhotoHistory`): a video or an animation shows its poster with a small play or loop mark and the clip's length. The details sheet adds the kind and the length.
- **Settings Photos tab:** for each feed and pool, how many photos, animations and videos it has; the transcoding queue (how many waiting, the one in progress); the unplayable items, each with its reason; and the cache size, split by kind.
- **Pool editor:** an Immich album source gets Include videos, Live Photos (Still or Moving) and Animations switches, stored in the pool's `sources` JSON. No migration is needed for that.
- **Setup tab** (read-only): the `photos.video` block.

Built in PR 4.9. The history route adds `kind` and `duration_ms` only with `?media=1`, for the same reason as `GET /api/photos/next`. A pool's album switches are stored only where they differ from `photos.immich`, so an album left as the config has it follows the block, and its provider id (a hash of what it asks for) is the one it had before.
- Nothing changes on the remote's Photo frame tile or in Home Assistant: Next photo already does the right thing.

---

## 6. Pi performance

Playing video is the one new cost on the Pi, and it competes with Chromium drawing the rest of the stage. **PR H.5** measures it before PR 4.7 sets the defaults. It extends `hw-probe render` with `--video`, which plays test clips (generated with `ffmpeg` on the Pi, so none are committed) in the same kiosk flags at 720p, 1080p, 1440p and 2160p, in H.264, and in HEVC on a Pi 5. It records dropped frames (`getVideoPlaybackQuality()`), CPU and memory, with a crossfade from a photo to a clip and back, and with the overlay pill on top. Its findings choose:

- the default `photos.video.max_height`;
- whether the kiosk's Chromium needs a flag for hardware decoding on a Pi 4 (Pi 5 has no H.264 decoder, so it decodes in software, and the findings say whether 1080p keeps up);
- whether animations can keep ambient motion.

Like the rest of the hardware track, nothing waits on H.5: PRs 4.6 and 4.7 are built against the guess above, and the findings only change defaults.

---

## 7. Pull requests

**Tracking:** [#138](https://github.com/Kallb123/Wall-Display/issues/138). Tick the PRs there as they merge.

| PR | Title | Size | Contents |
|---|---|---|---|
| H.5 | Video playback probe | S | `hw-probe render --video`: generates test clips with `ffmpeg` on the Pi (720p, 1080p, 1440p and 2160p; H.264, plus HEVC on a Pi 5), plays each in the kiosk's Chromium flags, alone and crossfading to and from a photo under the overlay pill, and records dropped frames, CPU and memory. It suggests `photos.video.max_height` and any Chromium flag the kiosk needs, and adds a section to `docs/hardware-findings.md`. |
| 4.6 | Media items and the transcoding pipeline | L | `kind` and `duration_ms` on listings and in `photo_assets` (a migration); `ffmpeg` in the image, the dev setup and CI; `server/photos/transcode.ts` (`ffprobe` reads, the queue, H.264 renditions with no audio, trimming, posters through the existing `sharp` renditions, `unplayable` with a reason); the `video` rendition kind and the cache counting it; Range-serving of `/photos/<hash>.mp4`; the `photos.video` block; the local provider's `videos` and `animations`; `GET /api/photos/next`'s new fields, and the rotation timer stretched to a video's length. The display still shows posters only, which is what it does today for a GIF. Tested with short clips generated in the test setup (never committed), a corrupt file, a clip longer than `max_seconds` in both `long` modes, and a single-frame GIF staying a photo. |
| 4.7 | Videos and animations on the display | M | The photo component plays videos and animations as in §4: preparing them off screen, the crossfade, one decoder at a time, `cover` and `contain` over the backdrop, pausing with the screen, the dimming, the view and the page's visibility, holding or looping a short clip, reduced motion and ambient motion. The same component serves the photo frame, `week_photo` and the custom layout's photo pane, so all three get it. Nuxt component tests with a fake media element; Playwright tests with a generated clip that check the poster, the switch to playing and the release of the old clip, and visual baselines from the poster only (a playing frame isn't stable enough for a pixel baseline). |
| 4.8 | Immich videos and Live Photos | M | `videos` and `live_photos` on the Immich block and on feeds; video and Live Photo listing as in §3.2; downloads from Immich's video playback endpoint with the same timeout, no-redirect and error rules as photos; details (camera, place, people) for videos. Tested against recorded Immich answers, including a Live Photo, a binned video and a video whose transcode fails. |
| 4.9 | Videos on the remote and the settings page | S | Photo history's play and loop marks and lengths; the Photos tab's counts by kind, the queue and the unplayable list; the pool editor's Include videos, Live Photos and Animations switches for Immich album sources; the Setup tab's `photos.video`. The settings e2e secrets check covers any new route. Visual baselines updated for the changed pages only. |

**Order.** H.5 can run any time. 4.6 comes first, then 4.7. 4.8 and 4.9 follow in either order.

**Exit criteria.** With a local folder holding photos, an animated GIF and a phone clip, and an Immich album with photos, a video and a Live Photo: the photo frame on the Pi shows all of them in turn, smoothly, with no sound; the GIF loops for the interval; the clip plays to its end and the next item follows; Next photo skips a clip mid-play; a portrait clip on a landscape wall is drawn whole over its blurred poster; switching the screen off stops the clip; the `week_photo` pane and a custom layout's photo pane behave the same; and a page cached from before the change still shows the posters.

---

## 8. Risks and how the plan deals with them

| Risk | Mitigation |
|---|---|
| Video playback stutters on a Pi, or drags the rest of the stage down | H.5 measures it first and chooses the size; H.264 at no more than 1080p by default; one decoder at a time; no transforms on video; videos are opt-in. |
| Transcoding loads the home server | One job at a time, `nice`, two threads, a time limit, and only items that are about to be due. A display never waits: unready clips are passed over. |
| Videos fill the disk | Opt-in per source; `max_seconds`; one rendition per clip; the existing cache cap and LRU eviction count them; the Photos tab shows the cache by kind. |
| `ffmpeg` and odd files (a corrupt upload, an unusual codec) | Files are only ever read from the app's own cache, with an argument array, a time limit and no network; a failure marks the item `unplayable` with the reason and never stops the rotation. |
| A pixel baseline can't be taken of a playing video | Baselines use the poster; Playwright checks playback with events (`playing`, `ended`) rather than pixels. |
| An older cached page meets the new answer | The new fields are additions; `url` stays an image, so an old page shows the poster. |

---

## 9. Open questions

- ~~Should the Immich search ask for photos and videos in one request with no type filter, or two typed requests?~~ Settled in PR 4.8: with `videos: true` one request with no type filter, keeping only `IMAGE` and `VIDEO`; with `videos: false` `type: 'IMAGE'` as before, so existing requests don't change.
- ~~Is 1080p the right default on a Pi 5, which decodes H.264 in software?~~ Yes: H.5 found a Pi 5 plays 1080p H.264 alone without dropping a frame, at about a quarter of the CPU, and 2160p not at all. Its Chromium can't play HEVC, so H.264 stays the only codec. The Pi 4 is still to be measured ([hardware-findings.md](hardware-findings.md#video-playback-hw-probe-render---video-h5)).
- Should a pool be able to ask for videos only, for a "clips" layout?

---

## 10. Docs to update as the PRs land

- [architecture.md](architecture.md): §4.1 (photo views show videos and animations), §5.1 (the pipeline, renditions, transcoding, timing), §5.2 (Immich videos and Live Photos, replacing "only images are used"), §5.4 (local video and animation files), §9.1 (ffmpeg in the image and its size), §10 (an unplayable item).
- [implementation-plan.md](implementation-plan.md): Milestone 4 and the hardware track.
- `config.example.yaml`: the `photos.video` block and the `videos`, `animations` and `live_photos` keys, commented.
- [tools/hw-probe/README.md](../tools/hw-probe/README.md): `render --video`.
- The root [README.md](../README.md): ffmpeg in the image, and raising `cache_max_mb` for videos.
