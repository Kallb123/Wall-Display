# Casting to the wall: AirPlay, and why not Google Cast

Could the Pi behind the wall be something you cast to from a phone, like a TV? This plan answers that, then sets out how to build it.

**Short answer**

| Target | On the Pi? | How |
|---|---|---|
| **AirPlay**: screen mirroring, video from apps that support it, music | **Yes**, in Docker | [UxPlay](https://github.com/FDH2/UxPlay) for the screen, and optionally [Shairport Sync](https://github.com/mikebrady/shairport-sync) as an AirPlay 2 speaker. Both are open source, maintained, run on a Pi 4 and a Pi 5, and fit the Pi's Compose project ([pi-docker-plan.md](pi-docker-plan.md)) as two new profiles. |
| **Google Cast** (Chromecast) | **No** | Phones and apps only cast to a receiver that proves it is a real Cast device with a certificate Google issues to the hardware maker. No open-source receiver has one. §7 explains this and lists what Android phones can use instead. The best of those is the M80F itself, and PR C.6 makes it work with the wall. |

This plan adds the **Casting track** (PRs C.1 to C.6) and one probe (H.6) to the [implementation plan](implementation-plan.md#casting-track).

---

## 1. What casting to the wall looks like

1. Someone opens Control Centre on an iPhone, taps Screen Mirroring and picks **Kitchen wall**. The first time, the wall shows a four-digit code to type in. After that the phone is remembered.
2. If the screen was off it comes on, and the phone's screen fills the wall, over the calendar. Presence can't turn the screen off while that lasts.
3. They stop mirroring. The picture goes, the calendar is there again, and the usual presence timer starts.

Music works the same way: AirPlay a song to **Kitchen wall** and it plays through the M80F's speakers. A small "Now playing" card with the title, the artist and the cover shows on the wall, in a corner, and the calendar stays in view. With the optional speaker receiver (§4), **Kitchen wall speaker** also turns up in the Home app and in the AirPlay list next to HomePods, and plays in sync with them.

Home Assistant sees all of it: a "Casting" binary sensor, a "Now playing" sensor and the cover as an image, so an automation can, for example, dim the lights when mirroring starts.

---

## 2. The parts

| Part | Where | Docker? | Why |
|---|---|---|---|
| **UxPlay**, the AirPlay screen receiver | Service `airplay`, profile `airplay` | **Yes**, a new image `pi-uxplay` | It needs the host network (§5), the kiosk's Wayland and PipeWire sockets, and the GPU and video decoder nodes. All of that maps onto Compose the same way as the agent's devices do. |
| **Shairport Sync**, the AirPlay 2 speaker (optional) | Service `airplay-speaker`, profile `airplay-speaker` | **Yes**, the project's own image, pinned | The official image already supports AirPlay 2, PipeWire and a metadata pipe. |
| **PipeWire**, the Pi's sound server | The kiosk user's session | **No**, scripted by `kiosk/setup.sh --audio` | Pi OS Lite has no sound server, and two receivers can't share the HDMI audio device without one. It belongs to the logged-in session on the Pi's own screen, like `labwc`, so it lives where the kiosk does. |
| **A `labwc` window rule** for UxPlay's window | `kiosk/` | **No**, scripted by `setup.sh` | It is part of the compositor's config. |
| **Cast state** (what is playing, the pairing code) | `pi-agent`, from files the receivers write to a shared volume | Already in Docker (D.1) | The agent already owns `pi/*` on MQTT and HA discovery, and holds the only copy of the MQTT login. |
| **What the wall does about it** (wake the screen, hold it on, Now playing, the code) | `calendar-app` | Already in Docker | The app owns the state (architecture §2). |

So everything new on the Pi runs in Docker apart from two small, scripted changes to the kiosk, which stays native for the reasons in [pi-docker-plan.md](pi-docker-plan.md) §1. **Fallback:** if H.6 finds that UxPlay can't drive the screen reliably from a container (for example, the Pi 4's zero-copy video path fails across the container boundary), C.2 instead installs Debian's `uxplay` package with `setup.sh --airplay` as a user service in the kiosk session. Everything after C.2 works the same either way, because it only reads the files UxPlay writes.

---

## 3. The screen receiver: UxPlay

UxPlay implements AirPlay mirroring, AirPlay audio and, with `-hls`, video from the YouTube app's AirPlay button. It draws with GStreamer, so on the Pi it is a Wayland window on the kiosk's `labwc`, above Chromium.

### 3.1 The image

`ghcr.io/kallb123/wall-display/pi-uxplay`, published by `publish.yml` with the other Pi images (arm64 and amd64, the same tags):

- **Base:** `debian:trixie-slim`, for GStreamer 1.26. (The Pi 4's hardware decoder needs GStreamer 1.22 or later.)
- **UxPlay** built in a first stage from a pinned release tag. 1.74 or later, because it brings its own mDNS responder, so the container needs no D-Bus or Avahi socket from the host (§5 says why mDNS matters). Debian's own package is older and is built for Avahi. 1.74 was marked experimental when this plan was written. If it still is when C.2 lands, C.2 uses the last stable release, built for Avahi, with the D-Bus socket mounted read-only as the speaker does (§4).
- **GStreamer plugins:** base; good (with `v4l2`, the Pi 4's hardware decoder); bad (with `waylandsink`); `libav` (software H.264 for the Pi 5); and the PipeWire plugin.
- **User:** uid and gid **10004**, after the same kind of entrypoint as the agent's (D.1): it collects the groups of the nodes the service uses (`video`, `render`) and drops to that user with `setpriv`, no capabilities and `no-new-privileges`.
- **A small supervisor** (`wallcal-uxplay`, a shell or Python script in the image) starts UxPlay with options built from the environment, writes its state for the agent (§6.1), and restarts it if it exits.

### 3.2 Options, from `.env`

| UxPlay option | Set from | Default |
|---|---|---|
| `-n NAME -nh` | `WALLCAL_AIRPLAY_NAME` | The display id in title case plus "wall", such as "Kitchen wall" |
| `-fs -vs waylandsink` | Fixed | Fullscreen on the kiosk's compositor |
| `-as pipewiresink` | Fixed | Sound through the kiosk's PipeWire (§3.4) |
| Decoder | Chosen by the supervisor from `/proc/device-tree/model` | Pi 4: `-v4l2 -bt709` (the hardware decoder). Pi 5: `-avdec` (it has no H.264 decoder, and its CPU is fast enough). `WALLCAL_AIRPLAY_DECODER=hw\|sw` overrides it. |
| `-s WxH@R` | `WALLCAL_AIRPLAY_MAX` | Set from H.6's numbers. A guess until then: `1920x1080@30` on a Pi 4 and `2560x1440@60` on a Pi 5 |
| `-hls` | `WALLCAL_AIRPLAY_HLS` | On: the YouTube app's AirPlay button plays the video, not a mirror of the phone |
| `-p 7100` | Fixed | Fixed ports from 7100 rather than random ones, so a firewall can be set and `doctor` can check them. C.2 lists the exact ports in the README. |
| Access (§3.3) | `WALLCAL_AIRPLAY_ACCESS` | `pin` |
| `-ca FILE -md FILE -dacp FILE` | Fixed | Cover art, track metadata and the connected client, written to the shared volume for the agent (§6.1) |
| `-nohold` | `WALLCAL_AIRPLAY_TAKEOVER` | Off: someone else can't take over the wall in the middle of a mirror |

There is no `-h265`. The Pis' HEVC block isn't usable from GStreamer yet, and software HEVC is too slow, so the receiver offers H.264 only. iPhones still mirror at 1080p or 1440p with that.

### 3.3 Who can cast

The wall is in a family room, and a guest on the Wi-Fi shouldn't be able to put something on it unasked. `WALLCAL_AIRPLAY_ACCESS`:

- **`pin`** (the default): the first time a device connects, UxPlay makes a four-digit code, and the **wall shows it** (UxPlay only prints it to its log, so the supervisor reads it from there, §6.1). The device is then registered in a volume (UxPlay's `-reg`), so it isn't asked again. A registered device can be forgotten by deleting its line, and `doctor` lists them.
- **`password`**: a fixed password from `WALLCAL_AIRPLAY_PASSWORD` (`-pw`), for a wall that is often off when someone wants to cast.
- **`open`**: anyone on the network, as with most TVs.

### 3.4 Sound

`kiosk/setup.sh --audio` (C.1) installs `pipewire`, `pipewire-pulse` and `wireplumber`, which run as user services in the kiosk's session (the console auto-login starts the user's systemd). Its config:

- sends everything to the Pi's HDMI output, so it plays through the M80F's speakers. `--audio-device` can pick another output, such as a USB DAC or the Pi 4's headphone jack;
- caps the volume (`WALLCAL_MAX_VOLUME`, default 80 %), because a phone at full volume through a monitor in a quiet room is loud;
- **turns off every capture device.** The presence camera (P.7) may have a microphone, and nothing on the wall should be able to record sound, so WirePlumber is told to ignore all audio sources.

The containers reach PipeWire through its socket in the kiosk user's `/run/user/<uid>`, which the kiosk launcher already shares with the agent for the `output` screen back end ([pi-docker-plan.md](pi-docker-plan.md) §4.3). That ACL now covers a list of uids (`WALLCAL_KIOSK_SHARE_UIDS`, default `10001 10004 10005`), and it gives each one only the sockets it needs: the Wayland socket to the agent and UxPlay, the PipeWire socket to UxPlay and the speaker.

Chromium plays through PipeWire too once it is installed. That changes nothing today, because the wall's videos have no sound track ([photo-video-plan.md](photo-video-plan.md) §1).

### 3.5 The window

UxPlay asks for a fullscreen window when a mirror starts and closes it when the mirror stops. A `labwc` window rule (C.1) matches it (by app id or title; H.6 records which) and keeps it fullscreen, on top, undecorated and focused. When it closes, Chromium is the only window again, in kiosk mode as before. Audio-only AirPlay opens no window. With `--compositor cage` the window still covers Chromium, because cage shows the newest window fullscreen, but the rule doesn't apply. The README says so.

### 3.6 Compose service

```yaml
airplay:
  image: ghcr.io/kallb123/wall-display/pi-uxplay:${WALLCAL_TAG:-latest}
  profiles: [airplay]
  network_mode: host            # mDNS and AirPlay's ports (§5)
  read_only: true
  tmpfs: [/tmp]
  cap_drop: [ALL]
  cap_add: [SETUID, SETGID]     # the entrypoint only, as for the agent
  security_opt: [no-new-privileges:true]
  init: true
  volumes:
    - /dev:/dev:ro
    - ${WALLCAL_KIOSK_RUNTIME_DIR:-/run/user/1000}:/run/kiosk:ro   # Wayland and PipeWire sockets
    - cast:/run/wallcal-cast     # state for the agent (§6.1)
    - airplay-registry:/var/lib/uxplay
  device_cgroup_rules:
    - 'c 226:* rw'               # /dev/dri, for waylandsink
    - 'c 81:* rw'                # Pi 4 only: the H.264 decoder (/dev/video10 to 12). See §8.
  restart: unless-stopped
```

Plus the same log limits as every other service. The agent mounts the `cast` volume read-only.

---

## 4. The speaker receiver: Shairport Sync (optional)

UxPlay handles music too, but through AirPlay's older protocol. It can't join a multi-room group, doesn't show up in the Home app and can't play in sync with HomePods. Shairport Sync is a full AirPlay 2 speaker, so a household that uses AirPlay for music around the house can add the wall as one more speaker.

- **Profile `airplay-speaker`.** Off by default, because two receivers mean two entries in the phone's AirPlay list: **Kitchen wall** (the screen) and **Kitchen wall speaker** (`WALLCAL_AIRPLAY_SPEAKER_NAME`). The README says which to pick when.
- **The project's image** (`mikebrady/shairport-sync`), pinned to a release and digest in the Compose file, so `docker compose pull` doesn't bring a new receiver unannounced. It already has AirPlay 2, PipeWire output and the metadata pipe. A config file (`pi/airplay-speaker.conf`, generated from `.env` by the supervisor's equivalent, a small entrypoint wrapper) sets the name, `-o pipewire`, the volume cap and the metadata pipe in the shared `cast` volume.
- **Host network**, as AirPlay 2 requires. Its timing companion, NQPTP, binds UDP ports 319 and 320, which are privileged. The service runs as uid **10005** (`user:`, the uid in the kiosk's ACL list for the PipeWire socket) with every capability dropped but `NET_BIND_SERVICE` and `SYS_NICE`, a read-only root and `no-new-privileges`. If C.5 finds NQPTP can't bind its ports that way, it runs as root with the same capabilities plus `DAC_OVERRIDE`, and nothing else changes. `doctor` warns if something else on the Pi already holds those ports, since only one NQPTP can run on a host.
- **mDNS through the host's Avahi.** Pi OS runs `avahi-daemon` (it is what answers `wallcal-pi.local`), and a second Avahi daemon in the container would fight it for the host name. So the service runs with `ENABLE_AVAHI=0` and talks to the host's Avahi over D-Bus, with `/run/dbus` mounted read-only. This is the one service that needs the D-Bus socket. It is optional, and the README says so.
- **No MQTT login.** Shairport Sync can publish to MQTT itself, but that would need a second copy of the broker password on the Pi and topics outside the contract. It writes to the metadata pipe instead, and the agent publishes (§6.1).

---

## 5. Why both receivers use the host network

AirPlay devices find each other with mDNS (multicast on the local network) and then talk on a handful of ports, some chosen per session. A container on Docker's bridge network can't send or receive the multicast, so it would never be found. An mDNS reflector could work around that, but it would add another moving part, and AirPlay 2's timing needs the real network as well. Both services therefore use `network_mode: host`, like every AirPlay receiver in Docker. What limits them instead:

- Neither has any capability beyond what's listed, and both have a read-only root.
- UxPlay runs as an unprivileged user that can only reach the kiosk's Wayland and PipeWire sockets, the GPU and the decoder.
- The access setting (§3.3) decides who can connect at all.
- UxPlay's fixed ports (`-p`) mean a host firewall can allow exactly those, plus 5353 UDP for mDNS. The README lists them.

---

## 6. Cast state: agent, app and Home Assistant

### 6.1 From the receivers to the agent

The agent and the receivers share a volume, `cast`, mounted at `/run/wallcal-cast` (the agent mounts it read-only):

| File | Written by | Holds |
|---|---|---|
| `uxplay.json` | The UxPlay supervisor | `active`, `kind` (`mirror`, `video` or `audio`), `since`, and `pin` while a code is waiting to be typed. Written atomically (write and rename) on every change. The supervisor works it out from UxPlay's own files (the `-dacp` file exists while a client is connected) and from its log lines (mirroring started or stopped, HLS started, the pairing code). The log lines it reads are pinned in tests against the pinned UxPlay version, so a change in the next version fails CI rather than going quiet. |
| `uxplay.md`, `uxplay-cover.jpg` | UxPlay (`-md`, `-ca`) | The track's title, artist and album, and the cover. |
| `shairport-sync-metadata` | Shairport Sync | Its metadata pipe: play begin and end, the track's title, artist and album, and the cover, in Shairport Sync's documented format. |

The agent watches the folder (`inotify`, with a poll every few seconds as a backstop) and parses both formats. A receiver that isn't running just means no files, and the agent publishes nothing about it. Nothing here needs the agent to know about Docker, and none of it runs on the agent's main loop.

### 6.2 MQTT

New topics under the display's base, added to `contracts/mqtt.json` and checked by both the Vitest and the pytest suites:

| Topic | Payload | Retained |
|---|---|---|
| `pi/cast/state` | JSON: `active` (true or false), `receiver` (`screen` or `speaker`, or null), `kind` (`mirror`, `video`, `audio`, or null), `since` (ISO time, or null). With both receivers busy, `screen` wins. Published on every change and on connect. | Yes |
| `pi/cast/now_playing` | JSON: `title`, `artist`, `album` (each a string or null), `has_art`. An empty retained message clears it when the music stops. | Yes |
| `pi/cast/art` | The cover, as JPEG or PNG bytes, at most 512 KB (bigger covers are scaled down). Cleared with the track. | Yes |
| `pi/cast/pin` | The pairing code, a four-digit string, while it is waiting; empty when it isn't. | No |

The client's device name ("Sam's iPhone") is never published: the topics say *that* someone is casting, not who.

### 6.3 Home Assistant

The agent's discovery adds a **Casting** binary sensor (with `receiver` and `kind` as attributes), a **Now playing** sensor ("Title, Artist", with the parts as attributes) and a **Now playing** MQTT image entity for the cover. [home-assistant.md](home-assistant.md) gets a section with an example automation.

### 6.4 What the wall does

A new built-in policy in the app, `server/control/cast.ts`, with an HA switch like the others (architecture §7.7). Under `policies.cast`:

- **A screen cast starts** (`receiver: screen`): the screen is turned on if it is off, **even in quiet hours**, because someone just asked for it. The auto presence wait is cancelled and held off while the cast lasts, and auto brightness's `screen_off` night action leaves the screen alone. Burn-in shifting (PR 5.3) pauses. The display page is told it is covered, so it pauses photo crossfades and videos and does no work nobody can see.
- **A screen cast ends:** the presence wait starts from that moment, as if the screen had just been turned on (§7.7's "switched on with nobody there"). The display page resumes.
- **Music** (`kind: audio`): the screen is left as it is (`wake_for_audio: false` by default). If the screen is on, a **Now playing** card shows: title, artist and cover, in the bottom corner the overlay pill doesn't use. It is drawn in both styles (Soft and Classic, PR 5.7a) and both orientations, and it goes 10 seconds after the music stops. `now_playing: false` turns the card off.
- **A pairing code** shows large in the middle of the wall, over everything, for as long as UxPlay waits for it. If the screen is off it comes on. This is what makes `pin` usable.

Each of these goes through the same command handler as every other input, and is logged. The remote shows a "Casting" chip while a screen cast is on. Turning the policy off in HA leaves the code and the card on (they're display features, not decisions about the screen) but stops the screen changes.

---

## 7. Google Cast

### 7.1 Why the Pi can't be a Cast target

A Cast sender (the YouTube app, Chrome, Android's Cast screen) checks the receiver before it sends anything. The receiver must answer a challenge with a key whose certificate chains to Google's Cast root. Google gives those certificates only to makers of certified hardware, through its Cast partner program, and each one is tied to a device. So:

- **Google's own open-source receiver code** ([Open Screen](https://chromium.googlesource.com/openscreen/+/HEAD/cast/docs/USING.md)'s `cast_receiver`) runs on Linux, but only with a self-made developer certificate, which only a desktop Chrome started with a special flag will accept. Phones and apps won't.
- **The projects that do work with phones** get past the check with signatures or keys taken from commercial receiver apps. That isn't something to ship in this repo. It is someone else's credential, and Google can revoke it at any time.
- **Android TV on the Pi** would replace the whole OS (and so the kiosk), and an uncertified build doesn't legitimately have Cast either.
- **Miracast** (Android's older screen mirroring) has no maintained Linux receiver, and recent Android phones mostly no longer offer it.

### 7.2 What Android phones can use instead

| Option | What it gives | Plan |
|---|---|---|
| **The M80F's own apps and mirroring** | The M80F is a Samsung smart monitor. Its YouTube, Netflix and other apps show up in those apps' cast menus on Android (they use DIAL, not Google Cast, but it's the same button), Samsung phones can mirror with Smart View or Tap View, and it is an AirPlay 2 target itself, including for DRM films that UxPlay can't play. The catch: it switches the monitor away from the Pi's HDMI input, and nothing switches it back. | **PR C.6** lets the wall take the screen back over HDMI-CEC. |
| **A Google TV Streamer** on the M80F's second HDMI input | Real Google Cast, for £100 or so. It switches the monitor's input to itself over CEC when something is cast. | Nothing to build beyond C.6, which switches back. The README mentions it. |
| **A YouTube "Cast to TV" receiver** | YouTube's TV pairing protocol (DIAL and the "lounge" API, which smart TVs use) can be answered by open-source code ([yt-cast-receiver](https://www.npmjs.com/package/yt-cast-receiver)), with the wall's Chromium playing the video. The YouTube app's cast button would list the wall. | **Backlog.** The protocol is unofficial and the library calls itself work in progress, so it could break with any YouTube update. |
| **Spotify Connect** ([librespot](https://github.com/librespot-org/librespot)) | The wall as a Spotify speaker from any phone, in Docker. | **Backlog.** Unofficial too, and needs Spotify Premium. |

### 7.3 PR C.6: taking the screen back

With the `cec` screen back end (if H.1 finds the M80F supports CEC):

- A new agent setting, `screen.cec_take_input` (default on with `cec`), sends CEC **Active Source** after `on`, so turning the screen on also switches the monitor to the Pi.
- A new command, `pi/screen/set` payload `WALL`, sends only Active Source, without the power change. The app gets a **Show the wall** button in HA and on the remote, and the button's long press can be mapped to it.
- The policy in §6.4 sends `WALL` when an AirPlay screen cast to the Pi starts, in case the monitor was on one of its own apps.
- `hw-probe screen` (H.1) gains a check that Active Source switches the M80F's input back from one of its own apps.

Without CEC there is no way to switch the input from the Pi, and the README says to use the monitor's remote.

---

## 8. Risks and open questions

| Risk | Mitigation |
|---|---|
| Mirroring stutters on the Pi, or slows the calendar behind it | H.6 measures it on a Pi 4 (hardware decode) and a Pi 5 (software) at 1080p and 1440p, with the kiosk running. The display pauses its own work while covered (§6.4). `WALLCAL_AIRPLAY_MAX` lowers the resolution. |
| The Pi 4's decoder and a webcam share a device major (81), so the cgroup rule that lets UxPlay decode also lets it open the camera | UxPlay's user only gets the `video` group if it is on a Pi 4. D.2's `doctor` and H.6 record the decoder's minors (`/dev/video10` to `12` on current kernels). If they are stable, the rule names them (`c 81:10 rw` and so on) instead of `81:*`. On a Pi 5 there is no rule for 81 at all. |
| Apple changes AirPlay and UxPlay stops working with a new iOS | UxPlay uses AirPlay 2's "legacy" protocol, which iOS still supports but may drop. The receivers are optional profiles, so the rest of the wall doesn't care. Pinned versions, and an upgrade is `docker compose pull`. |
| UxPlay's built-in mDNS responder clashes with the host's Avahi | H.6 checks it. If it does, C.2 builds UxPlay for Avahi instead and mounts the D-Bus socket read-only, as the speaker does (§4). |
| UxPlay's log lines change in a new version, so the state goes wrong | They are pinned in tests against the pinned version (§6.1). The `-dacp` file alone still says whether a client is connected. |
| UxPlay and Shairport Sync parse untrusted network input in C | Unprivileged (UxPlay), no capabilities beyond the listed ones, read-only roots, only the sockets they need, and the access setting. Pinned releases, updated with the images. |
| Two receivers confuse people | The speaker is off by default and named differently. The README explains which to pick. |
| The M80F's own AirPlay has a confusingly similar name | The README says to rename one or the other (the M80F's in its settings). |
| A Pi without PipeWire (an existing kiosk, set up before `--audio`) | `doctor` checks for the socket and says to run `setup.sh --audio`. UxPlay still mirrors without sound. |
| Protected video (Apple TV app) and Netflix don't play | They can't on any open-source receiver. The README points to the M80F's own AirPlay for those, and C.6 brings the wall back afterwards. |

Open questions:

- Should a phone that is registered (§3.3) be able to mirror while the screen is off in quiet hours, or should quiet hours win? This plan lets the cast win, since someone asked for it.
- Is a "Now playing" card wanted on the photo frame view, or only on the calendar views?
- Is the YouTube receiver (§7.2) worth its fragility for an Android household? It is the closest thing to "cast from YouTube" the Pi can do.

---

## 9. Pull requests

| PR | Title | Size | Contents |
|---|---|---|---|
| H.6 | AirPlay probe | S | On a Pi 4 and a Pi 5 running the kiosk: Debian's `uxplay` installed natively and from the C.2 image, mirroring from an iPhone and an iPad at 1080p and 1440p, the YouTube app with `-hls`, Photos, Music and Safari. Records latency, dropped frames, CPU and memory with Chromium behind, the window's app id and whether `labwc` puts it on top, audio through PipeWire to the M80F's speakers, the decoder's device minors, and whether the M80F's own AirPlay and apps can be switched away from with CEC Active Source. The findings go in `docs/hardware-findings.md` and choose C.2's defaults and whether the fallback (§2) is needed. |
| C.1 | Sound and the cast window in the kiosk | S | `setup.sh --audio [--audio-device NAME]`: PipeWire, `pipewire-pulse` and WirePlumber for the kiosk user, HDMI as the default output, the volume cap, and capture devices turned off. The `labwc` window rule for UxPlay. The launcher's ACL generalised to `WALLCAL_KIOSK_SHARE_UIDS`, with each uid getting only its sockets. `kiosk/test` covers the options, the ACLs and the rule. |
| C.2 | AirPlay screen receiver | M | The `pi-uxplay` image (UxPlay from a pinned tag on `debian:trixie-slim`, the entrypoint, the supervisor), published for arm64 and amd64. The `airplay` service and profile in `pi/docker-compose.yml` and its `.env.example` lines. The access settings with the registry volume. `doctor` checks: the sockets, the decoder, the ports. The `pi-images` CI job builds it, runs it with no video or sound (`-vs 0 -as 0`), and checks that it advertises over mDNS and listens on its fixed ports. Checked on a Pi 4 and a Pi 5. |
| C.3 | Cast state in the agent | M | The UxPlay supervisor's `uxplay.json` (with tests of its log parsing against the pinned version's lines). The agent's watcher for the `cast` volume, `pi/cast/*` in `contracts/mqtt.json`, publishing and clearing them, and the HA discovery for the three entities. pytest with recorded files and log lines, and a contract test. |
| C.4 | The wall reacts to casting | M | `policies.cast` in the config and its HA switch. `server/control/cast.ts`: wake, hold, quiet hours and the presence wait at the end (and `WALL`, once C.6 is in). The display's covered state (paused crossfades and videos). The Now playing card and the pairing code overlay, in Soft and Classic, landscape and portrait, with visual tests. The remote's Casting chip. The Home Assistant docs. |
| C.5 | AirPlay 2 speaker | S | The `airplay-speaker` service and profile with the pinned `mikebrady/shairport-sync` image, the config generated from `.env`, `ENABLE_AVAHI=0` and the D-Bus socket, the capabilities, and the metadata pipe. The agent's parser for Shairport Sync's metadata format, with recorded fixtures. `doctor` checks for ports 319 and 320 and for Avahi. Checked on a Pi with a HomePod in the same group. |
| C.6 | Take the screen back over CEC | S | `screen.cec_take_input` and the `WALL` payload in the agent and the contract. **Show the wall** in HA and on the remote, and as a button action. The H.1 Active Source check. Depends on the M80F supporting CEC. |

**Order.** H.6 first, because it chooses C.2's defaults and whether the fallback is needed. C.1 can go alongside it. C.2 needs D.2 (the Pi's Compose stack and the entrypoint pattern). Then C.3, then C.4. C.5 needs C.3. C.6 needs only PR 3.2's `cec` back end and H.1, so it can go any time. The README sections come with each PR. D.5's "Docker first" rewrite of the READMEs includes the casting profiles if they are in by then.

**Exit criteria.** On a Pi set up as in [pi-docker-plan.md](pi-docker-plan.md), adding `airplay` to `COMPOSE_PROFILES` and running `setup.sh --audio` once: an iPhone finds **Kitchen wall**, pairs with the code shown on the wall, and mirrors with sound and no visible stutter. The screen wakes for it and presence leaves it on until the mirror ends. Music shows the Now playing card, and HA shows the casting state and the cover. Adding `airplay-speaker` puts the wall in the Home app as a speaker that plays in sync with a HomePod. With CEC, Show the wall brings the Pi's picture back from one of the M80F's own apps. No receiver can open the presence camera or a microphone.

---

## 10. Docs to update as the PRs land

- [pi-docker-plan.md](pi-docker-plan.md): the two profiles in §1, §2's `.env` and §4.3's ACL (done in this plan's PR, so the two plans agree).
- [architecture.md](architecture.md): §2 (the receivers on the Pi), §7.3 (the `pi/cast/*` topics), §7.7 (the cast policy), §8.1 and §8.3 (CEC Active Source).
- [home-assistant.md](home-assistant.md): the casting entities and an example automation.
- [kiosk/README.md](../kiosk/README.md): `--audio`, the window rule and the uid list.
- [pi-agent/README.md](../pi-agent/README.md): the `cast` volume, the topics and `cec_take_input`.
- The root [README.md](../README.md): "Casting to the wall", with which receiver to pick, the firewall ports and the Android options.
