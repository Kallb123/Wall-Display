# Casting to the wall: Google Cast, AirPlay and the Pi

Can you cast to the wall from a phone, like a TV, and can the Pi behind it be the thing you cast to? This plan answers both, and sets out what to build.

**Short answer**

| You want to… | From | Use | Plan |
|---|---|---|---|
| Cast a YouTube video, or photos and videos from Google Photos or Immich | Android (and the same apps on an iPhone) | **The M80F's own Google Cast.** The monitor is a Google Cast target already: Samsung added Cast to its Tizen sets in 2026, and it appears in Immich's cast menu. | §1. **PRs C.1 and C.1a** bring the wall back afterwards, over HDMI-CEC or through Home Assistant. |
| Put a photo from your phone on the wall itself, with the wall's clock and the calendar coming back by itself | Any phone | **Share to the wall**: the phone's share sheet, or the remote's Share a photo button | [share-to-wall-plan.md](share-to-wall-plan.md), PRs W.1 to W.3 |
| Mirror an iPhone's screen, or AirPlay video and music | iPhone, iPad, Mac | **The M80F's own AirPlay 2**, or optionally **AirPlay receivers on the Pi**, which keep the cast inside the wall | §1, and §3 to §8 (PRs C.2 to C.6, optional) |

Can the Pi itself be a target?

| Target | On the Pi? | Why |
|---|---|---|
| **Google Cast** | **No** | Senders only cast to a receiver holding a certificate Google issues to the hardware maker. No open-source receiver has one (§2). The M80F has one, which is why it is the Cast target. |
| **AirPlay** | **Yes**, in Docker | [UxPlay](https://github.com/FDH2/UxPlay) for the screen, and optionally [Shairport Sync](https://github.com/mikebrady/shairport-sync) as an AirPlay 2 speaker, as two profiles of the Pi's Compose project ([pi-docker-plan.md](pi-docker-plan.md)). Android phones don't speak AirPlay (only a few third-party apps send files to it), so this is for iPhones, and optional, since the M80F does AirPlay 2 too. |

This plan adds the **Casting track** (PRs C.1 and C.1a, then the optional PRs C.2 to C.6) and one probe (H.6) to the [implementation plan](implementation-plan.md#casting-track).

---

## 1. The M80F is the cast target; the wall takes the screen back (PRs C.1 and C.1a)

The M80F is a Samsung smart monitor running Tizen. It is a **Google Cast** target (Samsung's 2026 update, which already shows the monitor in Immich's cast menu), an **AirPlay 2** target, and a Smart View and Tap View target for Samsung phones. A cast to any of these plays in the monitor's own apps, at its native 4K and with protected content such as films, and costs the Pi nothing. So for YouTube, Google Photos and Immich, it is the right target, and there is nothing to build on the receiving side.

The catch is that the monitor **switches away from the Pi's HDMI input** to do it, and nothing switches it back. The wall stays hidden until someone finds the monitor's remote. There are two ways for the wall to take the screen back, and the plan builds both, because neither is certain to work with the M80F until it has been tried:

| Route | How | Needs | Built in |
|---|---|---|---|
| **HDMI-CEC from the Pi** | The agent sends CEC Active Source over the HDMI cable | Anynet+ on in the monitor, and the M80F answering CEC (H.1) | C.1 |
| **Home Assistant** | The app calls the monitor's `media_player` entity in HA: `select_source`, `turn_on`, `turn_off` | One of the Samsung integrations in HA (§1.3), and the `homeassistant` block the app already has | C.1a |

### 1.1 Show the wall (C.1)

A new command, `show_wall`, switches the monitor to the Pi without changing anything else. It is a **Show the wall** button in Home Assistant and on the remote, and an action the Pi's button can be given (a long press, say). It also goes out:

- **with every screen on.** Whenever the wall turns the screen on, it also takes the input. That ends most casts by itself: when the room empties, auto presence turns the screen off, and the next time someone comes in, the wall comes back on the Pi's input;
- **with a share** (W.1) or a camera (`set_camera`), so they show even if the monitor was on one of its own apps.

The app sends it by whichever route the display has: through Home Assistant if the display has a `monitor` block (§1.3), otherwise to the agent as `WALL` on `pi/screen/set`.

### 1.2 The CEC route (C.1)

With the `cec` screen back end (if H.1 finds the M80F supports CEC):

- `screen.cec.take_input` (on by default with `cec`) sends CEC **Active Source** after `on`.
- The `WALL` payload on `pi/screen/set` sends only Active Source, without the power change.
- **Knowing the wall is hidden.** When a CEC TV switches to one of its own apps, it should announce that on the bus (`Active Source` from the TV itself, or `Routing Change`). H.1 found that the M80F does, with Active Source, Routing Change and Set Stream Path ([hardware findings](hardware-findings.md#h1-the-monitor-hw-probe-screen)). So the agent can publish `pi/screen/input` (`wall` or `other`, retained). The topic is in the contract and the app reads it since C.1, but the agent doesn't publish it yet.
- While the panel is meant to be off, `WALL` is skipped, because Active Source wakes some monitors; the next `on` takes the input anyway. With the `black` and `output` back ends it does nothing.

### 1.3 The Home Assistant route (C.1a)

The M80F can be added to Home Assistant as a `media_player`. Which integration matters, because they don't all do the same things. As far as can be told without the monitor in hand (nobody reports trying an M80F, and an M8 owner on the HA forum uses the built-in one):

| Integration | Switch to the Pi | Off | On | Reports the input someone else chose | Notes |
|---|---|---|---|---|---|
| **Samsung Smart TV** (built in, local) | "HDMI" (its sources are only TV and HDMI) | Yes | Only by Wake-on-LAN | Probably not: the source shown is the last one HA chose | Enough if the Pi is on the monitor's only HDMI port. HA is retiring its implicit Wake-on-LAN, so turning on needs an automation on its `samsungtv.turn_on` trigger that sends the packet. |
| **SmartThings** (built in, through Samsung's cloud) | By name (`HDMI1`) | Yes | Yes, through the cloud | Yes | Needs the monitor in the SmartThings app. Works when the monitor is on Wi-Fi, which can defeat Wake-on-LAN. |
| **SamsungTV Smart** (community, from HACS) | Any remote key (`KEY_HDMI`), or SmartThings' `ST_HDMI1` | Yes | Wake-on-LAN, SmartThings, or Samsung's local IP control | Yes, with SmartThings | Also launches apps. Several maintained forks. |

The display's config gains an optional `monitor` block:

```yaml
displays:
  - id: kitchen
    name: Kitchen
    monitor:
      entity_id: media_player.kitchen_monitor  # the M80F in Home Assistant
      wall_source: HDMI       # the source that is the Pi, as the entity names it (HDMI, HDMI1, ...)
      power: true             # turn the monitor on and off with the wall's screen state
```

- **Show the wall** calls `media_player.select_source` with `wall_source`.
- **Power** (`power: true`): when the display's `screen` goes `on`, the app calls `media_player.turn_on`, waits for the entity to be `on` (up to 20 seconds), then selects `wall_source`. When it goes `off`, it calls `media_player.turn_off`. It reads the entity's state first and only calls `turn_on` on a monitor that is off, and `turn_off` on one that is on, because some Samsung sets toggle power with one key and would otherwise be turned the wrong way. This is a screen route alongside the agent's `black`, `cec` and `output` back ends, for a monitor that doesn't answer CEC: the agent then stays on `black`, so the two don't fight, and `doctor` and the settings page warn if both `cec` and `monitor.power` are on. They know from two retained topics: the agent says its back end on `pi/screen/backend` (`black`, `cec` or `output`), and the app says who switches the power on `pi/screen/route` (`homeassistant` when `monitor.power` is on, `agent` otherwise). The agent only warns, and changes nothing. The display page still goes black on `off`, as it does with every back end.
- **Knowing the wall is hidden.** The app watches the entity (through the Home Assistant WebSocket the timers already use, or by reading it every 30 seconds without one). While it is `on` and its `source` isn't `wall_source`, the monitor is showing something else, and its `app_name` (where the integration gives one) says what. This only counts when the integration reports the real source. With the built-in Samsung Smart TV integration, which shows the last source HA chose, `monitor.track_input: false` turns it off, and H.1's notes say which integrations to trust.
- The service calls go through the app's existing `homeassistant` block and its token, and failures are logged with the entity id and never the token. Nothing new is secret, so the settings routes and their secrets checks are unchanged apart from listing the new fields.

### 1.4 What the wall does with "hidden"

From either route, the display state gains `monitor_input`: `wall`, `other` or `null` (unknown), with the app's name when there is one. Home Assistant gets a "Showing the wall" binary sensor, and the remote shows "The monitor is showing YouTube" (or "something else") with Show the wall beside it. The app doesn't switch back on its own while someone may be watching. It only does so when the screen comes on again (§1.1), or when someone or an automation asks. Whether it should also switch back after presence has seen nobody for a while is an open question (§9).

### 1.5 Checking the M80F (H.1)

`hw-probe screen` gains the CEC checks: whether Active Source switches the M80F back from Google Cast, AirPlay and its own apps, and what it says on the bus when it switches away. The Home Assistant checks can't be part of `hw-probe`, which has no Home Assistant, so they are a short manual list in H.1's report:

1. Does the built-in Samsung Smart TV integration find the M80F, switch it to HDMI from YouTube, and turn it off? Does its `source` change when someone else switches input?
2. Does the M80F appear in SmartThings, and does that integration report the input and turn it on from standby?
3. Does the M80F's network menu have Wake-on-LAN (or "Power on with mobile"), and does it work on Ethernet and on Wi-Fi?

The answers choose the README's recommended setup and the defaults of C.1a. Without CEC or Home Assistant, the README says to use the monitor's remote. Either way, the README's casting section says how to cast to the monitor, and to give it a name that isn't confused with the wall's own AirPlay receiver, if that is set up.

---

## 2. Why the Pi can't be a Google Cast target

A Cast sender (the YouTube app, Google Photos, Immich, Chrome, Android's Cast screen) checks the receiver before it sends anything. The receiver must answer a challenge with a key whose certificate chains to Google's Cast root. Google gives those certificates only to makers of certified hardware, through its Cast partner program, and each one is tied to a device. So:

- **Google's own open-source receiver code** ([Open Screen](https://chromium.googlesource.com/openscreen/+/HEAD/cast/docs/USING.md)'s `cast_receiver`) runs on Linux, but only with a self-made developer certificate, which only a desktop Chrome started with a special flag will accept. Phones and apps won't.
- **The projects that do work with phones** get past the check with signatures or keys taken from commercial receiver apps. That isn't something to ship in this repo. It is someone else's credential, and Google can revoke it at any time.
- **Android TV on the Pi** would replace the whole OS (and so the kiosk), and an uncertified build doesn't legitimately have Cast either.
- **Miracast** (Android's older screen mirroring) has no maintained Linux receiver, and recent Android phones mostly no longer offer it.

### 2.1 What else was looked at

| Option | What it gives | Plan |
|---|---|---|
| **Share to the wall** | Any photo from a phone, on the wall, in the wall's own photo frame, without switching the monitor's input. | **A full feature:** [share-to-wall-plan.md](share-to-wall-plan.md). |
| **A YouTube "Cast to TV" receiver** | YouTube's TV pairing protocol (DIAL and the "lounge" API, which smart TVs used before Cast) can be answered by open-source code ([yt-cast-receiver](https://www.npmjs.com/package/yt-cast-receiver)), with the wall's Chromium playing the video. | **Backlog.** The protocol is unofficial and the library calls itself work in progress, and casting YouTube to the M80F already works. |
| **Spotify Connect** ([librespot](https://github.com/librespot-org/librespot)) | The wall as a Spotify speaker from any phone, in Docker. | **Backlog.** Unofficial too, and needs Spotify Premium. |
| **AirPlay from Android** | Third-party apps (LocalCast, AllCast, the open-source Lampan) can send files from an Android phone to an AirPlay receiver, but YouTube, Google Photos and Immich can't. | Nothing to build. The Pi's AirPlay receivers (§3 onwards) would accept them, but share to the wall does the same job better. |
| **A Google TV Streamer** on the M80F's second input | Real Google Cast, through another box. | Not needed now that the M80F has Cast. |

---

## 3. AirPlay on the Pi (optional): what it looks like

This part, and every section after it up to the pull requests, is **optional**. It is for a household with iPhones that wants a cast to stay inside the wall: the screen wakes and is held on, the code and a Now playing card show on the wall, and the calendar comes back by itself when the cast ends. Without it, iPhones cast to the M80F's own AirPlay 2, and C.1 brings the wall back.

1. Someone opens Control Centre on an iPhone, taps Screen Mirroring and picks **Kitchen wall**. The first time, the wall shows a four-digit code to type in. After that the phone is remembered.
2. If the screen was off it comes on, and the phone's screen fills the wall, over the calendar. Presence can't turn the screen off while that lasts.
3. They stop mirroring. The picture goes, the calendar is there again, and the usual presence timer starts.

Music works the same way: AirPlay a song to **Kitchen wall** and it plays through the M80F's speakers. A small "Now playing" card with the title, the artist and the cover shows on the wall, in a corner, and the calendar stays in view. With the optional speaker receiver (§6), **Kitchen wall speaker** also turns up in the Home app and in the AirPlay list next to HomePods, and plays in sync with them.

Home Assistant sees all of it: a "Casting" binary sensor, a "Now playing" sensor and the cover as an image, so an automation can, for example, dim the lights when mirroring starts.

---

## 4. The parts

| Part | Where | Docker? | Why |
|---|---|---|---|
| **UxPlay**, the AirPlay screen receiver | Service `airplay`, profile `airplay` | **Yes**, a new image `pi-uxplay` | It needs the host network (§7), the kiosk's Wayland and PipeWire sockets, and the GPU and video decoder nodes. All of that maps onto Compose the same way as the agent's devices do. |
| **Shairport Sync**, the AirPlay 2 speaker (optional) | Service `airplay-speaker`, profile `airplay-speaker` | **Yes**, the project's own image, pinned | The official image already supports AirPlay 2, PipeWire and a metadata pipe. |
| **PipeWire**, the Pi's sound server | The kiosk user's session | **No**, scripted by `kiosk/setup.sh --audio` | Pi OS Lite has no sound server, and two receivers can't share the HDMI audio device without one. It belongs to the logged-in session on the Pi's own screen, like `labwc`, so it lives where the kiosk does. |
| **A `labwc` window rule** for UxPlay's window | `kiosk/` | **No**, scripted by `setup.sh` | It is part of the compositor's config. |
| **Cast state** (what is playing, the pairing code) | `pi-agent`, from files the receivers write to a shared volume | Already in Docker (D.1) | The agent already owns `pi/*` on MQTT and HA discovery, and holds the only copy of the MQTT login. |
| **What the wall does about it** (wake the screen, hold it on, Now playing, the code) | `calendar-app` | Already in Docker | The app owns the state (architecture §2). |

So everything new on the Pi runs in Docker apart from two small, scripted changes to the kiosk, which stays native for the reasons in [pi-docker-plan.md](pi-docker-plan.md) §1. **Fallback:** if H.6 finds that UxPlay can't drive the screen reliably from a container (for example, the Pi 4's zero-copy video path fails across the container boundary), C.3 instead installs Debian's `uxplay` package with `setup.sh --airplay` as a user service in the kiosk session. Everything after C.3 works the same either way, because it only reads the files UxPlay writes.

---

## 5. The screen receiver: UxPlay

UxPlay implements AirPlay mirroring, AirPlay audio and, with `-hls`, video from the YouTube app's AirPlay button. It draws with GStreamer, so on the Pi it is a Wayland window on the kiosk's `labwc`, above Chromium.

### 5.1 The image

`ghcr.io/kallb123/wall-display/pi-uxplay`, published by `publish.yml` with the other Pi images (arm64 and amd64, the same tags):

- **Base:** `debian:trixie-slim`, for GStreamer 1.26. (The Pi 4's hardware decoder needs GStreamer 1.22 or later.)
- **UxPlay** built in a first stage from a pinned release tag. 1.74 or later, because it brings its own mDNS responder, so the container needs no D-Bus or Avahi socket from the host (§7 says why mDNS matters). Debian's own package is older and is built for Avahi. 1.74 was marked experimental when this plan was written. If it still is when C.3 lands, C.3 uses the last stable release, built for Avahi, with the D-Bus socket mounted read-only as the speaker does (§6).
- **GStreamer plugins:** base; good (with `v4l2`, the Pi 4's hardware decoder); bad (with `waylandsink`); `libav` (software H.264 for the Pi 5); and the PipeWire plugin.
- **User:** uid and gid **10004**, after the same kind of entrypoint as the agent's (D.1): it collects the groups of the nodes the service uses (`video`, `render`) and drops to that user with `setpriv`, no capabilities and `no-new-privileges`.
- **A small supervisor** (`wallcal-uxplay`, a shell or Python script in the image) starts UxPlay with options built from the environment, writes its state for the agent (§8.1), and restarts it if it exits.

### 5.2 Options, from `.env`

| UxPlay option | Set from | Default |
|---|---|---|
| `-n NAME -nh` | `WALLCAL_AIRPLAY_NAME` | The display id in title case plus "wall", such as "Kitchen wall" |
| `-fs -vs waylandsink` | Fixed | Fullscreen on the kiosk's compositor |
| `-as pipewiresink` | Fixed | Sound through the kiosk's PipeWire (§5.4) |
| Decoder | Chosen by the supervisor from `/proc/device-tree/model` | Pi 4: `-v4l2 -bt709` (the hardware decoder). Pi 5: `-avdec` (it has no H.264 decoder, and its CPU is fast enough). `WALLCAL_AIRPLAY_DECODER=hw\|sw` overrides it. |
| `-s WxH@R` | `WALLCAL_AIRPLAY_MAX` | Set from H.6's numbers. A guess until then: `1920x1080@30` on a Pi 4 and `2560x1440@60` on a Pi 5 |
| `-hls` | `WALLCAL_AIRPLAY_HLS` | On: the YouTube app's AirPlay button plays the video, not a mirror of the phone |
| `-p 7100` | Fixed | Fixed ports from 7100 rather than random ones, so a firewall can be set and `doctor` can check them. C.3 lists the exact ports in the README. |
| Access (§5.3) | `WALLCAL_AIRPLAY_ACCESS` | `pin` |
| `-ca FILE -md FILE -dacp FILE` | Fixed | Cover art, track metadata and the connected client, written to the shared volume for the agent (§8.1) |
| `-nohold` | `WALLCAL_AIRPLAY_TAKEOVER` | Off: someone else can't take over the wall in the middle of a mirror |

There is no `-h265`. The Pis' HEVC block isn't usable from GStreamer yet, and software HEVC is too slow, so the receiver offers H.264 only. iPhones still mirror at 1080p or 1440p with that.

### 5.3 Who can cast

The wall is in a family room, and a guest on the Wi-Fi shouldn't be able to put something on it unasked. `WALLCAL_AIRPLAY_ACCESS`:

- **`pin`** (the default): the first time a device connects, UxPlay makes a four-digit code, and the **wall shows it** (UxPlay only prints it to its log, so the supervisor reads it from there, §8.1). The device is then registered in a volume (UxPlay's `-reg`), so it isn't asked again. A registered device can be forgotten by deleting its line, and `doctor` lists them.
- **`password`**: a fixed password from `WALLCAL_AIRPLAY_PASSWORD` (`-pw`), for a wall that is often off when someone wants to cast.
- **`open`**: anyone on the network, as with most TVs.

### 5.4 Sound

`kiosk/setup.sh --audio` (C.2) installs `pipewire`, `pipewire-pulse` and `wireplumber`, which run as user services in the kiosk's session (the console auto-login starts the user's systemd). Its config:

- sends everything to the Pi's HDMI output, so it plays through the M80F's speakers. `--audio-device` can pick another output, such as a USB DAC or the Pi 4's headphone jack;
- caps the volume (`WALLCAL_MAX_VOLUME`, default 80 %), because a phone at full volume through a monitor in a quiet room is loud;
- **turns off every capture device.** The presence camera (P.7) may have a microphone, and nothing on the wall should be able to record sound, so WirePlumber is told to ignore all audio sources.

The containers reach PipeWire through its socket in the kiosk user's `/run/user/<uid>`, which the kiosk launcher already shares with the agent for the `output` screen back end ([pi-docker-plan.md](pi-docker-plan.md) §4.3). That ACL now covers a list of uids (`WALLCAL_KIOSK_SHARE_UIDS`, default `10001 10004 10005`), and it gives each one only the sockets it needs: the Wayland socket to the agent and UxPlay, the PipeWire socket to UxPlay and the speaker.

Chromium plays through PipeWire too once it is installed. That changes nothing today, because the wall's videos have no sound track ([photo-video-plan.md](photo-video-plan.md) §1).

### 5.5 The window

UxPlay asks for a fullscreen window when a mirror starts and closes it when the mirror stops. A `labwc` window rule (C.2) matches it (by app id or title; H.6 records which) and keeps it fullscreen, on top, undecorated and focused. When it closes, Chromium is the only window again, in kiosk mode as before. Audio-only AirPlay opens no window. With `--compositor cage` the window still covers Chromium, because cage shows the newest window fullscreen, but the rule doesn't apply. The README says so.

### 5.6 Compose service

```yaml
airplay:
  image: ghcr.io/kallb123/wall-display/pi-uxplay:${WALLCAL_TAG:-latest}
  profiles: [airplay]
  network_mode: host            # mDNS and AirPlay's ports (§7)
  read_only: true
  tmpfs: [/tmp]
  cap_drop: [ALL]
  cap_add: [SETUID, SETGID]     # the entrypoint only, as for the agent
  security_opt: [no-new-privileges:true]
  init: true
  volumes:
    - /dev:/dev:ro
    - ${WALLCAL_KIOSK_RUNTIME_DIR:-/run/user/1000}:/run/kiosk:ro   # Wayland and PipeWire sockets
    - cast:/run/wallcal-cast     # state for the agent (§8.1)
    - airplay-registry:/var/lib/uxplay
  device_cgroup_rules:
    - 'c 226:* rw'               # /dev/dri, for waylandsink
    - 'c 81:* rw'                # Pi 4 only: the H.264 decoder (/dev/video10 to 12). See §9.
  restart: unless-stopped
```

Plus the same log limits as every other service. The agent mounts the `cast` volume read-only.

---

## 6. The speaker receiver: Shairport Sync (optional)

UxPlay handles music too, but through AirPlay's older protocol. It can't join a multi-room group, doesn't show up in the Home app and can't play in sync with HomePods. Shairport Sync is a full AirPlay 2 speaker, so a household that uses AirPlay for music around the house can add the wall as one more speaker.

- **Profile `airplay-speaker`.** Off by default, because two receivers mean two entries in the phone's AirPlay list: **Kitchen wall** (the screen) and **Kitchen wall speaker** (`WALLCAL_AIRPLAY_SPEAKER_NAME`). The README says which to pick when.
- **The project's image** (`mikebrady/shairport-sync`), pinned to a release and digest in the Compose file, so `docker compose pull` doesn't bring a new receiver unannounced. It already has AirPlay 2, PipeWire output and the metadata pipe. A config file (`pi/airplay-speaker.conf`, generated from `.env` by the supervisor's equivalent, a small entrypoint wrapper) sets the name, `-o pipewire`, the volume cap and the metadata pipe in the shared `cast` volume.
- **Host network**, as AirPlay 2 requires. Its timing companion, NQPTP, binds UDP ports 319 and 320, which are privileged. The service runs as uid **10005** (`user:`, the uid in the kiosk's ACL list for the PipeWire socket) with every capability dropped but `NET_BIND_SERVICE` and `SYS_NICE`, a read-only root and `no-new-privileges`. If C.6 finds NQPTP can't bind its ports that way, it runs as root with the same capabilities plus `DAC_OVERRIDE`, and nothing else changes. `doctor` warns if something else on the Pi already holds those ports, since only one NQPTP can run on a host.
- **mDNS through the host's Avahi.** Pi OS runs `avahi-daemon` (it is what answers `wallcal-pi.local`), and a second Avahi daemon in the container would fight it for the host name. So the service runs with `ENABLE_AVAHI=0` and talks to the host's Avahi over D-Bus, with `/run/dbus` mounted read-only. This is the one service that needs the D-Bus socket. It is optional, and the README says so.
- **No MQTT login.** Shairport Sync can publish to MQTT itself, but that would need a second copy of the broker password on the Pi and topics outside the contract. It writes to the metadata pipe instead, and the agent publishes (§8.1).

---

## 7. Why both receivers use the host network

AirPlay devices find each other with mDNS (multicast on the local network) and then talk on a handful of ports, some chosen per session. A container on Docker's bridge network can't send or receive the multicast, so it would never be found. An mDNS reflector could work around that, but it would add another moving part, and AirPlay 2's timing needs the real network as well. Both services therefore use `network_mode: host`, like every AirPlay receiver in Docker. What limits them instead:

- Neither has any capability beyond what's listed, and both have a read-only root.
- UxPlay runs as an unprivileged user that can only reach the kiosk's Wayland and PipeWire sockets, the GPU and the decoder.
- The access setting (§5.3) decides who can connect at all.
- UxPlay's fixed ports (`-p`) mean a host firewall can allow exactly those, plus 5353 UDP for mDNS. The README lists them.

---

## 8. Cast state: agent, app and Home Assistant

### 8.1 From the receivers to the agent

The agent and the receivers share a volume, `cast`, mounted at `/run/wallcal-cast` (the agent mounts it read-only):

| File | Written by | Holds |
|---|---|---|
| `uxplay.json` | The UxPlay supervisor | `active`, `kind` (`mirror`, `video` or `audio`), `since`, and `pin` while a code is waiting to be typed. Written atomically (write and rename) on every change. The supervisor works it out from UxPlay's own files (the `-dacp` file exists while a client is connected) and from its log lines (mirroring started or stopped, HLS started, the pairing code). The log lines it reads are pinned in tests against the pinned UxPlay version, so a change in the next version fails CI rather than going quiet. |
| `uxplay.md`, `uxplay-cover.jpg` | UxPlay (`-md`, `-ca`) | The track's title, artist and album, and the cover. |
| `shairport-sync-metadata` | Shairport Sync | Its metadata pipe: play begin and end, the track's title, artist and album, and the cover, in Shairport Sync's documented format. |

The agent watches the folder (`inotify`, with a poll every few seconds as a backstop) and parses both formats. A receiver that isn't running just means no files, and the agent publishes nothing about it. Nothing here needs the agent to know about Docker, and none of it runs on the agent's main loop.

### 8.2 MQTT

New topics under the display's base, added to `contracts/mqtt.json` and checked by both the Vitest and the pytest suites:

| Topic | Payload | Retained |
|---|---|---|
| `pi/cast/state` | JSON: `active` (true or false), `receiver` (`screen` or `speaker`, or null), `kind` (`mirror`, `video`, `audio`, or null), `since` (ISO time, or null). With both receivers busy, `screen` wins. Published on every change and on connect. | Yes |
| `pi/cast/now_playing` | JSON: `title`, `artist`, `album` (each a string or null), `has_art`. An empty retained message clears it when the music stops. | Yes |
| `pi/cast/art` | The cover, as JPEG or PNG bytes, at most 512 KB (bigger covers are scaled down). Cleared with the track. | Yes |
| `pi/cast/pin` | The pairing code, a four-digit string, while it is waiting; empty when it isn't. | No |

The client's device name ("Sam's iPhone") is never published: the topics say *that* someone is casting, not who.

### 8.3 Home Assistant

The agent's discovery adds a **Casting** binary sensor (with `receiver` and `kind` as attributes), a **Now playing** sensor ("Title, Artist", with the parts as attributes) and a **Now playing** MQTT image entity for the cover. [home-assistant.md](home-assistant.md) gets a section with an example automation.

### 8.4 What the wall does

A new built-in policy in the app, `server/control/cast.ts`, with an HA switch like the others (architecture §7.7). Under `policies.cast`:

- **A screen cast starts** (`receiver: screen`): the screen is turned on if it is off, **even in quiet hours**, because someone just asked for it. The auto presence wait is cancelled and held off while the cast lasts, and auto brightness's `screen_off` night action leaves the screen alone. Burn-in shifting (PR 5.3) pauses. The display page is told it is covered, so it pauses photo crossfades and videos and does no work nobody can see.
- **A screen cast ends:** the presence wait starts from that moment, as if the screen had just been turned on (architecture §7.7's "switched on with nobody there"). The display page resumes.
- **Music** (`kind: audio`): the screen is left as it is (`wake_for_audio: false` by default). If the screen is on, a **Now playing** card shows: title, artist and cover, in the bottom corner the overlay pill doesn't use. It is drawn in both styles (Soft and Classic, PR 5.7a) and both orientations, and it goes 10 seconds after the music stops. `now_playing: false` turns the card off.
- **A pairing code** shows large in the middle of the wall, over everything, for as long as UxPlay waits for it. If the screen is off it comes on. This is what makes `pin` usable.

Each of these goes through the same command handler as every other input, and is logged. The remote shows a "Casting" chip while a screen cast is on. Turning the policy off in HA leaves the code and the card on (they're display features, not decisions about the screen) but stops the screen changes.

---

## 9. Risks and open questions

| Risk | Mitigation |
|---|---|
| Mirroring stutters on the Pi, or slows the calendar behind it | H.6 measures it on a Pi 4 (hardware decode) and a Pi 5 (software) at 1080p and 1440p, with the kiosk running. The display pauses its own work while covered (§8.4). `WALLCAL_AIRPLAY_MAX` lowers the resolution. |
| The Pi 4's decoder and a webcam share a device major (81), so the cgroup rule that lets UxPlay decode also lets it open the camera | UxPlay's user only gets the `video` group if it is on a Pi 4. D.2's `doctor` and H.6 record the decoder's minors (`/dev/video10` to `12` on current kernels). If they are stable, the rule names them (`c 81:10 rw` and so on) instead of `81:*`. On a Pi 5 there is no rule for 81 at all. |
| Apple changes AirPlay and UxPlay stops working with a new iOS | UxPlay uses AirPlay 2's "legacy" protocol, which iOS still supports but may drop. The receivers are optional profiles, so the rest of the wall doesn't care. Pinned versions, and an upgrade is `docker compose pull`. |
| UxPlay's built-in mDNS responder clashes with the host's Avahi | H.6 checks it. If it does, C.3 builds UxPlay for Avahi instead and mounts the D-Bus socket read-only, as the speaker does (§6). |
| UxPlay's log lines change in a new version, so the state goes wrong | They are pinned in tests against the pinned version (§8.1). The `-dacp` file alone still says whether a client is connected. |
| UxPlay and Shairport Sync parse untrusted network input in C | Unprivileged (UxPlay), no capabilities beyond the listed ones, read-only roots, only the sockets they need, and the access setting. Pinned releases, updated with the images. |
| Two receivers confuse people | The speaker is off by default and named differently. The README explains which to pick. |
| The M80F's own AirPlay has a confusingly similar name | The README says to rename one or the other (the M80F's in its settings). |
| CEC doesn't work with the M80F | The Home Assistant route (C.1a) switches the input and the power without it. H.1 checks both before the README recommends one. |
| The Home Assistant route depends on an integration that may not report the input, or a cloud | The built-in integration is local but may only know the last source HA chose, so input tracking can be turned off. SmartThings reports the input but goes through Samsung's cloud. The README says which to pick for what, from H.1. A Home Assistant that is down means no switching that way, and the wall still works. |
| A Pi without PipeWire (an existing kiosk, set up before `--audio`) | `doctor` checks for the socket and says to run `setup.sh --audio`. UxPlay still mirrors without sound. |
| Protected video (Apple TV app) and Netflix don't play | They can't on any open-source receiver. The README points to the M80F's own AirPlay for those, and C.1 brings the wall back afterwards. |

Open questions:

- Should a phone that is registered (§5.3) be able to mirror while the screen is off in quiet hours, or should quiet hours win? This plan lets the cast win, since someone asked for it.
- Is a "Now playing" card wanted on the photo frame view, or only on the calendar views?
- Should the wall take the screen back on its own after a cast to the M80F, for example once presence has seen nobody for a while, rather than only when the screen next comes on? It can't tell when the cast ends, so this plan leaves that to the presence cycle and to Show the wall.
- Are the Pi's AirPlay receivers worth building at all, given that the M80F does AirPlay 2? They are what keeps an iPhone cast inside the wall, but they are a lot of moving parts for that.

---

## 10. Pull requests

**Tracking:** [#140](https://github.com/Kallb123/Wall-Display/issues/140). Tick the PRs there as they merge.

| PR | Title | Size | Contents |
|---|---|---|---|
| C.1 | Show the wall, and the CEC route | S | The `show_wall` command, sent with every screen on, with W.1's shares and with `set_camera`, by the display's route. **Show the wall** in HA, on the remote and as a button action. The agent's `screen.cec.take_input` (Active Source after `on`) and the `WALL` payload, in the contract. If H.1 finds the M80F announces switching away: `pi/screen/input`. The `monitor_input` state, the "Showing the wall" HA sensor and the remote's line. H.1 gains the CEC checks and the manual Home Assistant list (§1.5). The README's casting section. |
| C.1a | The monitor through Home Assistant | M | The display's `monitor` block (`entity_id`, `wall_source`, `power`, `track_input`) and its settings. Show the wall by `media_player.select_source`; screen power by `turn_on` and `turn_off`, reading the state first and selecting the Pi's input once on; watching the entity's `source` and `app_name` for `monitor_input`. `doctor` and the settings page warn when both `cec` and `monitor.power` are on. Vitest against a fake Home Assistant (the timers' and weather's test pattern), e2e for the settings routes. The README's setup for each of the three integrations, as H.1 found them. |
| H.6 | AirPlay probe | S | On a Pi 4 and a Pi 5 running the kiosk: Debian's `uxplay` installed natively and from the C.3 image, mirroring from an iPhone and an iPad at 1080p and 1440p, the YouTube app with `-hls`, Photos, Music and Safari. Records latency, dropped frames, CPU and memory with Chromium behind, the window's app id and whether `labwc` puts it on top, audio through PipeWire to the M80F's speakers, and the decoder's device minors. The findings go in `docs/hardware-findings.md` and choose C.3's defaults and whether the fallback (§4) is needed. |
| C.2 | Sound and the cast window in the kiosk | S | `setup.sh --audio [--audio-device NAME]`: PipeWire, `pipewire-pulse` and WirePlumber for the kiosk user, HDMI as the default output, the volume cap, and capture devices turned off. The `labwc` window rule for UxPlay. The launcher's ACL generalised to `WALLCAL_KIOSK_SHARE_UIDS`, with each uid getting only its sockets. `kiosk/test` covers the options, the ACLs and the rule. |
| C.3 | AirPlay screen receiver | M | The `pi-uxplay` image (UxPlay from a pinned tag on `debian:trixie-slim`, the entrypoint, the supervisor), published for arm64 and amd64. The `airplay` service and profile in `pi/docker-compose.yml` and its `.env.example` lines. The access settings with the registry volume. `doctor` checks: the sockets, the decoder, the ports. The `pi-images` CI job builds it, runs it with no video or sound (`-vs 0 -as 0`), and checks that it advertises over mDNS and listens on its fixed ports. Checked on a Pi 4 and a Pi 5. |
| C.4 | Cast state in the agent | M | The UxPlay supervisor's `uxplay.json` (with tests of its log parsing against the pinned version's lines). The agent's watcher for the `cast` volume, `pi/cast/*` in `contracts/mqtt.json`, publishing and clearing them, and the HA discovery for the three entities. pytest with recorded files and log lines, and a contract test. |
| C.5 | The wall reacts to casting | M | `policies.cast` in the config and its HA switch. `server/control/cast.ts`: wake, hold, quiet hours and the presence wait at the end (and `WALL`, once C.1 is in). The display's covered state (paused crossfades and videos). The Now playing card and the pairing code overlay, in Soft and Classic, landscape and portrait, with visual tests. The remote's Casting chip. The Home Assistant docs. |
| C.6 | AirPlay 2 speaker | S | The `airplay-speaker` service and profile with the pinned `mikebrady/shairport-sync` image, the config generated from `.env`, `ENABLE_AVAHI=0` and the D-Bus socket, the capabilities, and the metadata pipe. The agent's parser for Shairport Sync's metadata format, with recorded fixtures. `doctor` checks for ports 319 and 320 and for Avahi. Checked on a Pi with a HomePod in the same group. |

**Order.** C.1 first and on its own: it needs only PR 3.2's `cec` back end and H.1, and it is what makes the M80F's own casting usable. C.1a after it, and it doesn't need CEC to work, so if H.1 finds the M80F ignores CEC, C.1 still brings the command and the state and C.1a does the switching. The AirPlay PRs are optional and come after, if wanted: H.6 first, because it chooses C.3's defaults and whether the fallback is needed, with C.2 alongside it. C.3 needs D.2 (the Pi's Compose stack and the entrypoint pattern). Then C.4, then C.5. C.6 needs C.4. The README sections come with each PR. D.5's "Docker first" rewrite of the READMEs includes the casting profiles if they are in by then.

**Exit criteria.** C.1 and C.1a: after casting from YouTube, Google Photos or Immich on an Android phone to the M80F, Show the wall (from HA, the remote or the button) brings the wall back, by CEC or through Home Assistant, and so does the screen coming back on with presence after it went off. With `monitor.power`, the monitor itself goes into standby when the wall's screen goes off and comes back on the Pi's input. Where the integration reports the input, the remote says what the monitor is showing. The AirPlay PRs, if built: on a Pi set up as in [pi-docker-plan.md](pi-docker-plan.md), adding `airplay` to `COMPOSE_PROFILES` and running `setup.sh --audio` once: an iPhone finds **Kitchen wall**, pairs with the code shown on the wall, and mirrors with sound and no visible stutter. The screen wakes for it and presence leaves it on until the mirror ends. Music shows the Now playing card, and HA shows the casting state and the cover. Adding `airplay-speaker` puts the wall in the Home app as a speaker that plays in sync with a HomePod. No receiver can open the presence camera or a microphone.

---

## 11. Docs to update as the PRs land

- [pi-docker-plan.md](pi-docker-plan.md): the two profiles in §1, §2's `.env` and §4.3's ACL (done in this plan's PR, so the two plans agree).
- [architecture.md](architecture.md): §8.3 (CEC Active Source, Show the wall and the Home Assistant route), §7.1 (`show_wall` and `monitor_input`), §7.3 (`pi/screen/input`), §7.4 (the Showing the wall sensor), and with the AirPlay PRs §2 (the receivers on the Pi), §7.3 (the `pi/cast/*` topics), §7.7 (the cast policy) and §8.1.
- [home-assistant.md](home-assistant.md): adding the M80F with each Samsung integration, the `monitor` block, Show the wall and the Showing the wall sensor, and, with the AirPlay PRs, the casting entities and an example automation.
- [kiosk/README.md](../kiosk/README.md): `--audio`, the window rule and the uid list.
- [pi-agent/README.md](../pi-agent/README.md): the `cast` volume, the topics and `screen.cec.take_input`.
- The root [README.md](../README.md): "Casting to the wall": cast to the M80F, Show the wall, and, if the AirPlay profiles are built, which receiver to pick and the firewall ports.
