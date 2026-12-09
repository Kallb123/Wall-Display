# Hardware findings

What was measured and checked by hand on real Raspberry Pis, so the code and the docs can say what is true. Nothing here is a result until a cell is filled in. The probes in [`tools/hw-probe`](../tools/hw-probe/README.md) add their own findings to a report like this one.

## D.2: the Pi Compose stack

The [Pi in Docker plan](pi-docker-plan.md) puts the agent in a container that sees the host's `/dev` and may open only some kinds of node. These checks say whether the numbers in `pi/docker-compose.yml` are right and whether the agent works in the container as it does under systemd. Do them on a Pi 4 and a Pi 5, each with Raspberry Pi OS Bookworm and Trixie.

### Device majors

Run `ls -l /dev/gpiochip* /dev/cec* /dev/ttyAMA* /dev/ttyS* /dev/i2c-* /dev/ttyUSB* /dev/ttyACM*` and write down the major (the first number before the date). The Compose file's rules are `c 89:*` (I²C), `c 204:*` (`ttyAMA`), `c 4:64` and `c 4:65` (`ttyS0` and `ttyS1`), `c 188:*` (`ttyUSB`), `c 166:*` (`ttyACM`), and the two dynamic ones below. Also check that `wallcal-agent doctor` agrees with the table.

The defaults, 254 for `/dev/gpiochip*` and 239 for `/dev/cec*`, are **not yet measured**. They are guesses: the GPIO chip's major is usually the first of the dynamic ones, 254, and the CEC one is whatever is left over after the other drivers have taken theirs.

| | Pi 4, Bookworm | Pi 4, Trixie | Pi 5, Bookworm | Pi 5, Trixie |
|---|---|---|---|---|
| `/dev/gpiochip*` major (default 254, not measured) | not yet measured | not yet measured | not yet measured | not yet measured |
| `/dev/gpiochip*` that the header is on | not yet measured | not yet measured | not yet measured | not yet measured |
| `/dev/cec*` major (default 239, not measured) | not yet measured | not yet measured | not yet measured | not yet measured |
| `/dev/ttyAMA*` major (expected 204) | not yet measured | not yet measured | not yet measured | not yet measured |
| `/dev/ttyS0` and `ttyS1` major and minor (expected 4:64 and 4:65) | not yet measured | not yet measured | not yet measured | not yet measured |
| `/dev/i2c-1` major (expected 89) | not yet measured | not yet measured | not yet measured | not yet measured |
| Do the majors change between boots? | not yet measured | not yet measured | not yet measured | not yet measured |

If a major differs from the default, put the measured one in `pi/docker-compose.yml` (when all four agree) or note it here and in `pi/.env.example`.

### Hardware, in Docker and under systemd

For each, on each Pi and release: does it work in the container as it does under systemd, and does `wallcal-agent doctor` say nothing is wrong?

- [ ] The button on GPIO17: single, double and long presses reach `pi/button`.
- [ ] An LD2410 on its OUT pin: `pi/presence` follows someone walking up to the wall.
- [ ] An LD2420 on the UART: the readings arrive, and `docker compose run --rm agent wallcal-agent calibrate ld2420` works with the agent stopped. Note whether the serial console had to be turned off.
- [ ] A VEML7700 on I²C: `pi/illuminance` follows the room.
- [ ] The `cec` screen back end: the panel goes into standby and comes back.
- [ ] The `output` screen back end, with the kiosk running: `wlopm` turns the output off and on through the shared Wayland socket.
- [ ] A USB serial adapter plugged in after the container started is found without a restart.
- [ ] The kiosk's `/run/user/1000`, made at login after the container started, shows up in the container (the `rslave` mount).

### Choices to check

- [ ] `lgpio` from PyPI (what the image uses) against `python3-lgpio` from Raspberry Pi OS: do the button and the OUT pin behave the same on a Pi 4 and a Pi 5? If the PyPI build falls short, the image adds the Raspberry Pi apt repository instead.
- [ ] Docker's memory overhead: the Pi's free memory with the agent in Docker and under systemd, and Chromium's frame times, against the numbers from the kiosk probes (H.1).

## D.3: the vision container

The camera runs in its own container with no network, a read-only root and device rules for video4linux only (`pi/docker-compose.yml`, `vision`). These checks say whether it costs what the systemd service costs and works as well. Nothing below is measured yet. Do them with a USB webcam on a Pi 5 with a person model, and on a Pi 4 with motion only (`person.enabled: false`, or no `pi/models/person.onnx`).

- [ ] **CPU and memory:** `docker stats` for the vision container with the camera on, against the numbers [H.4](implementation-plan.md) (`hw-probe camera`) measured for the same webcam, mode and model, and against `systemctl status wallcal-vision` under systemd. The limits are 0.6 of a core and 450 MB: note whether the Pi 5 with a model comes near them.
- [ ] **A camera plugged in again recovers:** pull the webcam out and put it back. The service picks it up without `docker compose restart vision`, and the agent's `pi/presence/detail` goes back from failed to working.
- [ ] **The video group:** `getent group video` is 44 on both Pis and both releases, so `WALLCAL_VIDEO_GID` is not needed. If not, note it and the number.
- [ ] **The majors:** `ls -l /dev/video*` shows major 81 on both.
- [ ] **Doctor agrees:** `docker compose run --rm vision wallcal-vision doctor` and `docker compose run --rm agent wallcal-agent doctor` say nothing is wrong with the camera running, and say the right thing with the webcam unplugged, with the model missing and with `WALLCAL_VIDEO_GID` wrong.
- [ ] **Chromium's frame times** with the camera container running, against the kiosk probes (H.1).

| | Pi 4, motion only | Pi 5, person detection |
|---|---|---|
| Vision container CPU (mean, peak) | not yet measured | not yet measured |
| Vision container memory (mean, peak) | not yet measured | not yet measured |
| The same under systemd (H.4) | not yet measured | not yet measured |
| Video group number | not yet measured | not yet measured |

## D.4: a Pi that is its own server

With `COMPOSE_PROFILES=server` in `pi/.env`, one Pi runs the kiosk, the calendar app, Mosquitto and the agent (`pi/docker-compose.yml`, `calendar-app` and `mosquitto`), for a household with no home server. These checks say whether a Pi 5 copes and what is left for Chromium. Nothing below is measured yet. Do them on a Pi 5 with 4 GB or more, with `data/` on a USB SSD, and the display showing a real week.

- [ ] **Memory:** `free -m` and `docker stats` with everything running and the kiosk showing the display for an hour, then a day. Note the free memory, the swap in use and what each container takes. Compare with the same Pi running only the kiosk and the agent.
- [ ] **CPU:** `docker stats` and `top` at rest and while a phone loads the remote, the app syncs its calendars and Home Assistant discovery runs. Note the temperature, and whether the Pi throttles (`vcgencmd get_throttled`).
- [ ] **Chromium's frame times** with the app and Mosquitto running on the same Pi, against the numbers from the kiosk probes (H.1). The kiosk uses `http://localhost:8080/display?id=<id>`.
- [ ] **The data on a USB SSD:** `WALLCAL_DATA_DIR=/mnt/ssd/wallcal-data` (owned by uid 1000) works and the app writes to it. Note how the app copes with the SSD unplugged and plugged in, and with the SD card for comparison.
- [ ] **The remote from a phone:** `http://<pi>:8080/remote` works on the home Wi-Fi, and a change shows on the wall.
- [ ] **Home Assistant:** its MQTT integration reaches the Pi's port 1883, and the Pi's entities (the screen, the camera switch, the sensors) appear and work.
- [ ] **The agent finds the broker with no `WALLCAL_MQTT_HOST`:** its log says the broker came from the server profile, and `docker compose run --rm agent wallcal-agent doctor` says the same.
- [ ] **A reboot:** power the Pi off and on. The containers come back by themselves, the agent reconnects to Mosquitto once it is up, and the kiosk shows the display again without anyone touching it. Note how long that takes, and whether the kiosk starts before the app is ready and what it shows then.

| | Pi 5 (4 GB), kiosk + agent only | Pi 5 (4 GB), the whole server profile |
|---|---|---|
| Free memory, swap in use | not yet measured | not yet measured |
| CPU at rest, temperature | not yet measured | not yet measured |
| Chromium frame times (H.1) | not yet measured | not yet measured |
| `calendar-app` memory (mean, peak) | not yet measured | not yet measured |
| Time from power on to a full display | not yet measured | not yet measured |

## H.1: the monitor (`hw-probe screen`)

[`hw-probe screen`](../tools/hw-probe/README.md#screen-probe) runs on a Pi with the Samsung M80F connected, and its report is the source for the first table. The CEC rows for casting ([casting plan](casting-plan.md) section 1.5) answer two questions: does the Pi's CEC Active Source bring the wall back after the monitor switched to one of its own apps or a cast, and does the monitor say on the CEC bus that it switched away. The first decides whether the agent's `screen.cec.take_input` (on by default) is useful. The second decides whether the agent can publish `pi/screen/input`, which the contract has but the agent does not send yet.

| | M80F |
|---|---|
| Does `cec` standby and wake work (`CEC standby`, `CEC wake`)? | Yes. The picture is back 5.3 s after the wake (Pi 5, 2026-12-09). |
| Does the power state the monitor reports follow what it did (`CEC power follows`)? | No. It reports on while on, but unknown in standby. The agent then reports the state it last asked for, so it can't tell when someone switches the monitor with its own remote. |
| Does Active Source bring the wall back from the monitor's own apps (`CEC switch-back from apps and casts`)? | Yes (one run; which app wasn't noted). |
| Does Active Source bring the wall back from a Google Cast (YouTube, Chrome, Google Photos)? | not yet measured |
| Does Active Source bring the wall back from an AirPlay cast? | not yet measured |
| Does the monitor announce that it switched away from the Pi (`CEC monitor announces switching away`): which opcode (Active Source 0x82, Routing Change 0x80, Set Stream Path 0x86 or Inactive Source 0x9D), or not seen? | Yes: Active Source (0x82). |
| Does the `output` back end put the monitor into standby, and how long does the picture take to come back? | Partly. The picture goes, and is back 3.8 s after the output is switched on. But the monitor stays lit with no signal for about 60 s before it sleeps (seen by eye; the probe waits 15 s). |
| Does DDC/CI brightness work? | No. Nothing answers at I²C address 0x37. |

The probe asks about one app or cast at a time, so run it once for each of the three switch-back rows and note the answer here.

### Home Assistant, by hand

`hw-probe` has no Home Assistant, so these are checked by hand, with the M80F on the network. They choose the README's recommended setup and the defaults of C.1a.

- [ ] The built-in Samsung Smart TV integration finds the M80F.
- [ ] It switches the M80F to HDMI from YouTube.
- [ ] It turns the M80F off.
- [ ] Its `source` changes when someone else switches the input (with the remote, or by opening an app).
- [ ] The M80F appears in SmartThings.
- [ ] The SmartThings integration reports the input.
- [ ] The SmartThings integration turns the M80F on from standby.
- [ ] The M80F's network menu has Wake-on-LAN (or "Power on with mobile").
- [ ] Wake-on-LAN (or "Power on with mobile") turns the M80F on from standby over Ethernet.
- [ ] Wake-on-LAN (or "Power on with mobile") turns the M80F on from standby over Wi-Fi.

## Notes on the Pi 5 runs of 2026-12-09

- **The render and video runs below are at 3840×2160, not the kiosk's mode.** The probe started its own labwc, which left the monitor in its native 4K mode. The kiosk on this Pi runs at 2560×1440 rotated 270 (portrait), which has 44% of the pixels to draw. The probe now sets the kiosk's mode and rotation from `/etc/wallcal-kiosk/kiosk.conf` when it starts a compositor (see [the probe's README](../tools/hw-probe/README.md#render-probe)). Run it again before reading anything into the crossfade numbers.
- **On the real display, the photo frame's fades looked smooth by eye.**
- **Video:** played alone, H.264 kept up to 1440p (at most 0.6% of frames dropped) and not at 2160p (49% dropped, 77% CPU). The "does not keep up" results up to 1440p came from the fades over the clip, not the decoder: the probe judged them together then, and now judges them apart (`Fades over video`). The 1080p default for `photos.video.max_height` stands.
- **Memory:** "peak 0 MiB across 0 Chromium processes" was a probe bug, not a measurement. labwc starts its command with a double fork, so the probe didn't find Chromium under the labwc it started. It now finds Chromium by its throwaway profile. The lowest MemAvailable, 602 MiB on this 2 GB Pi during the video run, is real.
- **Camera:** the empty-view result (every frame counted as motion) is from a test position. The camera will be calibrated where it is finally mounted.

## Render probe: Raspberry Pi 5 Model B Rev 1.1, 2026-12-09 12:26

| Fact | Value |
|---|---|
| Host | wall-calendar-pi |
| Model | Raspberry Pi 5 Model B Rev 1.1 |
| OS | Debian GNU/Linux 13 (trixie) |
| Kernel | 6.18.65+rpt-rpi-2712 |
| Memory | 2.0 GiB |
| Python | 3.13.5 |
| Chromium | Chromium 156.0.8078.129 built on Debian GNU/Linux 13 (trixie) |
| CPU temperature | 50.1 → 56.8 °C |
| Throttled | throttled=0x0 |
| Browser | Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 |
| Refresh | 59.88 Hz (16.7 ms) |

| Check | Result | Detail |
|---|---|---|
| Chromium | pass | Chromium 156.0.8078.129 built on Debian GNU/Linux 13 (trixie) |
| Kiosk flags | info | 13 flags from /home/pi/wall-display/kiosk/chromium-flags.conf |
| Compositor | info | started labwc |
| Page ran | pass | ran for 93 s |
| GPU | pass | WebGL on ANGLE (Broadcom, V3D 7.1.10.2, OpenGL ES 3.1) |
| Screen | info | 3840×2160 at DPR 1, stage at 150% |
| Fonts | pass | Caprasimo 400, Figtree 400/500/600/700 loaded |
| OKLCH colours | pass | oklch(62.8% 0.2577 29.23) drew rgb(255, 0, 0) |
| color-mix() in OKLCH | pass | color-mix(in oklch, white 50%, black) drew rgb(99, 99, 99) |
| Month grid smoothness | pass | 0 frames dropped, 0.0% of refreshes, worst 17.4 ms |
| Crossfade smoothness | fail | 281 frames dropped, 34.8% of refreshes, worst 50 ms, across 9 fades |
| Memory | info | peak 0 MiB across 0 Chromium processes |

#### Frame times

| Phase | Frames | Seconds | Mean fps | Median ms | p95 ms | p99 ms | Worst ms | Dropped | % of refreshes |
|---|---|---|---|---|---|---|---|---|---|
| month grid | 1200 | 20.0 | 60.0 | 16.7 | 16.8 | 16.8 | 17.4 | 0 | 0.0 |
| photo (between fades) | 2025 | 46.6 | 43.5 | 16.7 | 50.0 | 50.0 | 116.6 | 769 | 27.5 |
| crossfade | 526 | 13.4 | 39.3 | 32.7 | 34.0 | 34.1 | 50.0 | 281 | 34.8 |

#### Chromium memory (PSS)

| Process | Peak MiB | End MiB |
|---|---|---|
| Total | 0 | 0 |

- JS heap: 1 MB used of 2.2 MB.
- Lowest MemAvailable: 869 MiB.
- Photo decode (generated, 10 decodes): median 47.1 ms, worst 61.8 ms.
- Compare these numbers on the Pi 4 and the Pi 5 in the same mode; PR 4.2 checks the photo frame against the crossfade row.

## Render probe (video): Raspberry Pi 5 Model B Rev 1.1, 2026-12-09 12:33

| Fact | Value |
|---|---|
| Host | wall-calendar-pi |
| Model | Raspberry Pi 5 Model B Rev 1.1 |
| OS | Debian GNU/Linux 13 (trixie) |
| Kernel | 6.18.65+rpt-rpi-2712 |
| Memory | 2.0 GiB |
| Python | 3.13.5 |
| Chromium | Chromium 156.0.8078.129 built on Debian GNU/Linux 13 (trixie) |
| CPU temperature | 65.0 → 58.4 °C |
| Throttled | throttled=0x0 |
| Browser | Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 |
| Refresh | 59.88 Hz (16.7 ms) |
| CPU cores | 4 |

| Check | Result | Detail |
|---|---|---|
| Chromium | pass | Chromium 156.0.8078.129 built on Debian GNU/Linux 13 (trixie) |
| Kiosk flags | info | 13 flags from /home/pi/wall-display/kiosk/chromium-flags.conf |
| Compositor | info | started labwc |
| ffmpeg | pass | ffmpeg version 7.1.6-0+deb13u1+rpt1 Copyright (c) 2000-2026 the FFmpeg developers |
| Clips | info | 8 generated, 0 reused, in /home/pi/.cache/hw-probe/clips |
| Page ran | pass | ran for 132 s |
| GPU | pass | WebGL on ANGLE (Broadcom, V3D 7.1.10.2, OpenGL ES 3.1) |
| Screen | info | 3840×2160 at DPR 1, stage at 150% |
| Fonts | pass | Caprasimo 400, Figtree 400/500/600/700 loaded |
| OKLCH colours | pass | oklch(62.8% 0.2577 29.23) drew rgb(255, 0, 0) |
| color-mix() in OKLCH | pass | color-mix(in oklch, white 50%, black) drew rgb(99, 99, 99) |
| H.264 720p | fail | does not keep up (alone: 2 of 356 frames dropped (0.6%), 0.0% not shown; crossfade: 4 of 356 frames dropped (1.1%), 0.8% not shown, fade drops 36.5%; system CPU 15%, Chromium 0% of a core) |
| H.264 1080p | fail | does not keep up (alone: 0 of 356 frames dropped (0.0%), 0.3% not shown; crossfade: 9 of 356 frames dropped (2.5%), 1.9% not shown, fade drops 42.5%; system CPU 23%, Chromium 0% of a core) |
| H.264 1440p | fail | does not keep up (alone: 2 of 356 frames dropped (0.6%), 0.3% not shown; crossfade: 8 of 356 frames dropped (2.2%), 1.9% not shown, fade drops 50.6%; system CPU 33%, Chromium 0% of a core) |
| H.264 2160p | fail | does not keep up (alone: 175 of 356 frames dropped (49.2%), 44.7% not shown, 1 stalls; crossfade: 183 of 356 frames dropped (51.4%), 44.4% not shown, fade drops 73.7%, 1 stalls; system CPU 77%, Chromium 0% of a core) |
| HEVC 720p | skipped | this Chromium can't play HEVC |
| HEVC 1080p | skipped | this Chromium can't play HEVC |
| HEVC 1440p | skipped | this Chromium can't play HEVC |
| HEVC 2160p | skipped | this Chromium can't play HEVC |
| Ambient motion on video | fail | H.264 1080p with the slow pan and zoom: 7 of 356 frames dropped (2.0%), 0.3% not shown |
| Suggested max_height | fail | no H.264 clip kept up: even the smallest one stutters |
| Memory | info | peak 0 MiB across 0 Chromium processes |

#### Video playback

| Clip | Phase | Mbps | Video frames | Dropped | Missed % | Page dropped % | Worst ms | Start ms | System CPU % | Chromium CPU % | Peak MiB |
|---|---|---|---|---|---|---|---|---|---|---|---|
| H.264 720p | alone | 3.2 | 356 | 2 | 0.0 | 5.1 | 50.1 | 6 | 14 | 0 | 0 |
| H.264 720p | crossfade | 3.2 | 356 | 4 | 0.8 | 36.5 | 50.1 | 38 | 15 | 0 | 0 |
| H.264 1080p | alone | 7.0 | 356 | 0 | 0.3 | 0.0 | 17.4 | 30 | 22 | 0 | 0 |
| H.264 1080p | crossfade | 7.0 | 356 | 9 | 1.9 | 42.5 | 50.1 | 36 | 23 | 0 | 0 |
| H.264 1080p | drift | 7.0 | 356 | 7 | 0.3 | 32.8 | 50.0 | 44 | 27 | 0 | 0 |
| H.264 1440p | alone | 11.6 | 356 | 2 | 0.3 | 0.7 | 66.7 | 43 | 31 | 0 | 0 |
| H.264 1440p | crossfade | 11.6 | 356 | 8 | 1.9 | 50.6 | 50.1 | 72 | 33 | 0 | 0 |
| H.264 2160p | alone | 27.1 | 356 | 175 | 44.7 | 47.9 | 133.4 | 66 | 77 | 0 | 0 |
| H.264 2160p | crossfade | 27.1 | 356 | 183 | 44.4 | 73.7 | 116.6 | 51 | 75 | 0 | 0 |
| HEVC 720p | not played | - | - | - | - | - | - | - | - | - | - |
| HEVC 1080p | not played | - | - | - | - | - | - | - | - | - | - |
| HEVC 1440p | not played | - | - | - | - | - | - | - | - | - | - |
| HEVC 2160p | not played | - | - | - | - | - | - | - | - | - | - |

#### Chromium memory (PSS)

| Process | Peak MiB | End MiB |
|---|---|---|
| Total | 0 | 0 |

- H.264: Chromium did not report hardware decoding for any height.
- The Pi 5 has no H.264 hardware decoder, so H.264 is decoded in software (the CPU columns show the cost); the table says whether that keeps up.
- JS heap: 1.2 MB used of 2 MB.
- Lowest MemAvailable: 602 MiB.
- Compare these numbers on the Pi 4 and the Pi 5 in the same mode.

## Camera probe: Raspberry Pi 5 Model B Rev 1.1, 2026-12-09 12:47

| Fact | Value |
|---|---|
| Host | wall-calendar-pi |
| Model | Raspberry Pi 5 Model B Rev 1.1 |
| OS | Debian GNU/Linux 13 (trixie) |
| Kernel | 6.18.65+rpt-rpi-2712 |
| Memory | 2.0 GiB |
| Python | 3.13.5 |
| Camera device | /dev/video0 |
| Camera name | Samsung SlimFit Cam |
| OpenCV | 4.10.0, numpy 2.2.4 |
| CPU busy (idle) | 2 % |

| Check | Result | Detail |
|---|---|---|
| Camera | pass | Samsung SlimFit Cam at /dev/video0 |
| Capture YUYV 320x240@30 | pass | 320x240 at 28.0 fps |
| Capture YUYV 640x480@30 | pass | 640x480 at 17.1 fps |
| Capture MJPG 640x480@30 | pass | 640x480 at 26.5 fps |
| Capture MJPG 1280x720@30 | pass | 1280x720 at 27.4 fps |
| Empty view | fail | 35 of 35 frames counted as motion with nobody there (peak 0.104): find what moves (a window, a screen, a curtain, a fan) and hide it with --mask |
| Walk past | pass | motion seen after 0.0 s (peak 0.219) |
| Light | pass | the light guard fired 1 time |
| Cover | pass | reported blind after 4.6 s (mean luma 7) |
| Motion watch | info | 300 frames, 227 counted as motion, the light guard fired 2 times, 41 blind |
| Person detector | skipped | no --model given |

#### Camera modes

| Format | Size | Frame rates |
|---|---|---|
| YUYV | 640x480 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 160x120 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 176x144 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 320x180 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 320x240 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 352x288 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 640x360 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 800x448 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 800x600 | 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 1024x576 | 15, 10, 7.5, 5 fps |
| YUYV | 1280x720 | 10, 7.5, 5 fps |
| YUYV | 1600x896 | 7.5, 5 fps |
| YUYV | 1920x1080 | 5 fps |
| YUYV | 160x90 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 432x240 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 864x480 | 24, 20, 15, 10, 7.5, 5 fps |
| YUYV | 960x720 | 15, 10, 7.5, 5 fps |
| YUYV | 2304x1296 | 2 fps |
| YUYV | 2304x1536 | 2 fps |
| MJPG | 640x480 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 160x120 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 176x144 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 320x180 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 320x240 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 352x288 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 640x360 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 800x448 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 800x600 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 1024x576 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 1280x720 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 1600x896 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 1920x1080 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 160x90 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 432x240 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 864x480 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 960x540 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 960x720 | 30, 24, 20, 15, 10, 7.5, 5 fps |
| MJPG | 480x270 | 30, 24, 20, 15, 10, 7.5, 5 fps |

#### Capture

| Mode | Got size | FPS | Read ms | Capture CPU % | Motion ms/frame | CPU % at 5 fps |
|---|---|---|---|---|---|---|
| YUYV 320x240@30 | 320x240 | 28.0 | 35.7 | 1 | 0.59 | 0.3 |
| YUYV 640x480@30 | 640x480 | 17.1 | 58.5 | 2 | 1.44 | 0.7 |
| MJPG 640x480@30 | 640x480 | 26.5 | 37.7 | 7 | 1.41 | 0.7 |
| MJPG 1280x720@30 | 1280x720 | 27.4 | 36.5 | 19 | 3.11 | 1.6 |

#### Motion

| Step | Frames | Peak motion | Moving frames | Light-guard frames | Blind frames | Mean luma |
|---|---|---|---|---|---|---|
| Empty view | 35 | 0.104 | 35 | 0 (0 changes) | 0 | 120 |
| Walk past | 50 | 0.219 | 48 | 0 (0 changes) | 0 | 122 |
| Light | 50 | 0.253 | 42 | 5 (1 change) | 0 | 84 |
| Cover | 50 | 0.206 | 7 | 9 (1 change) | 27 | 7 |
| Free watch | 300 | 0.292 | 227 | 14 (2 changes) | 41 | 72 |

- Idle: motion at 5 fps on YUYV 320x240@30 costs about 0.3 % of one core, within the plan's 5 % (capture itself 1 %).
- No person detector model was given, so none was timed. The repo ships none: export YOLOv8n or YOLO11n to ONNX at 320 (Ultralytics, AGPL-3.0: whether that suits you is your call), or use YOLOX-Nano (Apache-2.0), and pass the file with --model. The probe never downloads a model.
- For the agent's config (P.7), once it reads these: motion: {fps: 5}

## Screen probe: Raspberry Pi 5 Model B Rev 1.1, 2026-12-09 12:58

| Fact | Value |
|---|---|
| Host | wall-calendar-pi |
| Model | Raspberry Pi 5 Model B Rev 1.1 |
| OS | Debian GNU/Linux 13 (trixie) |
| Kernel | 6.18.65+rpt-rpi-2712 |
| Memory | 2.0 GiB |
| Python | 3.13.5 |
| CEC vendor | Samsung |
| CEC name | TV |
| Output mode | 3840x2160 @ 60.000 Hz |

| Check | Result | Detail |
|---|---|---|
| CEC adapter | pass | /dev/cec0, /dev/cec1 |
| CEC monitor | pass | TV: vendor Samsung, name 'TV' |
| CEC power report | pass | reports on |
| CEC standby | pass | the monitor went to standby; reported: unknown |
| CEC wake | pass | picture back after 5.3 s |
| CEC power follows | fail | reported unknown while off and on after waking |
| CEC monitor announces switching away | pass | seen from the monitor: Active Source (0x82) |
| CEC switch-back from apps and casts | pass | Active Source brought the Pi's picture back |
| Wayland session | pass | /run/user/1000/wayland-0 |
| HDMI outputs | pass | HDMI-A-1, 3840x2160 @ 60.000 Hz |
| Output off | pass | the picture went when the output was switched off |
| Monitor sleeps without signal | fail | still lit after 15 s: the output back end would not save power |
| Output wake | pass | picture back after 3.8 s |
| I2C buses | pass | 2 found |
| DDC/CI monitor | fail | no display answered over DDC/CI (This monitor does not support DDC/CI. (I2C slave address x37 is unresponsive.)); turn on DDC/CI or 'PC mode' in the monitor's menu if it has one |
| DDC brightness read | skipped | needs a monitor that answers over DDC/CI |
| DDC brightness write | skipped | needs a monitor that answers over DDC/CI |
| Recommended back end | info | cec: CEC put the monitor in standby and woke it again. |

- Active Source brings the wall back from the monitor's own apps and casts: the agent's screen.cec.take_input (on by default) is useful, and so is Show the wall.
- The monitor announces on the CEC bus that it switched away, so the agent can publish pi/screen/input.
- DDC/CI brightness does not work on this monitor: the backlog's DDC/CI backlight item is not possible.
- The monitor didn't go into standby with no signal within 15 seconds, but it did turn off after about 60 seconds.

