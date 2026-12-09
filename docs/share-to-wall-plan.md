# Share to the wall

Put a photo from your phone on the wall now: share it from Google Photos, Immich, the camera or the gallery to **Kitchen wall**, and a few seconds later it fills the wall. The photo is kept on the server, so it is still there after the wall moves on, and it can come round again in the rotation.

It is the wall's own answer to "cast a photo", and it doesn't need a casting protocol. Casting to the M80F (its own Google Cast or AirPlay, [casting-plan.md](casting-plan.md)) switches the monitor away from the wall. A shared photo is shown *by* the wall, in its photo frame, with its clock and the next event, and the calendar comes back by itself.

This plan adds the **Share to the wall track** (PRs W.1 to W.3) to the [implementation plan](implementation-plan.md#share-to-the-wall-track).

---

## 1. How it is used

**From an Android phone.** The remote (`/remote?id=kitchen`) is already an installable web app (§7.5 of the [architecture](architecture.md#75-phone-remote-page)). Its manifest gains a `share_target`, so once it is installed, **Kitchen wall** appears in Android's share sheet for pictures. Share one photo or several from any app that shares files: Google Photos, Immich, the camera, the Files app, WhatsApp. The remote opens on a short sheet:

- the photos, as thumbnails;
- an optional caption (one line, up to 120 characters);
- **how long** to hold them on the wall: 5 minutes (the default, `share.hold_minutes`), 15 minutes, an hour, or until someone changes the wall;
- **Show on the wall**, which uploads them and closes the sheet once the wall has them. The sheet shows progress and says plainly if something was refused ("That video is too long. The most is 2 minutes", "That file isn't a picture or a video"). Before W.3 a video was refused with "That's a video. Videos can't be shared yet".

**From any phone, iPhones included.** The remote gets a **Share a photo** button in its Photos section, which opens the phone's photo picker and then the same sheet. iOS has no share target for web apps, so this button is the iPhone's way in, along with a Shortcut (§6) that puts **Kitchen wall** in the iOS share sheet.

**On the wall.** The first photo fills the wall within a few seconds, with the usual crossfade. If the screen was off it comes on. If the wall was on a calendar view it goes to the photo frame. Several photos play in the order they were chosen, each for the photo interval. When the hold ends, the wall goes back to what it was doing: the view it was on, the rotation from its own feed, and the screen off again if the share turned it on.

**Afterwards.** Shared photos are kept in the server's storage as a feed of their own, **Shared**. A display can choose it in Photos from on the remote, a pool can include it, and the settings page's Photos tab lists them with a delete button. They are kept for `share.keep_days` (90 by default).

---

## 2. What happens on the server

### 2.1 The upload

`POST /api/displays/:id/share` takes a multipart upload: one or more `file` parts, and optional `caption` and `hold` fields (`hold` is minutes, 1 to 1440, or `until_changed`). It is under `/api/` and is not a GET, so the remote PIN middleware covers it like every other write (architecture §7.5). For each file:

1. **Limits.** At most 20 files and 25 MB a file, 100 MB in all, checked while reading (the helper the special day art upload uses, `server/utils/specialDayArt.ts`, made general). A request over the limit is refused with a 413 before it is all read.
2. **What it really is.** The type is read from the bytes by `sharp`, never from the file name or the browser's type. JPEG, PNG, WebP, AVIF, GIF and TIFF are accepted. HEIC is accepted only if the `sharp` build can read it (the prebuilt one can't), and otherwise refused with a message that says to share it as JPEG (Google Photos and Immich both offer that). SVG is refused, because it can hold a script. An animated GIF or WebP keeps its first frame until W.3.
3. **Cleaning.** The picture is turned upright from its EXIF orientation, scaled so its long side is at most 4096 px, and re-encoded as WebP (quality 90). **Every bit of metadata is dropped**, location above all, apart from the date taken, which is read first and stored in the database. A phone photo carries its GPS position, and the wall's storage and photo history shouldn't keep where someone was standing.
4. **Storage.** The cleaned file goes in `/data/shared/` under the hash of its bytes (`<sha256>.webp`), so sharing the same photo twice stores it once. A row in a new `shared_photos` table records the id (the hash), the size, the orientation, the date taken, the caption, when it was shared and to which display. Nothing records who shared it.

The answer is the stored photos, `{ photos: [{ id, width, height }] }`, and the share is shown (§2.2) before the answer is sent, so when the sheet says "On the wall" it is.

### 2.2 Showing it now

The upload ends by applying a new command through the same handler as every other input, so the change reaches the wall, the remote, Home Assistant and the agent in the usual way, and is logged:

```json
{ "type": "show_shared", "photos": ["<id>", "<id>"], "minutes": 5, "wake": true }
```

`minutes` is null for "until someone changes the wall". It sets a new field of the display state, modelled on the camera's (`set_camera`, architecture §7.1):

```ts
shared: {
  photos: string[]          // in order
  index: number             // the one on show
  until: string | null      // ISO time the hold ends, or null
  restore_view: View | null // the view to go back to, if the share moved the wall to the photo frame
  restore_screen: boolean   // the share turned the screen on, so the end turns it off again
} | null
```

- **The monitor's input.** With PR C.1 in, a share also sends Show the wall (over CEC, or through Home Assistant with C.1a), so it shows even if the M80F was on one of its own apps or a cast ([casting-plan.md](casting-plan.md) §1).
- **The view.** On `photo` the wall stays where it is. On any other view, `restore_view` remembers it and the view becomes `photo`. A `week_photo` or a custom layout with a photo pane also goes to `photo`, because a shared photo is for looking at, not for a pane beside the week.
- **The screen.** With `wake` (the default), a screen that is off comes on, even in quiet hours, because someone just asked for it. Auto presence's off wait is held off while the share lasts, and so is auto brightness's `screen_off` night action, as for a camera.
- **The photo.** The control service emits `photo.next` for the display, and `GET /api/photos/next` answers with `shared.photos[index]` instead of moving the playlist on. It is rendered for the stage's shape like any photo (the composite or the `cover` rendition, `server/photos/render.ts`), with the caption as the photo's `credit`, so the photo view draws it where it draws an Unsplash credit. It goes into the photo history with the feed `shared`.
- **Several photos.** The rotation keeps running at `photos.interval_seconds`, but each `photo.next` moves `index` on instead of the playlist. After the last photo the wall stays on it until the hold ends. If the hold would end before every photo has had its interval, it is stretched until then.
- **The rotation's timer** restarts at the share, so the first shared photo gets a whole interval.

### 2.3 The end of a share

The share ends:

- **when its time is up.** A per-display timer in the control service, like the camera's, applies `end_shared`;
- **when someone changes the wall:** `set_view`, `next_view`, `toggle_photo`, `set_layout` or `photo_next`. The new choice stands, so the view isn't put back, and the screen is left as it is;
- **when the screen is turned off.** It isn't turned on again later;
- **when another share arrives.** It takes over, with its own photos and time. A screen the first share turned on still belongs to it, so the second turns it off at its end, as with a camera that replaces a camera.

At the end, if `restore_view` is set and the wall is still on `photo`, the view goes back. If `restore_screen` is set and the screen is still on, it goes off. The rotation then carries on from the display's own feed. A restart of the server keeps `shared` (it is part of the stored state), and an `until` that passed while it was down ends the share at boot.

### 2.4 The Shared feed

- **A feed like the others.** `shared` becomes a fourth built-in source alongside `immich`, `local` and `unsplash` (`PHOTO_SOURCES` gains `shared`), and its provider lists the `shared_photos` table. So a display can choose it as its `photo_source`, a pool can include it, and a schedule or layout can name it. Its photos are always in the cache, since they are stored locally.
- **No photos block needed.** Sharing works on a wall with no `photos` block. The photo service then starts with only the Shared feed, and the photo frame views appear on the remote once there is a shared photo.
- **Keeping.** `share.keep_days` (default 90, 0 to keep forever) and `share.max_mb` (default 2000, so a phone that shares an album can't fill the disk). The oldest go first. A photo on show, or held by a share, is never deleted. These files are not the photo cache, so `photos.cache_max_mb` doesn't count them and never evicts them.
- **Deleting.** The settings page's Photos tab gets a **Shared** list: thumbnails, the date shared, the caption and a delete button (`DELETE /api/shared/:id`, PIN-guarded). Deleting takes the photo out of the feed, the cache and any share holding it (which moves on, or ends if it was the last).

### 2.5 Config

```yaml
share:
  enabled: true          # default; false turns the share target, the button and the route off
  hold_minutes: 5        # the sheet's default hold
  keep_days: 90          # 0 keeps shared photos forever
  max_mb: 2000           # the most the shared photos may take up
```

Optional: with no `share` block the defaults apply. `hold_minutes` and `keep_days` are also on the settings page's Photos tab, and `GET /api/settings/photos` adds them (no secrets there, so the e2e secrets check is unchanged, but the new routes go in its lists).

### 2.6 Home Assistant

- A **Shared photo** binary sensor per display (on while a share holds the wall), from the state.
- `show_shared` and `end_shared` over MQTT (`shared/set`, a JSON payload with the photo ids, or `OFF`), so an automation can put a stored shared photo back on the wall, for example on a birthday. Uploading a new picture stays HTTP only, because MQTT is the wrong channel for files.

---

## 3. What happens on the phone

### 3.1 The share target

The remote's manifest (`server/routes/remote.webmanifest.get.ts`) gains:

```json
"share_target": {
  "action": "/remote/share?id=kitchen",
  "method": "POST",
  "enctype": "multipart/form-data",
  "params": { "title": "title", "text": "text", "files": [{ "name": "file", "accept": ["image/*"] }] }
}
```

Only `image/*` was accepted until W.3 added `video/*`. Links aren't accepted: sharing a YouTube link to the wall isn't what this is for (cast it to the M80F instead, [casting-plan.md](casting-plan.md)), and offering the wall for links would put it in every app's share sheet.

A share arrives as a navigation POST, which can't carry the PIN header. So it is caught on the phone by a **service worker for the remote** (`public/remote-sw.js`, scope `/remote`, registered as the display's is): it takes the files out of the POST, keeps them in the Cache API under a one-time key, and redirects to `/remote?id=kitchen&share=<key>`. The remote page opens the sheet (§1) with those files and uploads them with `fetch`, the PIN header and progress. The kept files are deleted once uploaded or cancelled, and any left over (a closed app) after an hour. Nothing is sent to the server until **Show on the wall** is tapped, so a share made by mistake costs nothing.

The worker does nothing else: no offline caching for the remote, which needs the server to be useful.

W.2 notes. The remote page gets to know whether sharing is on, and the sheet's default hold, from `DisplaySettings.share { enabled, hold_minutes }` in `GET /api/displays`. If a share's POST reaches the server because no worker caught it (an install from before W.2, or a worker that isn't running), `POST /remote/share` answers `303` to `/remote?id=<id>&share=unavailable` without reading the body, and the remote tells the person to open it once and share again. The worker's own failures redirect with `share=none` (no files) and `share=failed` (the form couldn't be read). The upload goes by `XMLHttpRequest`, not `fetch`, because `fetch` has no upload progress. The sheet's checks use the limits in `shared/sharing.ts`, which the server uses too.

### 3.2 Requirements

- **The remote must be installed** from Chrome (or another browser that supports share targets) on Android, which Chrome only allows from a **secure address**: HTTPS, as for installing the display (PR 5.8). The README has no HTTPS section yet, so W.2 adds a short one: a reverse proxy (Caddy, or the one already in front of Home Assistant) with a certificate for the server's hostname. That is the same address Google sign-in would need (architecture §5.3). An installed remote from before W.2 needs to be opened once to update its manifest, and on some Android versions installed again.
- **The Share a photo button** needs neither: it works in any browser, over plain HTTP too.
- **Several displays**: each display's remote is its own app, so each wall is its own entry in the share sheet.

---

## 4. Videos (W.3)

Once the video pipeline is in (PRs 4.6 and 4.7, [photo-video-plan.md](photo-video-plan.md)), a shared video is accepted too: up to 200 MB and 2 minutes (`share.max_video_seconds`), transcoded by the same queue into a silent H.264 MP4 with a poster, stored in `/data/shared/`, and played once in its turn in the share. The sheet says "Getting the video ready" while it transcodes, and the share is shown once the first item is ready. The upload limit for one request rises to 250 MB, for videos only. Shared videos are silent like every other video on the wall.

W.3 notes.

- **Transcoded at upload, on the same queue.** The route transcodes a video while the request is open, through the photo service's one transcoding queue (`runTranscode`), ahead of the clips the rotation is making, so there is still only one transcode at a time on the server. Every file of an upload is checked first (its kind from the bytes, the size limits by kind, every video probed for its length), so a refusal never costs a transcode. A clip longer than `share.max_video_seconds` (default 120, 1 to 600) is refused, not trimmed.
- **Stored once, never transcoded twice.** `/data/shared/<id>.mp4` is the silent H.264 clip at `photos.video.max_height`, with every tag dropped, location included, and `<id>.webp` its poster, which the settings list shows. The id is the SHA-256 of the uploaded file, so sharing the same clip again finds it and skips the transcode. The Shared provider gives the clip to the photo cache as it is (`fetchClip`), and the poster the wall shows is cut from it as for any video.
- **Shown once every item is ready, not at the first.** A video's id is not known until it has been looked at, and showing a share whose later items are still being made would mean a feed with items in it that can't be shown yet. A share is a handful of items, so the wall waits for all of them, and the answer comes once they are on the wall, as for photos. A video whose clip can't be made is left out of the share; if that leaves nothing, the upload is refused.
- **Played once.** In a share a video never loops (whatever `photos.video.loop_short` says), it holds the rotation for its length and a second as a video from a feed does, and the share's hold is stretched to give every item its turn. A share that rests on a video as its last item asks the wall for nothing more at the ticks, so the video isn't started again.
- **Animations.** An animated GIF or WebP, which W.1 kept as its first frame, is now stored as an animated WebP and loops for its turn, through the photo service's animation pipeline.

---

## 5. Security and privacy

| Concern | How it is handled |
|---|---|
| Anyone on the network can put a picture on the wall | The same as anyone on the network can change its view: the remote is for the local network only, and `remote.pin` guards every write, this one included. The README's sharing section says to set a PIN if guests use the Wi-Fi. `share.enabled: false` turns it off. |
| A hostile file | The type comes from the bytes, SVG is refused, every picture is decoded and re-encoded by `sharp` before it is stored or served, and the file served is the re-encoded one under a hash name, with `nosniff`. A video (W.3) is read by `ffprobe` and `ffmpeg` from a local file only (an argument array, `-protocol_whitelist file`, a time limit, low priority), and only the new clip is kept. The size limits apply while reading. |
| Location and other metadata | Stripped before the file is stored (§2.1), from a video's container and streams too (§4). Only the date taken is kept. |
| Who shared what | Not recorded. The settings list and the history show when, not who. |
| Filling the disk | Per-request limits, `max_mb` with the oldest deleted first, and `keep_days`. |
| Files left on the phone | The service worker deletes kept shares after upload, on cancel, and after an hour. |

---

## 6. iPhone: a Shortcut for the share sheet

iOS doesn't offer web apps in its share sheet, but a Shortcut can be: the README gives one ("Share to Kitchen wall") that takes images from the share sheet, converts them to JPEG (which also handles HEIC) and posts them to `/api/displays/kitchen/share` with the `X-Wallcal-Pin` header. The settings page shows the address and a QR code to set it up. It is documentation only. The route is the same one the remote uses.

---

## 7. Pull requests

**Tracking:** [#139](https://github.com/Kallb123/Wall-Display/issues/139). Tick the PRs there as they merge.

| PR | Title | Size | Contents |
|---|---|---|---|
| W.1 | Shared photos on the server | M | `share` in the config schema and settings. `POST /api/displays/:id/share` with the size limits, type check, upright and stripped WebP, and `/data/shared/` storage; the `shared_photos` table (a migration). The `show_shared` and `end_shared` commands and the `shared` state with its hold timer, view and screen restore, presence and night action hold, and ending on a change. `GET /api/photos/next` answering from a share, with the caption as the credit. The `shared` source and provider (`PHOTO_SOURCES`, pools, layouts, schedules), keeping and deleting, `DELETE /api/shared/:id`, and the settings Photos tab's Shared list. MQTT `shared/set` and the HA binary sensor, in the contract. Tests: Vitest for the upload (limits, types, HEIC, SVG, GPS stripped), the command and state rules, the end cases and the feed; e2e for the route, the PIN, and the secrets lists; visual baselines for the settings tab. |
| W.2 | Sharing from the phone | M | The manifest's `share_target`, `public/remote-sw.js` and its registration, the share sheet on the remote (thumbnails, caption, hold, progress, errors), the **Share a photo** button, and Shared in Photos from. The README's sharing section with the HTTPS requirement and the iPhone Shortcut, and architecture §5 and §7.5. Tests: the worker's handling of a share POST (a Playwright test that posts a multipart form to `/remote/share` with the worker installed), component tests for the sheet, and visual baselines for the remote with the sheet open and the new button (every remote screenshot that includes the Photos section changes). |
| W.3 | Shared videos | S | After PRs 4.6 and 4.7: `video/*` in the share target, the transcoding of shared videos with their limits, playing them once in a share, and the sheet's "Getting the video ready". Animated GIF and WebP shares move. |

**Order.** W.1, then W.2. W.3 once 4.7 is in. The track needs the photo frame (Milestone 4) and the installable remote, which are in, and nothing from the Pi or the casting track, so it can start at once.

**Exit criteria.** On an Android phone with the remote installed: sharing a photo from Google Photos to **Kitchen wall** puts it on the wall within five seconds of tapping Show on the wall, waking the screen and leaving the calendar view if need be; after five minutes the wall is back on the view it was on, and off again if it was off. Sharing five photos shows each in turn. The photo is in the Shared feed afterwards, without its location. The same works from an iPhone with the Share a photo button and with the Shortcut. Changing the view during a share keeps the new view. A wrong PIN, an SVG, a 30 MB file and a HEIC on a build without HEIC are each refused with a clear message.

---

## 8. Open questions

- Is five minutes the right default hold, or should a share stay until someone changes the wall?
- Should a share go to every display, with a choice on the sheet, rather than only the remote's own display?
- Should shared photos be in the rotation of every display by default (a mixed feed), or only when a display chooses Shared? This plan makes it a choice.
