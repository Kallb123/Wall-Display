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
| `/dev/cec*` major (default 239, not measured) | not yet measured | not yet measured | not yet measured | **510** (`/dev/cec0` and `cec1`, one per HDMI port, group video; 2026-12-11) |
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
| Does `cec` standby and wake work (`CEC standby`, `CEC wake`)? | **Yes.** It went into standby, and the picture was back 5.3 s after the wake. |
| Does the power state the monitor reports follow what it did (`CEC power follows`)? | **Not reliably.** One run reported standby while off and on after waking. The 12:58 run reported on while on but unknown in standby, so the agent fell back to the state it last asked for and couldn't tell when someone switched the monitor with its own remote. |
| Does Active Source bring the wall back from the monitor's own apps (`CEC switch-back from apps and casts`)? | **Yes.** Active Source brought the Pi's picture back. The report doesn't record which app or cast was on screen. |
| Does Active Source bring the wall back from a Google Cast (YouTube, Chrome, Google Photos)? | **Yes.** Checked by hand with the `cec` back end: Active Source brought the Pi's picture back from a Google Cast. |
| Does Active Source bring the wall back from an AirPlay cast? | not yet measured. Expected to work the same, since it does from the monitor's apps and from Google Cast. |
| Does the monitor announce that it switched away from the Pi (`CEC monitor announces switching away`): which opcode (Active Source 0x82, Routing Change 0x80, Set Stream Path 0x86 or Inactive Source 0x9D), or not seen? | **Yes.** Active Source (0x82) in both runs; one run also saw Routing Change (0x80) and Set Stream Path (0x86). |
| Does the `output` back end put the monitor into standby, and how long does the picture take to come back? | **Partly**, and not needed for the M80F, since `cec` works. In the 12:58 run (with a Wayland session) the picture went and was back 3.8 s after the output was switched on, but the monitor stayed lit with no signal for about 60 s before it slept (seen by eye; the probe waits 15 s). |
| Does DDC/CI brightness work? | **No.** Nothing answers at I²C address 0x37. If the monitor's menu has a DDC/CI or PC mode setting, turn it on and run the probe again. |

Measured with `hw-probe screen` on a Raspberry Pi 5 (2 GB) with Debian 13 (Trixie), on 2026-12-09. The monitor answered on CEC as vendor Samsung, name `TV`.

What this means:

- **Screen back end: `cec`.** The probe recommends it, since standby and wake both work.
- **Show the wall and `screen.cec.take_input` are useful**, since Active Source brings the wall back from the monitor's own apps and from a Google Cast.
- **The agent can publish `pi/screen/input`**, since the monitor announces that it switched away. The contract and the app have the topic, but the agent doesn't publish it yet.
- **No DDC/CI backlight.** `brightness` stays the page's dimming overlay (architecture §8.3).

The probe asks about one app or cast at a time. The apps and Google Cast rows are answered; for AirPlay, cast from an iPhone, run the probe (or Show the wall) and note the answer here.

### Rendering (`hw-probe render`)

`hw-probe render --compositor labwc --resolutions 1080p,1440p,2160p`, run from the console with the kiosk switched off, on a Raspberry Pi 5 (2 GB) with Debian 13 (Trixie), Chromium 156 and the kiosk's flags, on 2026-12-09. WebGL ran on the GPU (ANGLE on V3D 7.1), and the Organic fonts, OKLCH colours and `color-mix()` in OKLCH all drew correctly. Each resolution ran for 20 s on the month grid and 60 s on the photo frame, with 9 crossfades.

| Pi 5 | 1080p (60.000 Hz) | 1440p (59.951 Hz) | 2160p (60.000 Hz) |
|---|---|---|---|
| Month grid: refreshes dropped | 0.0% | 0.0% | 0.0% |
| Month grid: worst frame | 17.3 ms | 16.8 ms | 17.4 ms |
| Photo frame between fades: mean fps | 59.9 | 59.9 | **43.2** (27.9% of refreshes dropped) |
| Crossfades: refreshes dropped | 0.0% | 0.1% | **34.4%** |
| Crossfades: p95 and worst frame | 17.2 and 17.4 ms | 16.8 and 33.3 ms | 34.1 and 50.1 ms |
| Lowest `MemAvailable` (whole Pi) | 1050 MiB | 1020 MiB | 820 MiB |
| Result | pass | pass | **fail** |

The runs went one after another, 2160p last. The CPU went from 49.6 to 59.0 °C, and `vcgencmd get_throttled` was `0x0`, so the Pi never slowed down to cool off. The gap at 2160p comes from the resolution, not from heat.

#### Rotated to portrait

The same command again at 23:15, with the probe now giving `labwc` the kiosk's rotation (`WALLCAL_ROTATE=270`, from `/etc/wallcal-kiosk/kiosk.conf`). The page drew the display's portrait stage, 1440×2560, with the month in one column. The CPU went from 48.5 to 57.3 °C, and `throttled` was `0x0`.

| Pi 5, rotated 270 | 1080p (60.000 Hz) | 1440p (59.951 Hz) | 2160p (60.000 Hz) |
|---|---|---|---|
| Screen the page saw | 1080×1920 | 1440×2560 | 2160×3840 |
| Month grid: refreshes dropped | 0.0% | 0.0% | 0.0% |
| Month grid: worst frame | 16.8 ms | 16.8 ms | 17.4 ms |
| Photo frame between fades: mean fps | 59.9 | **49.3** (17.9% of refreshes dropped) | **21.9** (63.5% dropped) |
| Crossfades: refreshes dropped | 0.1% | **22.5%** | **65.1%** |
| Crossfades: p95 and worst frame | 17.3 and 34.0 ms | 33.4 and 33.5 ms | 50.6 and 82.7 ms |
| Lowest `MemAvailable` (whole Pi) | 1027 MiB | 1075 MiB | 691 MiB |
| Result | pass | **fail** | **fail** |

Against the unrotated runs, the page draws the same number of pixels at each resolution; only the rotation differs. Rotated, 1440p goes from smooth (0.1% of crossfade refreshes dropped) to a fifth dropped, and 2160p from a third to two thirds. The likely reason is that the Pi's display hardware can't rotate by 90 or 270 degrees, so `labwc` has to draw every frame again, turned, before it goes to the screen. 1080p has room for that; 1440p doesn't.

What this means:

- **Unrotated, a Pi 5 is smooth at 2560x1440** (`setup.sh --mode`, the default). At 1440p the photo crossfades are as smooth as at 1080p. At 2160p they drop a third of their frames, and the Pi has 200 MiB less free memory.
- **Rotated to portrait by the output, only 1080p is smooth.** Turning the page instead is smooth at 1440p too: see the next section.
- The month grid is smooth at every resolution and rotation. Only the full-screen photos moving are too much.

Not covered by these numbers:

- Chromium's own memory wasn't measured in either run: the probe didn't find Chromium's processes under the `labwc` it started, so it reported 0 MiB. The probe now looks for Chromium's profile in its whole command line, and says what it saw if it still finds nothing.
- The Pi 4 hasn't been measured.

#### Output rotation against page rotation

`hw-probe render --compositor labwc --resolutions 1080p,1440p,2160p --rotate-by output,page`, on the same Pi 5 on 2026-12-11 at 12:37, with the kiosk's rotation (270). "Output" turns the screen with `wlr-randr --transform`, as the kiosk did; "page" leaves the output unrotated and turns the portrait stage 90° with CSS. The CPU went from 50.1 to 57.3 °C, and `throttled` was `0x0`. The full report is [at the end](#render-probe-at-1080p-1440p-2160p-output-rotation-against-page-rotation-raspberry-pi-5-model-b-rev-11-2026-12-11-1237).

| Pi 5, portrait | Photo fps | Crossfades: refreshes dropped | Crossfades: p95 and worst | Result |
|---|---|---|---|---|
| 1080p, output | 59.9 | 0.1% | 17.3 and 34.1 ms | pass |
| 1080p, page | 59.8 | 0.0% | 16.8 and 17.4 ms | pass |
| 1440p, output | 49.5 | **21.8%** | 33.4 and 33.5 ms | **fail** |
| 1440p, page | 59.9 | 0.0% | 16.8 and 17.2 ms | pass |
| 2160p, output | 22.0 | **64.9%** | 50.1 and 66.5 ms | **fail** |
| 2160p, page | 43.0 | **35.0%** | 34.1 and 50.0 ms | **fail** |

The month grid dropped nothing in any run, and Chromium peaked at about 560 MiB in each.

What this means:

- **Turn the page, not the output.** At 1440p, turning the page is as smooth as an unrotated screen, where turning the output drops a fifth of the crossfade's refreshes. The display page takes `?rotate=90` (or `270`) for this, and the kiosk runs with `--rotate 0` ([kiosk README](../kiosk/README.md#on-a-pi-turn-the-page-instead)).
- **This wall: `--rotate 0` with `&rotate=90` on the display URL**, at `--mode 2560x1440` for perfectly smooth fades, or `--mode 3840x2160` for native-resolution text. The M80F scales 1440p up by 1.5× to its 4K panel, which softens text a little.
- **At 2160p, turning the page halves the cost of turning the output, but the fades still drop about a third of their refreshes**, as they do unrotated. With the display's `motion` off (the default) photos are still between fades, so only the fades pay. The 4K runs of 2026-12-09 looked smooth by eye on the real screen. Worth trying for a day before settling on 1440p.

### Video playback (`hw-probe render --video`, H.5)

`hw-probe render --video`, run from the console with the kiosk switched off, on the same Pi 5 at 23:17, at the kiosk's mode and rotation: 2560x1440 at 59.951 Hz, rotated 270, so the page drew the portrait stage. Each clip is a 12-second moving test pattern at 30 fps (356 frames), silent H.264 High in an MP4, filling the stage (`object-fit: cover`). It played alone, then fading in over a photo under the overlay pill and back out. The CPU went from 52.9 to 59.0 °C, and `throttled` was `0x0`.

| Pi 5, rotated 270 at 1440p | Bitrate | Alone: video frames dropped | Alone: page refreshes dropped | Crossfade: video frames dropped | Crossfade: page refreshes dropped | System CPU |
|---|---|---|---|---|---|---|
| H.264 720p | 3.2 Mbps | 0 (0.0%) | 5.0% | 0 (0.0%) | **22.9%** | 14% |
| H.264 1080p | 7.0 Mbps | 0 (0.0%) | 0.0% | 0 (0.0%) | **32.4%** | 23% |
| H.264 1440p | 11.6 Mbps | 3 (0.8%) | 0.7% | 2 (0.6%) | **48.6%** | 37% |
| H.264 2160p | 27.1 Mbps | **150 (42.1%)** | **41.5%** | **151 (42.4%)** | **68.7%** | 73% |
| H.264 1080p with the slow drift | 7.0 Mbps | 4 (1.1%) | **32.8%** | | | 27% |

- **No hardware decoding:** Chromium reported none for H.264, as expected (the Pi 5 has no H.264 decoder), so it decodes in software. It still plays 1080p alone without dropping a frame, at about a quarter of the CPU.
- **No HEVC:** this Chromium can't play HEVC at all, though the Pi 5 has an HEVC decoder, so all four HEVC clips were skipped.
- The lowest `MemAvailable` was 594 MiB. Chromium's own CPU and memory weren't measured, as above (the table's "Chromium 0%" was that same bug).
- The probe's own verdict was "no H.264 clip kept up", because it fails a clip whose crossfade drops more than 2% of refreshes. That is the rotated 1440p screen, not the video: the photo crossfades alone dropped 22.5% at this mode.

What this means:

- **`photos.video.max_height: 1080` holds for a Pi 5**, H.264 only. 1080p plays alone without a dropped frame, and 1440p drops under 1%. 2160p is out.
- **Keep the slow drift off videos** (photo-video-plan §4): with it, even 1080p drops video frames.
- **Crossfades to and from a video aren't smooth at the rotated 1440p mode**, at any height, as the photo crossfades aren't. Run it again at the mode the wall should use: `hw-probe render --video --compositor labwc --mode 1080p`.
- The probe scales each clip to cover the portrait stage, which enlarges a landscape clip far more than the app does (it shows a landscape clip whole on a portrait display, photo-video-plan §3.3), so these numbers are on the hard side.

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

- **The render and video runs below are at 3840×2160, not the kiosk's mode.** The probe started its own labwc, which left the monitor in its native 4K mode. The kiosk on this Pi runs at 2560×1440 rotated 270 (portrait), which has 44% of the pixels to draw. The probe now sets the kiosk's mode and rotation from `/etc/wallcal-kiosk/kiosk.conf` when it starts a compositor (see [the probe's README](../tools/hw-probe/README.md#render-probe)). The later runs at the kiosk's mode and rotation are in [Rendering](#rendering-hw-probe-render) and [Video playback](#video-playback-hw-probe-render---video-h5) above, and supersede these crossfade numbers.
- **On the real display, the photo frame's fades looked smooth by eye.**
- **Video:** played alone, H.264 kept up to 1440p (at most 0.6% of frames dropped) and not at 2160p (49% dropped, 77% CPU). The "does not keep up" results up to 1440p came from the fades over the clip, not the decoder: the probe judged them together then, and now judges them apart (`Fades over video`). The 1080p default for `photos.video.max_height` stands.
- **Memory:** "peak 0 MiB across 0 Chromium processes" was a probe bug, not a measurement. labwc starts its command with a double fork, so the probe didn't find Chromium under the labwc it started. It now finds Chromium by its throwaway profile. The lowest MemAvailable, 602 MiB on this 2 GB Pi during the video run, is real.
- **Camera:** the empty-view result (every frame counted as motion) is from a test position. The run where the camera is mounted is [below](#notes-on-the-mounted-camera-2026-12-23), and passes.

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

## Render probe at 1080p, 1440p, 2160p; output rotation against page rotation: Raspberry Pi 5 Model B Rev 1.1, 2026-12-11 12:37

| Fact | Value |
|---|---|
| Host | wall-calendar-pi |
| Model | Raspberry Pi 5 Model B Rev 1.1 |
| OS | Debian GNU/Linux 13 (trixie) |
| Kernel | 6.18.65+rpt-rpi-2712 |
| Memory | 2.0 GiB |
| Python | 3.13.5 |
| Chromium | Chromium 156.0.8078.129 built on Debian GNU/Linux 13 (trixie) |
| Browser | Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 |
| CPU temperature | 50.1 → 57.3 °C |
| Throttled | throttled=0x0 |

| Check | Result | Detail |
|---|---|---|
| Chromium | pass | Chromium 156.0.8078.129 built on Debian GNU/Linux 13 (trixie) |
| Kiosk flags | info | 13 flags from /etc/wallcal-kiosk/chromium-flags.conf |
| Compositor | info | started labwc |
| Rotations | info | switched with wlr-randr inside labwc, before each run, rotated 270 or unrotated with the page turned 90° (the kiosk's mode and rotation in /etc/wallcal-kiosk/kiosk.conf) |
| GPU | pass | WebGL on ANGLE (Broadcom, V3D 7.1.10.2, OpenGL ES 3.1) |
| Fonts | pass | Caprasimo 400, Figtree 400/500/600/700 loaded |
| OKLCH colours | pass | oklch(62.8% 0.2577 29.23) drew rgb(255, 0, 0) |
| color-mix() in OKLCH | pass | color-mix(in oklch, white 50%, black) drew rgb(99, 99, 99) |
| 1080p, output rotation: Mode | pass | HDMI-A-1 at 1920x1080 @ 60.000 Hz, rotated 270 |
| 1080p, output rotation: Page ran | pass | ran for 92 s |
| 1080p, output rotation: Month grid smoothness | pass | 0 frames dropped, 0.0% of refreshes, worst 17.4 ms |
| 1080p, output rotation: Crossfade smoothness | pass | 1 frames dropped, 0.1% of refreshes, worst 34.1 ms, across 9 fades |
| 1080p, output rotation: Memory | info | peak 559 MiB across 10 Chromium processes |
| 1080p, page rotation: Mode | pass | HDMI-A-1 at 1920x1080 @ 60.000 Hz, unrotated, and the page turned 90° with CSS (--rotate-by page) |
| 1080p, page rotation: Page ran | pass | ran for 92 s |
| 1080p, page rotation: Month grid smoothness | pass | 0 frames dropped, 0.0% of refreshes, worst 16.8 ms |
| 1080p, page rotation: Crossfade smoothness | pass | 0 frames dropped, 0.0% of refreshes, worst 17.4 ms, across 9 fades |
| 1080p, page rotation: Memory | info | peak 564 MiB across 10 Chromium processes |
| 1440p, output rotation: Mode | pass | HDMI-A-1 at 2560x1440 @ 59.951 Hz, rotated 270 |
| 1440p, output rotation: Page ran | pass | ran for 92 s |
| 1440p, output rotation: Month grid smoothness | pass | 0 frames dropped, 0.0% of refreshes, worst 17.2 ms |
| 1440p, output rotation: Crossfade smoothness | fail | 176 frames dropped, 21.8% of refreshes, worst 33.5 ms, across 9 fades |
| 1440p, output rotation: Memory | info | peak 554 MiB across 10 Chromium processes |
| 1440p, page rotation: Mode | pass | HDMI-A-1 at 2560x1440 @ 59.951 Hz, unrotated, and the page turned 90° with CSS (--rotate-by page) |
| 1440p, page rotation: Page ran | pass | ran for 92 s |
| 1440p, page rotation: Month grid smoothness | pass | 0 frames dropped, 0.0% of refreshes, worst 17.2 ms |
| 1440p, page rotation: Crossfade smoothness | pass | 0 frames dropped, 0.0% of refreshes, worst 17.2 ms, across 9 fades |
| 1440p, page rotation: Memory | info | peak 567 MiB across 10 Chromium processes |
| 2160p, output rotation: Mode | pass | HDMI-A-1 at 3840x2160 @ 60.000 Hz, rotated 270 |
| 2160p, output rotation: Page ran | pass | ran for 92 s |
| 2160p, output rotation: Month grid smoothness | pass | 0 frames dropped, 0.0% of refreshes, worst 17.4 ms |
| 2160p, output rotation: Crossfade smoothness | fail | 526 frames dropped, 64.9% of refreshes, worst 66.5 ms, across 9 fades |
| 2160p, output rotation: Memory | info | peak 556 MiB across 11 Chromium processes |
| 2160p, page rotation: Mode | pass | HDMI-A-1 at 3840x2160 @ 60.000 Hz, unrotated, and the page turned 90° with CSS (--rotate-by page) |
| 2160p, page rotation: Page ran | pass | ran for 89 s |
| 2160p, page rotation: Month grid smoothness | pass | 0 frames dropped, 0.0% of refreshes, worst 17.4 ms |
| 2160p, page rotation: Crossfade smoothness | fail | 283 frames dropped, 35.0% of refreshes, worst 50 ms, across 9 fades |
| 2160p, page rotation: Memory | info | peak 554 MiB across 10 Chromium processes |

#### Runs compared

| Run | Mode | Screen px | Month dropped % | Photo fps | Crossfade dropped % | Crossfade p95 ms | Crossfade worst ms | Peak MiB | Lowest free MiB | Result |
|---|---|---|---|---|---|---|---|---|---|---|
| 1080p, output rotation | 1920x1080 @ 60.000 Hz | 1080x1920 | 0.0 | 59.9 | 0.1 | 17.3 | 34.1 | 559 | 1006 | pass |
| 1080p, page rotation | 1920x1080 @ 60.000 Hz | 1920x1080 | 0.0 | 59.8 | 0.0 | 16.8 | 17.4 | 564 | 1027 | pass |
| 1440p, output rotation | 2560x1440 @ 59.951 Hz | 1440x2560 | 0.0 | 49.5 | 21.8 | 33.4 | 33.5 | 554 | 1167 | fail |
| 1440p, page rotation | 2560x1440 @ 59.951 Hz | 2560x1440 | 0.0 | 59.9 | 0.0 | 16.8 | 17.2 | 567 | 978 | pass |
| 2160p, output rotation | 3840x2160 @ 60.000 Hz | 2160x3840 | 0.0 | 22.0 | 64.9 | 50.1 | 66.5 | 556 | 856 | fail |
| 2160p, page rotation | 3840x2160 @ 60.000 Hz | 3840x2160 | 0.0 | 43.0 | 35.0 | 34.1 | 50.0 | 554 | 970 | fail |

#### 1080p, output rotation: Frame times

| Phase | Frames | Seconds | Mean fps | Median ms | p95 ms | p99 ms | Worst ms | Dropped | % of refreshes |
|---|---|---|---|---|---|---|---|---|---|
| month grid | 1201 | 20.0 | 60.0 | 16.7 | 16.7 | 16.8 | 17.4 | 0 | 0.0 |
| photo (between fades) | 2786 | 46.5 | 59.9 | 16.7 | 17.3 | 17.4 | 66.7 | 5 | 0.2 |
| crossfade | 809 | 13.5 | 59.9 | 16.7 | 17.3 | 17.4 | 34.1 | 1 | 0.1 |

#### 1080p, output rotation: Chromium memory (PSS)

| Process | Peak MiB | End MiB |
|---|---|---|
| browser | 559 | 550 |
| Total | 559 | 550 |

#### 1080p, page rotation: Frame times

| Phase | Frames | Seconds | Mean fps | Median ms | p95 ms | p99 ms | Worst ms | Dropped | % of refreshes |
|---|---|---|---|---|---|---|---|---|---|
| month grid | 1201 | 20.0 | 60.0 | 16.7 | 16.7 | 16.8 | 16.8 | 0 | 0.0 |
| photo (between fades) | 2783 | 46.5 | 59.8 | 16.7 | 17.2 | 17.4 | 66.7 | 8 | 0.3 |
| crossfade | 810 | 13.5 | 60.0 | 16.7 | 16.8 | 17.3 | 17.4 | 0 | 0.0 |

#### 1080p, page rotation: Chromium memory (PSS)

| Process | Peak MiB | End MiB |
|---|---|---|
| browser | 564 | 551 |
| Total | 564 | 551 |

#### 1440p, output rotation: Frame times

| Phase | Frames | Seconds | Mean fps | Median ms | p95 ms | p99 ms | Worst ms | Dropped | % of refreshes |
|---|---|---|---|---|---|---|---|---|---|
| month grid | 1200 | 20.0 | 60.0 | 16.7 | 16.8 | 16.8 | 17.2 | 0 | 0.0 |
| photo (between fades) | 2301 | 46.5 | 49.5 | 16.7 | 33.4 | 33.4 | 66.6 | 489 | 17.5 |
| crossfade | 632 | 13.5 | 46.8 | 17.1 | 33.4 | 33.4 | 33.5 | 176 | 21.8 |

#### 1440p, output rotation: Chromium memory (PSS)

| Process | Peak MiB | End MiB |
|---|---|---|
| browser | 554 | 508 |
| Total | 554 | 508 |

#### 1440p, page rotation: Frame times

| Phase | Frames | Seconds | Mean fps | Median ms | p95 ms | p99 ms | Worst ms | Dropped | % of refreshes |
|---|---|---|---|---|---|---|---|---|---|
| month grid | 1200 | 20.0 | 60.0 | 16.7 | 16.8 | 16.8 | 17.2 | 0 | 0.0 |
| photo (between fades) | 2784 | 46.5 | 59.9 | 16.7 | 16.8 | 16.8 | 66.7 | 5 | 0.2 |
| crossfade | 809 | 13.5 | 59.9 | 16.7 | 16.8 | 16.8 | 17.2 | 0 | 0.0 |

#### 1440p, page rotation: Chromium memory (PSS)

| Process | Peak MiB | End MiB |
|---|---|---|
| browser | 567 | 552 |
| Total | 567 | 552 |

#### 2160p, output rotation: Frame times

| Phase | Frames | Seconds | Mean fps | Median ms | p95 ms | p99 ms | Worst ms | Dropped | % of refreshes |
|---|---|---|---|---|---|---|---|---|---|
| month grid | 1200 | 20.0 | 60.0 | 16.7 | 16.8 | 16.8 | 17.4 | 0 | 0.0 |
| photo (between fades) | 1023 | 46.5 | 22.0 | 50.0 | 50.6 | 66.1 | 99.4 | 1770 | 63.4 |
| crossfade | 284 | 13.5 | 21.0 | 50.0 | 50.1 | 66.0 | 66.5 | 526 | 64.9 |

#### 2160p, output rotation: Chromium memory (PSS)

| Process | Peak MiB | End MiB |
|---|---|---|
| browser | 556 | 509 |
| Total | 556 | 509 |

#### 2160p, page rotation: Frame times

| Phase | Frames | Seconds | Mean fps | Median ms | p95 ms | p99 ms | Worst ms | Dropped | % of refreshes |
|---|---|---|---|---|---|---|---|---|---|
| month grid | 1201 | 20.0 | 60.0 | 16.7 | 16.7 | 16.8 | 17.4 | 0 | 0.0 |
| photo (between fades) | 2000 | 46.5 | 43.0 | 16.7 | 50.0 | 50.1 | 116.1 | 792 | 28.4 |
| crossfade | 526 | 13.5 | 39.0 | 32.6 | 34.1 | 50.0 | 50.0 | 283 | 35.0 |

#### 2160p, page rotation: Chromium memory (PSS)

| Process | Peak MiB | End MiB |
|---|---|---|
| browser | 554 | 518 |
| Total | 554 | 518 |

- 1080p, output rotation: JS heap: 1.1 MB used of 2.1 MB.
- 1080p, output rotation: Lowest MemAvailable: 1006 MiB.
- 1080p, output rotation: Photo decode (generated, 10 decodes): median 43.3 ms, worst 59.6 ms.
- 1080p, page rotation: JS heap: 1.1 MB used of 2.4 MB.
- 1080p, page rotation: Lowest MemAvailable: 1027 MiB.
- 1080p, page rotation: Photo decode (generated, 10 decodes): median 42.4 ms, worst 59.0 ms.
- 1440p, output rotation: JS heap: 1.1 MB used of 2.4 MB.
- 1440p, output rotation: Lowest MemAvailable: 1167 MiB.
- 1440p, output rotation: Photo decode (generated, 10 decodes): median 45.6 ms, worst 59.8 ms.
- 1440p, page rotation: JS heap: 1.1 MB used of 2.4 MB.
- 1440p, page rotation: Lowest MemAvailable: 978 MiB.
- 1440p, page rotation: Photo decode (generated, 10 decodes): median 43.9 ms, worst 60.1 ms.
- 2160p, output rotation: JS heap: 1.2 MB used of 1.7 MB.
- 2160p, output rotation: Lowest MemAvailable: 856 MiB.
- 2160p, output rotation: Photo decode (generated, 10 decodes): median 46.5 ms, worst 58.9 ms.
- 2160p, page rotation: JS heap: 1 MB used of 1.9 MB.
- 2160p, page rotation: Lowest MemAvailable: 970 MiB.
- 2160p, page rotation: Photo decode (generated, 10 decodes): median 44.6 ms, worst 57.0 ms.
- Each run was in a fresh Chromium, one after another, so the Pi was warmer for the later ones. If two rows are close, run again with the list in another order.
- Output rotation turns the screen with wlr-randr --transform, as the kiosk does, so the compositor turns every frame. Page rotation leaves the output unrotated, and the page turns its portrait stage with a CSS transform, so Chromium turns it as it draws.
- The page draws its 1440x2560 stage scaled to fit each screen, as the display page does, with the same photos in every run.

## Camera probe: Raspberry Pi 5 Model B Rev 1.1, 2026-12-23 13:04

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
| CPU busy (idle) | 13 % |

| Check | Result | Detail |
|---|---|---|
| Camera | pass | Samsung SlimFit Cam at /dev/video0 |
| Capture YUYV 320x240@30 | pass | 320x240 at 27.6 fps |
| Capture YUYV 640x480@30 | pass | 640x480 at 17.1 fps |
| Capture MJPG 640x480@30 | pass | 640x480 at 27.5 fps |
| Capture MJPG 1280x720@30 | pass | 1280x720 at 27.4 fps |
| Empty view | pass | no motion in 81 frames (peak 0.000) |
| Walk past | pass | motion seen after 0.8 s (peak 0.324) |
| Light | pass | the light guard fired 1 time |
| Cover | pass | reported blind after 4.7 s (mean luma 11) |
| Motion watch | info | 288 frames, 226 counted as motion, the light guard fired 1 time, 24 blind |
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
| YUYV 320x240@30 | 320x240 | 27.6 | 36.2 | 1 | 0.36 | 0.2 |
| YUYV 640x480@30 | 640x480 | 17.1 | 58.5 | 2 | 0.91 | 0.5 |
| MJPG 640x480@30 | 640x480 | 27.5 | 36.3 | 7 | 0.90 | 0.5 |
| MJPG 1280x720@30 | 1280x720 | 27.4 | 36.4 | 17 | 2.04 | 1.0 |

#### Motion

| Step | Frames | Peak motion | Moving frames | Light-guard frames | Blind frames | Mean luma |
|---|---|---|---|---|---|---|
| Empty view | 81 | 0.000 | 0 | 0 (0 changes) | 0 | 124 |
| Walk past | 97 | 0.324 | 90 | 0 (0 changes) | 0 | 122 |
| Light | 96 | 0.217 | 49 | 6 (1 change) | 0 | 120 |
| Cover | 97 | 0.254 | 8 | 40 (6 changes) | 74 | 11 |
| Free watch | 288 | 0.404 | 226 | 8 (1 change) | 24 | 112 |

- Idle: motion at 5 fps on YUYV 320x240@30 costs about 0.2 % of one core, within the plan's 5 % (capture itself 1 %).
- No person detector model was given, so none was timed. The repo ships none: export YOLOv8n or YOLO11n to ONNX at 320 (Ultralytics, AGPL-3.0: whether that suits you is your call), or use YOLOX-Nano (Apache-2.0), and pass the file with --model. The probe never downloads a model.
- For the agent's config (P.7), once it reads these: motion: {fps: 5}

### Notes on the mounted camera, 2026-12-23

The camera is in its final place on the wall. The run was over SSH with the kiosk running, by day, under an overcast sky.

- **No mask is needed for this view by day.** The empty view had no motion at all (peak 0.000 in 81 frames, about 16 seconds), where the desk run counted every frame. A window in sunshine, a TV that is on and the room after dark have not been tried.
- **Someone at the dinner table still counts as moving.** For the free watch someone stood in front of the screen, then sat at the table and mimed eating. 24 of its 288 frames were blind and 8 were the lighting guard, probably from uncovering the lens after the step before. That leaves about 256, of which 226 counted as motion. The still ones add up to about 6 seconds, well under the 30 seconds without movement the agent waits for before it says nobody is there. Someone sitting quite still was not tried.
- **The light step is weak evidence.** The room was daylit, so switching the light changed little, and the lighting guard fired once for the light going off and on. It needs repeating after dark.
- **The cost is unchanged.** Motion detection takes 0.2 % of a core at 320x240. The 13 % CPU use is the whole Pi with the kiosk drawing.
- **The agent's default `motion` settings fit**, so there is nothing to change in its config yet.

## Camera probe: Raspberry Pi 5 Model B Rev 1.1, 2026-12-23 20:35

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
| CPU busy (idle) | 14 % |

| Check | Result | Detail |
|---|---|---|
| Camera | pass | Samsung SlimFit Cam at /dev/video0 |
| Capture YUYV 320x240@30 | pass | 320x240 at 27.7 fps |
| Capture YUYV 640x480@30 | pass | 640x480 at 17.1 fps |
| Capture MJPG 640x480@30 | pass | 640x480 at 26.8 fps |
| Capture MJPG 1280x720@30 | pass | 1280x720 at 27.4 fps |
| Empty view | fail | 24 of 81 frames counted as motion with nobody there (peak 0.132): find what moves (a window, a screen, a curtain, a fan) and hide it with --mask |
| Walk past | pass | motion seen after 0.2 s (peak 0.389) |
| Light | pass | the light guard fired 4 times |
| Cover | pass | reported blind after 4.9 s (mean luma 9) |
| Motion watch | info | 289 frames, 184 counted as motion, the light guard fired 1 time, 83 blind |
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
| YUYV 320x240@30 | 320x240 | 27.7 | 36.1 | 1 | 0.39 | 0.2 |
| YUYV 640x480@30 | 640x480 | 17.1 | 58.4 | 2 | 0.96 | 0.5 |
| MJPG 640x480@30 | 640x480 | 26.8 | 37.2 | 6 | 0.91 | 0.5 |
| MJPG 1280x720@30 | 1280x720 | 27.4 | 36.4 | 16 | 2.10 | 1.0 |

#### Motion

| Step | Frames | Peak motion | Moving frames | Light-guard frames | Blind frames | Mean luma |
|---|---|---|---|---|---|---|
| Empty view | 81 | 0.132 | 24 | 0 (0 changes) | 0 | 115 |
| Walk past | 99 | 0.389 | 74 | 12 (2 changes) | 0 | 113 |
| Light | 96 | 0.364 | 19 | 25 (4 changes) | 0 | 82 |
| Cover | 96 | 0.268 | 7 | 8 (1 change) | 73 | 9 |
| Free watch | 289 | 0.423 | 184 | 6 (1 change) | 83 | 81 |

- Idle: motion at 5 fps on YUYV 320x240@30 costs about 0.2 % of one core, within the plan's 5 % (capture itself 1 %).
- No person detector model was given, so none was timed. The repo ships none: export YOLOv8n or YOLO11n to ONNX at 320 (Ultralytics, AGPL-3.0: whether that suits you is your call), or use YOLOX-Nano (Apache-2.0), and pass the file with --model. The probe never downloads a model.
- For the agent's config (P.7), once it reads these: motion: {fps: 5}

## Camera probe: Raspberry Pi 5 Model B Rev 1.1, 2026-12-23 20:39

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
| CPU busy (idle) | 12 % |

| Check | Result | Detail |
|---|---|---|
| Camera | pass | Samsung SlimFit Cam at /dev/video0 |
| Capture YUYV 320x240@30 | pass | 320x240 at 27.6 fps |
| Empty view | skipped | needs someone at the camera |
| Walk past | skipped | needs someone at the camera |
| Light | skipped | needs someone at the camera |
| Cover | skipped | needs someone at the camera |
| Motion watch | info | 571 frames, 47 counted as motion, the light guard fired 0 times, 0 blind |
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
| YUYV 320x240@30 | 320x240 | 27.6 | 36.2 | 1 | 0.44 | 0.2 |

#### Motion

| Step | Frames | Peak motion | Moving frames | Light-guard frames | Blind frames | Mean luma |
|---|---|---|---|---|---|---|
| Free watch | 571 | 0.123 | 47 | 0 (0 changes) | 0 | 115 |

- Idle: motion at 5 fps on YUYV 320x240@30 costs about 0.2 % of one core, within the plan's 5 % (capture itself 1 %).
- No person detector model was given, so none was timed. The repo ships none: export YOLOv8n or YOLO11n to ONNX at 320 (Ultralytics, AGPL-3.0: whether that suits you is your call), or use YOLOX-Nano (Apache-2.0), and pass the file with --model. The probe never downloads a model.
- For the agent's config (P.7), once it reads these: motion: {fps: 5}

### Notes on the evening runs, 2026-12-23

Both runs are of the mounted camera after dark, with the room's lights on.

- **Switching the screen looks like movement.** In the second run (20:39) the plan was to turn the screen off and on again once each, from the remote, with nobody in view. 47 of its 571 frames, about 10 seconds, counted as motion (peak 0.123), and the lighting guard never fired. That is about 5 seconds for each switch. The guard needs the picture's mean brightness to jump by more than 20 % in one step, or half of it to change at once, and the panel does neither in a lit room. The report has totals only; the timed runs below show when the motion came.
- **It is why the screen came straight back on** after auto presence turned it off. The agent now leaves the camera's movement out for 15 seconds around each switch (the camera's `screen_settle_s`, which can be changed in the app's Pi agent panel): about 5 seconds for the panel to wake, 5 for the picture to settle, and some to spare.
- **The failed empty view in the first run (20:35) was probably the same thing.** Its 24 moving frames are about 5 seconds, with much the same peak (0.132) and again no lighting guard, as one switch of the screen would give. The person running it thought the screen went off then. It can't be told for certain from the totals.
- **The rest works after dark.** Walking past was seen in 0.2 s, the lighting guard fired for the room's lights (4 times), and a covered lens was reported blind.

### Timed runs of the screen switching, 2026-12-23

Three more `hw-probe camera` runs of 60 seconds the same evening (20:52 to 20:57), read from the line it prints each second. The screen was turned off from the remote at about 20 s and on at about 45 s in the first two.

| Run | Off | On | Otherwise |
|---|---|---|---|
| One kitchen light on, nobody in view | Motion from 21 to 25 s, peak 0.092, no lighting guard. Brightness 117 to 114. | Motion from 46 to 50 s, peak 0.067, no lighting guard. Brightness 114 to 116. | No motion at all |
| Kitchen light off, nobody in view | Lighting guard, then motion at 23 s (0.008). Brightness 58 to 20, and blind from 25 s. | Lighting guard. Brightness 20 to 58. | No motion at all, in the dark too |
| Screen and light off, someone walking past, then only their shadow on the wall for the last 15 s | | | Brightness 14 to 20. Blind in 272 of 287 frames. 143 frames counted as motion: 0.03 to 0.15 for most of the walking, 0.01 to 0.05 for the shadow |

- **The motion is over about 6 seconds after a switch**, on or off, so the agent's 15 seconds is enough with room to spare.
- **In the dark kitchen the camera can't wake the screen.** Once the screen is off the picture's brightness is about 20, under the `dark_luma` default of 25, so the camera counts as blind and its movement is left out.
- **It could see well enough to.** Someone walking past was clear of the noise, and the empty dark room had no motion at all. A `dark_luma` of about 10 would let it (not tried yet). The shadow would wake the screen too: its motion overlaps that of the walking, so `min_area` can't tell them apart. It needs the 15 seconds above, as switching the screen off in the dark leaves a little motion after the lighting guard.
